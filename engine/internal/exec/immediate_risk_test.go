package exec

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"
)

const immediateTestSymbol = "US.AAPL"

func feedImmediatePrice(t *testing.T, c *Core, ctx context.Context, seq int64, now time.Time, bid, ask, last float64) {
	t.Helper()
	p := eligible(seq, now, last)
	p.Symbol = immediateTestSymbol
	feedCorroboratedPrint(t, c, ctx, p)
	feedProtectionBook(t, c, ctx, TrailBook{Symbol: p.Symbol, Bid: bid, Ask: ask, Generation: 1, Coverage: 1})
}

func immediateBuy() SubmitImmediateRiskEntry {
	return SubmitImmediateRiskEntry{SubmitRiskEntry: SubmitRiskEntry{
		Venue: "v", Symbol: immediateTestSymbol, Side: SideBuy, BuyStop: 10.02, SellStop: 9.90,
		Mode: "Dollar", Value: 100, MaxQty: 588, BuyCushion: LimitCushion{Value: .03}, SellCushion: LimitCushion{Value: .02},
		MarketOnTriggerRTH: true,
	}, EntryLimit: 10.05, CancelAfterMs: 2000}
}

func nextImmediateOrder(t *testing.T, broker *heldTestBroker) OrderRequest {
	t.Helper()
	select {
	case order := <-broker.submits:
		return order
	case <-time.After(time.Second):
		t.Fatal("expected broker order")
		return OrderRequest{}
	}
}

func TestImmediateRiskEntryDispatchesReviewedLimit(t *testing.T) {
	c, clk, broker, ctx := newRiskCoreWithoutPrint(t)
	feedImmediatePrice(t, c, ctx, 1, clk.Now(), 10, 10.02, 10.01)
	command := immediateBuy()
	command.MaxQty = 909
	ack := c.Do(command)
	if !ack.Accepted {
		t.Fatalf("submission rejected: %+v", ack)
	}
	order := nextImmediateOrder(t, broker)
	if order.ClientOrderID != ack.OrderID || order.Type != TypeLimit || order.Qty != 909 || order.LimitPrice != 10.05 || order.TIF != TIFDay {
		t.Fatalf("unexpected broker order: %+v", order)
	}
}

func TestImmediateRiskEntryResizesAfterDemandAcquisition(t *testing.T) {
	for _, tc := range []struct {
		name string
		last float64
		want float64
	}{
		{name: "wider risk reduces shares", last: 10.03, want: 769},
		{name: "narrower risk honors reviewed ceiling", last: 10.00, want: 909},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, clk, broker, ctx := newRiskCoreWithoutPrint(t)
			feedImmediatePrice(t, c, ctx, 1, clk.Now(), 10, 10.02, 10.01)
			var once sync.Once
			started, release := make(chan struct{}), make(chan struct{})
			unblock := sync.OnceFunc(func() { close(release) })
			defer unblock()
			demand := &riskEntryTestDemand{beforeAcquire: func() {
				once.Do(func() { close(started) })
				<-release
			}}
			if ack := c.Do(ConfigureHeldDemand{Demand: demand}); !ack.Accepted {
				t.Fatal(ack)
			}
			command := immediateBuy()
			command.MaxQty = 909
			result := make(chan CmdAck, 1)
			go func() { result <- c.Do(command) }()
			select {
			case <-started:
			case <-time.After(time.Second):
				t.Fatal("entry did not start demand acquisition")
			}
			clk.Advance(time.Millisecond)
			p := eligible(2, clk.Now(), tc.last)
			p.Symbol = immediateTestSymbol
			feedCorroboratedPrint(t, c, ctx, p)
			unblock()
			select {
			case ack := <-result:
				if !ack.Accepted {
					t.Fatal(ack)
				}
			case <-time.After(time.Second):
				t.Fatal("entry did not finish admission")
			}
			if order := nextImmediateOrder(t, broker); order.Qty != tc.want || order.LimitPrice != 10.05 {
				t.Fatalf("unexpected broker order: %+v, want %v shares at 10.05", order, tc.want)
			}
		})
	}
}

func TestImmediateRiskEntryFundsFractionalSharesAtEntryLimit(t *testing.T) {
	broker := newHeldTestBroker()
	broker.fractional = true
	at := time.Date(2026, 10, 6, 14, 0, 0, 0, time.UTC)
	c, clk, _, ctx := newHeldCoreWithBroker(t, at, nil, nil, nil, broker)
	publishRiskTestAccount(t, c, AccountSnapshot{Venue: "v", BuyingPower: 15.075, AvailableCash: 15.075, TsMs: clk.Now().UnixMilli()})
	feedImmediatePrice(t, c, ctx, 1, clk.Now(), 10, 10.02, 10.01)
	command := immediateBuy()
	command.Value, command.MaxQty = .20, 1.818181818
	if ack := c.Do(command); !ack.Accepted {
		t.Fatal(ack)
	}
	if order := nextImmediateOrder(t, broker); order.Qty < 1.499999999 || order.Qty > 1.5 || order.Session != SessionRTH || order.LimitPrice != 10.05 {
		t.Fatalf("unexpected broker order: %+v", order)
	}
}

func TestImmediateRiskEntryUsesFullEligibleTradePrecision(t *testing.T) {
	c, clk, broker, ctx := newRiskCoreWithoutPrint(t)
	feedImmediatePrice(t, c, ctx, 1, clk.Now(), .5001, .5002, .500141)
	command := immediateBuy()
	command.BuyStop, command.SellStop, command.EntryLimit = .5002, .5000, .5302
	command.Value, command.MaxQty = .10, 1000
	if ack := c.Do(command); !ack.Accepted {
		t.Fatal(ack)
	}
	if order := nextImmediateOrder(t, broker); order.Qty != 709 || order.LimitPrice != .5302 {
		t.Fatalf("unexpected broker order: %+v", order)
	}
}

func TestImmediateRiskEntryRejectsStaleOrNonmarketablePreview(t *testing.T) {
	c, clk, broker, ctx := newRiskCoreWithoutPrint(t)
	feedImmediatePrice(t, c, ctx, 1, clk.Now(), 10.06, 10.08, 10.07)
	if ack := c.Do(immediateBuy()); ack.Accepted || !strings.Contains(ack.Reason, "marketable") {
		t.Fatal(ack)
	}
	clk.Advance(time.Millisecond)
	feedImmediatePrice(t, c, ctx, 2, clk.Now(), 10, 10.02, 10.01)
	clk.Advance(1001 * time.Millisecond)
	if ack := c.Do(immediateBuy()); ack.Accepted || !strings.Contains(ack.Reason, "bid and ask") {
		t.Fatal(ack)
	}
	select {
	case order := <-broker.submits:
		t.Fatalf("invalid click submitted %+v", order)
	default:
	}
}

func TestImmediateRiskEntryRecoversAfterBookClockRegression(t *testing.T) {
	c, clk, broker, ctx := newRiskCoreWithoutPrint(t)
	feedImmediatePrice(t, c, ctx, 1, clk.Now(), 10, 10.02, 10.01)
	initialClock := clk.Now().UnixMilli()
	book := TrailBook{Symbol: immediateTestSymbol, Bid: 10, Ask: 10.02, Generation: 1, Coverage: 1}

	clk.Advance(100 * time.Millisecond)
	regressedClock := initialClock - 1
	book.BidTsMs, book.AskTsMs = &regressedClock, &regressedClock
	feedProtectionBook(t, c, ctx, book)
	if market := c.PreviewImmediateRiskMarket(ctx, book.Symbol); market.Reason != "fresh bid and ask required" {
		t.Fatalf("regressing book should block the preview: %+v", market)
	}

	// A new frame can restore clock order without refreshing an unchanged side.
	clk.Advance(time.Second)
	advancedClock := clk.Now().UnixMilli()
	book.BidTsMs, book.AskTsMs = &initialClock, &advancedClock
	feedProtectionBook(t, c, ctx, book)
	if market := c.PreviewImmediateRiskMarket(ctx, book.Symbol); market.Reason != "fresh bid and ask required" {
		t.Fatalf("unchanged bid should retain its original receipt age: %+v", market)
	}
	if ack := c.Do(immediateBuy()); ack.Accepted || ack.Reason != "fresh bid and ask required" {
		t.Fatalf("stale bid should block submission: %+v", ack)
	}

	clk.Advance(time.Millisecond)
	recoveredClock := clk.Now().UnixMilli()
	book.BidTsMs = &recoveredClock
	feedProtectionBook(t, c, ctx, book)
	if market := c.PreviewImmediateRiskMarket(ctx, book.Symbol); market.Reason != "" {
		t.Fatalf("fresh book did not recover the preview: %+v", market)
	}
	if ack := c.Do(immediateBuy()); !ack.Accepted {
		t.Fatalf("fresh book did not recover submission: %+v", ack)
	}
	if order := nextImmediateOrder(t, broker); order.LimitPrice != 10.05 {
		t.Fatalf("unexpected reviewed limit: %+v", order)
	}
}

func TestImmediateRiskEntryShortBookPricePreservesReviewedLimit(t *testing.T) {
	c, clk, b, ctx := newRiskCoreWithoutPrint(t)
	feedImmediatePrice(t, c, ctx, 1, clk.Now(), 10, 10.02, 10.01)
	command := immediateBuy()
	command.Side, command.BuyStop, command.SellStop = SideShort, 10, 10.12
	command.MaxQty = 909
	command.BuyCushion = LimitCushion{BookLevel: 3}
	command.ReviewedDepth, command.EntryLimit = 9.97, 9.97
	ack := c.Do(command)
	if !ack.Accepted {
		t.Fatal(ack)
	}
	entry := nextImmediateOrder(t, b)
	if entry.Side != SideShort || entry.Type != TypeLimit || entry.LimitPrice != 9.97 || entry.Qty != 909 {
		t.Fatalf("reviewed short order: %+v", entry)
	}
}

func immediateBuyFill(b *heldTestBroker, orderID string, timeMs int64, qty, cumulative, leaves float64) {
	b.ev <- OrderFilled{F: Fill{Venue: "v", OrderID: orderID, Symbol: immediateTestSymbol, Side: SideBuy,
		Qty: qty, Price: 10.02, TsMs: timeMs}, CumQty: cumulative, LeavesQty: leaves, AvgPrice: 10.02}
}

func TestImmediateRiskEntryTimeoutPreservesPartialAndLateFills(t *testing.T) {
	c, clk, b, ctx := newRiskCoreWithoutPrint(t)
	feedImmediatePrice(t, c, ctx, 1, clk.Now(), 10, 10.02, 10.01)
	ack := c.Do(immediateBuy())
	if !ack.Accepted {
		t.Fatal(ack)
	}
	nextImmediateOrder(t, b)
	entry := waitHeldOrder(t, c, ack.OrderID, HeldActivating)
	clk.Advance(2000 * time.Millisecond)
	waitHeldOrder(t, c, entry.ID, HeldCancelRequested)
	if b.cancelCount() != 0 {
		t.Fatal("cancel dispatched before acceptance")
	}
	immediateBuyFill(b, entry.ID, clk.Now().UnixMilli(), 200, 200, 388)
	waitOrder(t, c, entry.ID, func(o Order) bool { return o.Held.CancelSent })
	b.ev <- OrderAccepted{V: "v", OID: entry.ID, Ts: clk.Now().UnixMilli()}
	waitOrder(t, c, entry.RiskEntry.StopID, func(o Order) bool { return o.Qty == 200 })
	immediateBuyFill(b, entry.ID, clk.Now().UnixMilli()+1, 20, 220, 368)
	waitOrder(t, c, entry.RiskEntry.StopID, func(o Order) bool { return o.Qty == 220 })
	select {
	case order := <-b.submits:
		t.Fatalf("timeout triggered an exit: %+v", order)
	default:
	}
}

func TestImmediateRiskEntryBreachBeforeFillExitsAfterRebound(t *testing.T) {
	c, clk, b, ctx := newRiskCoreWithoutPrint(t)
	feedImmediatePrice(t, c, ctx, 1, clk.Now(), 10, 10.02, 10.01)
	command := immediateBuy()
	command.CancelAfterMs = 0
	ack := c.Do(command)
	if !ack.Accepted {
		t.Fatal(ack)
	}
	nextImmediateOrder(t, b)
	clk.Advance(time.Millisecond)
	feedImmediatePrice(t, c, ctx, 2, clk.Now(), 9.89, 9.90, 9.90)
	waitHeldOrder(t, c, ack.OrderID, HeldCancelRequested)
	clk.Advance(time.Millisecond)
	feedImmediatePrice(t, c, ctx, 3, clk.Now(), 10.01, 10.02, 10.01)
	immediateBuyFill(b, ack.OrderID, clk.Now().UnixMilli(), 20, 20, 568)
	exit := nextImmediateOrder(t, b)
	if exit.Side != SideSell || exit.Qty != 20 || exit.Type != TypeMarket {
		t.Fatalf("late fill exit: %+v", exit)
	}
}

func TestImmediateRiskEntryFillAfterConfirmedCancelRearmsProtection(t *testing.T) {
	c, clk, b, ctx := newRiskCoreWithoutPrint(t)
	feedImmediatePrice(t, c, ctx, 1, clk.Now(), 10, 10.02, 10.01)
	ack := c.Do(immediateBuy())
	if !ack.Accepted {
		t.Fatal(ack)
	}
	nextImmediateOrder(t, b)
	entry := waitHeldOrder(t, c, ack.OrderID, HeldActivating)
	b.ev <- OrderCanceled{V: "v", OID: entry.ID, Ts: clk.Now().UnixMilli()}
	waitOrder(t, c, entry.RiskEntry.StopID, func(o Order) bool { return o.Status == StatusCanceled })
	immediateBuyFill(b, entry.ID, clk.Now().UnixMilli()+1, 20, 20, 568)
	waitOrder(t, c, entry.ID, func(o Order) bool { return o.ExecutedQty == 20 && o.Status == StatusCanceled && o.LeavesQty == 0 })
	waitOrder(t, c, entry.RiskEntry.StopID, func(o Order) bool { return o.Working() && o.Qty == 20 })
	clk.Advance(time.Millisecond)
	feedImmediatePrice(t, c, ctx, 2, clk.Now(), 9.89, 9.90, 9.89)
	exit := nextImmediateOrder(t, b)
	if exit.Side != SideSell || exit.Qty != 20 {
		t.Fatalf("late fill was not protected: %+v", exit)
	}
}

func TestImmediateRiskEntryBreachedAddExitsOnlyLateAddedShares(t *testing.T) {
	c, clk, b, ctx := newRiskCoreWithoutPrint(t)
	feedImmediatePrice(t, c, ctx, 1, clk.Now(), 10, 10.02, 10.01)
	first := immediateBuy()
	first.SellStop, first.MaxQty = 9.80, 100
	ack := c.Do(first)
	if !ack.Accepted {
		t.Fatal(ack)
	}
	nextImmediateOrder(t, b)
	entry := waitHeldOrder(t, c, ack.OrderID, HeldActivating)
	immediateBuyFill(b, entry.ID, clk.Now().UnixMilli(), 100, 100, 0)
	stop := waitOrder(t, c, entry.RiskEntry.StopID, func(o Order) bool { return o.Qty == 100 })

	add := immediateBuy()
	add.SharedEntryID, add.SellStop, add.MaxQty = entry.ID, 9.95, 50
	ack = c.Do(add)
	if !ack.Accepted {
		t.Fatal(ack)
	}
	nextImmediateOrder(t, b)
	clk.Advance(time.Millisecond)
	feedImmediatePrice(t, c, ctx, 2, clk.Now(), 9.94, 9.95, 9.94)
	waitHeldOrder(t, c, ack.OrderID, HeldCancelRequested)
	immediateBuyFill(b, ack.OrderID, clk.Now().UnixMilli(), 20, 20, 30)
	exit := nextImmediateOrder(t, b)
	if exit.Side != SideSell || exit.Qty != 20 {
		t.Fatalf("detached exit: %+v", exit)
	}
	b.ev <- OrderFilled{F: Fill{Venue: "v", OrderID: exit.ClientOrderID, Symbol: immediateTestSymbol, Side: SideSell,
		Qty: 20, Price: 9.94, TsMs: clk.Now().UnixMilli()}, CumQty: 20, AvgPrice: 9.94}
	waitOrder(t, c, exit.ClientOrderID, func(o Order) bool { return o.ExecutedQty == 20 })
	clk.Advance(time.Millisecond)
	feedImmediatePrice(t, c, ctx, 3, clk.Now(), 9.79, 9.80, 9.79)
	originalExit := nextImmediateOrder(t, b)
	if originalExit.ClientOrderID != stop.ID || originalExit.Qty != 100 {
		t.Fatalf("shared protection after the late add exit: %+v", originalExit)
	}
}
