package exec

import (
	"context"
	"errors"
	"math"
	"testing"
	"time"

	"github.com/earlisreal/eTape/engine/internal/clock"
)

func newRiskCoreWithoutPrint(t *testing.T) (*Core, *clock.Fake, *heldTestBroker, context.Context) {
	t.Helper()
	c, clk, b, ctx := newHeldCore(t, time.Date(2026, 10, 6, 14, 0, 0, 0, time.UTC))
	publishRiskTestAccount(t, c, AccountSnapshot{Venue: "v", BuyingPower: 100000, AvailableCash: 100000, TsMs: clk.Now().UnixMilli()})
	return c, clk, b, ctx
}

func publishRiskTestAccount(t *testing.T, c *Core, account AccountSnapshot) {
	t.Helper()
	c.PublishBrokerEvent(BrokerAccount{Account: account})
	deadline := time.After(time.Second)
	for {
		select {
		case u := <-c.Updates():
			if a, ok := u.(AccountUpdate); ok && a.Account.Venue == account.Venue && a.Account.TsMs == account.TsMs {
				return
			}
		case <-deadline:
			t.Fatal("account refresh missing")
		}
	}
}

func newRiskCore(t *testing.T) (*Core, *clock.Fake, *heldTestBroker, context.Context) {
	t.Helper()
	c, clk, b, ctx := newRiskCoreWithoutPrint(t)
	feedCorroboratedPrint(t, c, ctx, eligible(1, clk.Now(), 9))
	until := time.Now().Add(time.Second)
	for !c.PreviewEligiblePrint(ctx, "AAPL").Trusted {
		if time.Now().After(until) {
			t.Fatal("eligible preview missing")
		}
		time.Sleep(time.Millisecond)
	}
	return c, clk, b, ctx
}

func TestRiskEntryTriggersAtChartRoundedPrice(t *testing.T) {
	c, clk, broker, ctx := newRiskCoreWithoutPrint(t)
	ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 3.0700000000000003, SellStop: 3.04,
		Mode: "Dollar", Value: 0.5, MaxQty: 4, BuyCushion: LimitCushion{Value: 1, Unit: "%"}, SellCushion: LimitCushion{Value: 1, Unit: "%"}})
	if !ack.Accepted {
		t.Fatalf("admission: %+v", ack)
	}
	waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(1, clk.Now(), 3.0699))
	waitHeldOrder(t, c, ack.OrderID, HeldArmed)
	select {
	case req := <-broker.submits:
		t.Fatalf("submitted below trigger: %+v", req)
	default:
	}
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(2, clk.Now(), 3.07))
	select {
	case req := <-broker.submits:
		if req.ClientOrderID != ack.OrderID || req.Type != TypeLimit || req.Qty != 4 || req.LimitPrice != 3.11 {
			t.Fatalf("triggered child: %+v", req)
		}
	case <-time.After(time.Second):
		t.Fatal("$3.07 touch did not activate chart-rounded buy stop")
	}
}

func TestRiskEntryWaitsForFreshPrint(t *testing.T) {
	for _, state := range []string{"missing", "stale"} {
		t.Run(state, func(t *testing.T) {
			c, clk, broker, ctx := newRiskCoreWithoutPrint(t)
			if state == "stale" {
				feedCorroboratedPrint(t, c, ctx, eligible(1, clk.Now(), 10.1))
				until := time.Now().Add(time.Second)
				for !c.PreviewEligiblePrint(ctx, "AAPL").Trusted {
					if time.Now().After(until) {
						t.Fatal("eligible preview missing")
					}
					time.Sleep(time.Millisecond)
				}
				clk.Advance(2001 * time.Millisecond)
			}
			ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 10, SellStop: 9.8, Mode: "Dollar", Value: 100, MaxQty: 500})
			if !ack.Accepted {
				t.Fatalf("%s trade blocked acceptance: %+v", state, ack)
			}
			entry := waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
			if entry.Qty != 500 || entry.Held.PausedReason != "Waiting for market data" {
				t.Fatalf("waiting risk entry: %+v", entry)
			}
			select {
			case req := <-broker.submits:
				t.Fatalf("submitted before a fresh trade: %+v", req)
			default:
			}
			clk.Advance(time.Millisecond)
			feedCorroboratedPrint(t, c, ctx, eligible(2, clk.Now(), 10))
			entry = waitHeldOrder(t, c, entry.ID, HeldActivating)
			if entry.Held.PausedReason != "" {
				t.Fatalf("waiting reason survived activation: %+v", entry.Held)
			}
			select {
			case req := <-broker.submits:
				if req.ClientOrderID != entry.ID || req.Type != TypeLimit || req.Qty != 500 {
					t.Fatalf("triggered child: %+v", req)
				}
			case <-time.After(time.Second):
				t.Fatal("fresh qualifying trade did not activate")
			}
		})
	}
}

func TestStopDistanceRiskEntryRepricesPairBeforeDispatch(t *testing.T) {
	c, clk, broker, ctx := newRiskCore(t)
	entryPct, stopPct := 5.0, 10.0
	ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 20, SellStop: 19.8,
		Mode: "Dollar", Value: 100, MaxQty: 1000, EntryStopDistancePct: &entryPct, ProtectionStopDistancePct: &stopPct})
	if !ack.Accepted {
		t.Fatalf("admission: %+v", ack)
	}
	entry := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.RiskEntry != nil })
	stopID := entry.RiskEntry.StopID
	if edit := c.Do(ReplaceOrder{Venue: "v", OrderID: stopID, Qty: 1000, StopPrice: 19.6,
		ExpectedHeldPhase: HeldWaiting, ExpectedRiskEntryPhase: "WAITING"}); !edit.Accepted {
		t.Fatalf("waiting edit: %+v", edit)
	}
	stop := waitOrder(t, c, stopID, func(o Order) bool { return o.StopPrice == 19.6 })
	if math.Abs(stop.LimitPrice-19.56) > 1e-8 {
		t.Fatalf("pending protection limit: %g", stop.LimitPrice)
	}
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(2, clk.Now(), 20))
	select {
	case req := <-broker.submits:
		if req.Qty != 217 || math.Abs(req.LimitPrice-20.02) > 1e-8 {
			t.Fatalf("dispatched entry: %+v", req)
		}
	case <-time.After(time.Second):
		t.Fatal("entry did not dispatch")
	}
	if edit := c.Do(ReplaceOrder{Venue: "v", OrderID: stopID, StopPrice: 19.5,
		ExpectedHeldPhase: HeldWaiting, ExpectedRiskEntryPhase: "ACTIVATED"}); !edit.Accepted {
		t.Fatalf("post-dispatch edit: %+v", edit)
	}
	stop = waitOrder(t, c, stopID, func(o Order) bool { return o.StopPrice == 19.5 })
	if math.Abs(stop.LimitPrice-19.46) > 1e-8 {
		t.Fatalf("protection should use the dispatched dollar cushion: %g", stop.LimitPrice)
	}
}

func TestStopDistanceRiskEntryTrailEditRechecksBudget(t *testing.T) {
	c, _, _, _ := newRiskCore(t)
	pct := 5.0
	ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 20, SellStop: 19,
		Mode: "Dollar", Value: 100, MaxQty: 100, EntryStopDistancePct: &pct,
		ProtectionStopDistancePct: &pct, Protection: &TrailConfig{Mode: "PRICE", Value: 0.5, Pricing: "CUSHION"}})
	if !ack.Accepted {
		t.Fatalf("admission: %+v", ack)
	}
	entry := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.RiskEntry != nil })
	stop := waitOrder(t, c, entry.RiskEntry.StopID, func(o Order) bool { return o.Held != nil })
	config := stop.Held.Trail.Config
	config.Cushion = LimitCushion{Unit: "$", Value: 0.95}
	if edit := c.Do(EditTrail{Venue: "v", OrderID: stop.ID, ExpectedHeldPhase: HeldWaiting, ExpectedStop: 19, Config: config}); !edit.Accepted {
		t.Fatalf("trail edit: %+v", edit)
	}
	entry = waitOrder(t, c, entry.ID, func(o Order) bool { return o.Qty == 50 })
	stop = waitOrder(t, c, stop.ID, func(o Order) bool { return math.Abs(o.LimitPrice-18.05) < 1e-8 })
	if entry.RiskEntry.ProtectionStopDistancePct != nil || entry.RiskEntry.EntryStopDistancePct == nil || stop.Held.Trail.Config.Cushion != config.Cushion {
		t.Fatalf("edited recipe: %+v, trail: %+v", entry.RiskEntry, stop.Held.Trail)
	}
}

type riskEntryTestDemand struct {
	heldDemandStub
	beforeAcquire func()
	err           error
}

func (d *riskEntryTestDemand) Acquire(ctx context.Context, id, symbol string) error {
	if d.beforeAcquire != nil {
		d.beforeAcquire()
	}
	if d.err != nil {
		return d.err
	}
	return d.heldDemandStub.Acquire(ctx, id, symbol)
}

func TestRiskEntryRechecksFreshPrintAfterTickerAcquisition(t *testing.T) {
	for _, state := range []string{"fresh", "expired"} {
		t.Run(state, func(t *testing.T) {
			c, clk, broker, _ := newRiskCore(t)
			if state == "expired" {
				demand := &riskEntryTestDemand{beforeAcquire: func() { clk.Advance(1500 * time.Millisecond) }}
				if ack := c.Do(ConfigureHeldDemand{Demand: demand}); !ack.Accepted {
					t.Fatalf("configure delayed subscription: %+v", ack)
				}
			}
			ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 8.9, SellStop: 8.7, Mode: "Dollar", Value: 100, MaxQty: 500})
			if !ack.Accepted {
				t.Fatalf("admission: %+v", ack)
			}
			if state == "expired" {
				if current := c.order(ack.OrderID); current.Held.Phase != HeldWaiting {
					t.Fatalf("expired print activated entry: %+v", current.Held)
				}
				entry := waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
				if entry.Held.PausedReason != "Waiting for market data" {
					t.Fatalf("expired print did not wait: %+v", entry.Held)
				}
				select {
				case req := <-broker.submits:
					t.Fatalf("print expired during subscription activated entry: %+v", req)
				default:
				}
			} else {
				waitHeldOrder(t, c, ack.OrderID, HeldActivating)
				select {
				case <-broker.submits:
				case <-time.After(time.Second):
					t.Fatal("fresh already-satisfied BUY did not activate")
				}
			}
		})
	}
}

func TestRiskEntryWaitingForDataPausesOnFeedGap(t *testing.T) {
	c, clk, broker, ctx := newRiskCoreWithoutPrint(t)
	ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 10, SellStop: 9.8, Mode: "Dollar", Value: 100, MaxQty: 500})
	if !ack.Accepted {
		t.Fatalf("admission: %+v", ack)
	}
	waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, EligiblePrint{Gap: true, RecvTsMs: clk.Now().UnixMilli()})
	paused := waitHeldOrder(t, c, ack.OrderID, HeldPaused)
	if paused.Held.PausedReason != "eligible-print gap; resume manually" {
		t.Fatalf("feed gap did not pause custody: %+v", paused.Held)
	}
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(1, clk.Now(), 10.1))
	until := time.Now().Add(time.Second)
	for !c.PreviewEligiblePrint(ctx, "AAPL").Trusted {
		if time.Now().After(until) {
			t.Fatal("feed did not recover")
		}
		time.Sleep(time.Millisecond)
	}
	select {
	case req := <-broker.submits:
		t.Fatalf("feed recovery silently resumed paused risk entry: %+v", req)
	default:
	}
}

func TestRiskEntryStillRequiresAccountAndTicker(t *testing.T) {
	for _, blocker := range []string{"account", "ticker"} {
		t.Run(blocker, func(t *testing.T) {
			c, clk, broker, _ := newRiskCoreWithoutPrint(t)
			reason := "fresh account data required"
			if blocker == "account" {
				clk.Advance(31 * time.Second)
			} else {
				reason = "execution ticker unavailable: offline"
				if ack := c.Do(ConfigureHeldDemand{Demand: &riskEntryTestDemand{err: errors.New("offline")}}); !ack.Accepted {
					t.Fatalf("configure failed subscription: %+v", ack)
				}
			}
			ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 10, SellStop: 9.8, Mode: "Dollar", Value: 100, MaxQty: 500})
			if ack.Accepted || ack.Reason != reason {
				t.Fatalf("%s gate: %+v", blocker, ack)
			}
			select {
			case req := <-broker.submits:
				t.Fatalf("blocked risk entry reached broker: %+v", req)
			default:
			}
		})
	}
}

func TestRiskEntryRevalidatesAfterTickerAcquisition(t *testing.T) {
	for _, blocker := range []string{"account", "session"} {
		t.Run(blocker, func(t *testing.T) {
			c, clk, broker, _ := newRiskCoreWithoutPrint(t)
			delay, reason := 16*time.Second, "fresh account data required"
			if blocker == "session" {
				delay, reason = 6*time.Hour, "risk entry session expired while acquiring ticker"
			}
			demand := &riskEntryTestDemand{beforeAcquire: func() { clk.Advance(delay) }}
			if ack := c.Do(ConfigureHeldDemand{Demand: demand}); !ack.Accepted {
				t.Fatalf("configure delayed subscription: %+v", ack)
			}
			ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 10, SellStop: 9.8, Mode: "Dollar", Value: 100, MaxQty: 500})
			if ack.Accepted || ack.Reason != reason {
				t.Fatalf("%s expired during subscription: %+v", blocker, ack)
			}
			demand.mu.Lock()
			held := len(demand.held)
			demand.mu.Unlock()
			if held != 0 {
				t.Fatalf("failed admission retained %d ticker leases", held)
			}
			select {
			case req := <-broker.submits:
				t.Fatalf("expired admission reached broker: %+v", req)
			default:
			}
		})
	}
}

func TestRiskEntryAdmission(t *testing.T) {
	c, _, broker, _ := newRiskCore(t)
	ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 10, SellStop: 9.8,
		Mode: "Dollar", Value: 100, MaxQty: 500})
	if !ack.Accepted {
		t.Fatalf("admission: %+v", ack)
	}
	entry := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.RiskEntry != nil })
	if entry.Qty != 500 || entry.RiskEntry.Budget != 100 || entry.Held.DeadlineMs != time.Date(2026, 10, 7, 0, 0, 0, 0, time.UTC).UnixMilli() {
		t.Fatalf("risk-sized DAY pair: %+v", entry)
	}
	stop := waitOrder(t, c, entry.RiskEntry.StopID, func(o Order) bool { return o.RiskEntryID == entry.ID })
	if stop.Qty != 0 || stop.ExecutedQty != 0 {
		t.Fatalf("protection must await entry fills: %+v", stop)
	}
	select {
	case req := <-broker.submits:
		t.Fatalf("broker order before trigger: %+v", req)
	default:
	}
	if dup := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 10, SellStop: 9.8, Mode: "Dollar", Value: 100, MaxQty: 500}); dup.Accepted {
		t.Fatal("second pair admitted on working symbol")
	}
}

func TestRiskEntryPartialFillProtectionSurvivesDisarm(t *testing.T) {
	c, clk, broker, ctx := newRiskCore(t)
	ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 10, SellStop: 9.8, Mode: "Dollar", Value: 100, MaxQty: 500})
	entry := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.RiskEntry != nil })
	stop := waitOrder(t, c, entry.RiskEntry.StopID, func(o Order) bool { return o.Held != nil })
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(2, clk.Now(), 10))
	select {
	case req := <-broker.submits:
		if req.Side != SideBuy || req.Qty != 500 {
			t.Fatalf("entry: %+v", req)
		}
	case <-time.After(time.Second):
		t.Fatal("entry did not trigger")
	}
	broker.ev <- OrderAccepted{V: "v", OID: entry.ID, Ts: clk.Now().UnixMilli()}
	broker.ev <- OrderFilled{F: Fill{Venue: "v", OrderID: entry.ID, Symbol: "AAPL", Side: SideBuy, Qty: 100, Price: 10, TsMs: clk.Now().UnixMilli()}, CumQty: 100, AvgPrice: 10}
	waitOrder(t, c, stop.ID, func(o Order) bool { return o.Qty == 100 })
	if disarm := c.Do(Disarm{}); !disarm.Accepted {
		t.Fatalf("disarm: %+v", disarm)
	}
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(3, clk.Now(), 9.8))
	select {
	case req := <-broker.submits:
		if req.Side != SideSell || req.Qty != 100 || req.LimitPrice != 9.8 {
			t.Fatalf("fill-scoped protection: %+v", req)
		}
	case <-time.After(time.Second):
		t.Fatal("protection stopped on disarm")
	}
}

func TestRiskProtectionResumesAndEvaluatesFirstPrintAfterFeedGap(t *testing.T) {
	c, clk, broker, ctx := newRiskCore(t)
	ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 10, SellStop: 9.8, Mode: "Dollar", Value: 100, MaxQty: 500})
	if !ack.Accepted {
		t.Fatalf("admission: %+v", ack)
	}
	entry := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.RiskEntry != nil })
	stopID := entry.RiskEntry.StopID
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(2, clk.Now(), 10))
	select {
	case <-broker.submits:
	case <-time.After(time.Second):
		t.Fatal("entry did not trigger")
	}
	broker.ev <- OrderAccepted{V: "v", OID: entry.ID, Ts: clk.Now().UnixMilli()}
	broker.ev <- OrderFilled{F: Fill{Venue: "v", OrderID: entry.ID, Symbol: "AAPL", Side: SideBuy, Qty: 100, Price: 10, TsMs: clk.Now().UnixMilli()}, CumQty: 100, AvgPrice: 10}
	waitOrder(t, c, stopID, func(o Order) bool { return o.Qty == 100 })
	clk.Advance(time.Millisecond)
	gapAt := clk.Now()
	c.FeedEligiblePrint(ctx, EligiblePrint{Gap: true, RecvTsMs: gapAt.UnixMilli()})
	waitHeldOrder(t, c, stopID, HeldPaused)

	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(3, gapAt, 9.8))
	other := eligible(3, clk.Now(), 9.8)
	other.Symbol = "MSFT"
	feedCorroboratedPrint(t, c, ctx, other)
	select {
	case req := <-broker.submits:
		t.Fatalf("protection triggered without a post-gap AAPL print: %+v", req)
	default:
	}

	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(4, clk.Now(), 9.8))
	select {
	case req := <-broker.submits:
		if req.ClientOrderID != stopID || req.Side != SideSell || req.Qty != 100 || req.LimitPrice != 9.8 {
			t.Fatalf("restored protection: %+v", req)
		}
	case <-time.After(time.Second):
		t.Fatal("the first post-gap AAPL print did not trigger protection")
	}
}

func TestRiskEntryLateFillsDoNotDuplicatePausedProtection(t *testing.T) {
	c, clk, broker, ctx := newRiskCore(t)
	ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 10, SellStop: 9.8, Mode: "Dollar", Value: 100, MaxQty: 500})
	entry := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.RiskEntry != nil })
	stop := waitOrder(t, c, entry.RiskEntry.StopID, func(o Order) bool { return o.Held != nil })
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(2, clk.Now(), 10))
	<-broker.submits
	broker.ev <- OrderAccepted{V: "v", OID: entry.ID, Ts: clk.Now().UnixMilli()}
	broker.ev <- OrderFilled{F: Fill{Venue: "v", OrderID: entry.ID, Symbol: "AAPL", Side: SideBuy, Qty: 100, Price: 10, TsMs: clk.Now().UnixMilli()}, CumQty: 100, AvgPrice: 10}
	waitOrder(t, c, stop.ID, func(o Order) bool { return o.Qty == 100 })
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(3, clk.Now(), 9.8))
	<-broker.submits
	broker.ev <- OrderAccepted{V: "v", OID: stop.ID, Ts: clk.Now().UnixMilli()}
	c.FeedEligiblePrint(ctx, EligiblePrint{Gap: true})
	// Synchronize the gap through the public preview query.
	for c.PreviewEligiblePrint(ctx, "AAPL").Trusted {
		time.Sleep(time.Millisecond)
	}
	broker.ev <- OrderFilled{F: Fill{Venue: "v", OrderID: entry.ID, Symbol: "AAPL", Side: SideBuy, Qty: 20, Price: 10, TsMs: clk.Now().UnixMilli()}, CumQty: 120, AvgPrice: 10}
	var late Order
	deadline := time.After(time.Second)
	for late.ID == "" {
		select {
		case u := <-c.Updates():
			if update, ok := u.(OrderUpdate); ok && update.Order.RiskEntryID == entry.ID && update.Order.ID != stop.ID {
				late = update.Order
			}
		case <-deadline:
			t.Fatal("late fill protection missing")
		}
	}
	if late.Qty != 20 || late.Held.Phase != HeldPaused {
		t.Fatalf("late protection: %+v", late)
	}
	broker.ev <- OrderFilled{F: Fill{Venue: "v", OrderID: entry.ID, Symbol: "AAPL", Side: SideBuy, Qty: 10, Price: 10, TsMs: clk.Now().UnixMilli()}, CumQty: 130, AvgPrice: 10}
	deadline = time.After(time.Second)
	for {
		select {
		case u := <-c.Updates():
			if update, ok := u.(OrderUpdate); ok && update.Order.RiskEntryID == entry.ID && update.Order.ID != stop.ID && update.Order.ID != late.ID {
				if update.Order.Qty != 10 {
					t.Fatalf("duplicate coverage: %+v", update.Order)
				}
				return
			}
		case <-deadline:
			t.Fatal("additional late fill protection missing")
		}
	}
}

func TestRiskEntryDragRevalidatesEntryActivation(t *testing.T) {
	c, clk, broker, ctx := newRiskCore(t)
	ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 10, SellStop: 9.8, Mode: "Dollar", Value: 100, MaxQty: 500, BuyCushion: LimitCushion{Value: 0.05, Unit: "$"}})
	entry := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.RiskEntry != nil })
	stop := waitOrder(t, c, entry.RiskEntry.StopID, func(o Order) bool { return o.Held != nil })
	if entry.Qty != 400 {
		t.Fatalf("cushion risk size: %+v", entry)
	}
	edit := c.Do(ReplaceOrder{Venue: "v", OrderID: entry.ID, Qty: 222, StopPrice: 10.2, ExpectedHeldPhase: HeldWaiting, ExpectedRiskEntryPhase: "WAITING"})
	if !edit.Accepted {
		t.Fatalf("waiting edit: %+v", edit)
	}
	entry = waitOrder(t, c, entry.ID, func(o Order) bool { return o.StopPrice == 10.2 })
	if entry.Qty != 222 || math.Abs(entry.LimitPrice-10.25) > 1e-8 {
		t.Fatalf("original budget sizing: %+v", entry)
	}
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(2, clk.Now(), 10.2))
	<-broker.submits
	broker.ev <- OrderAccepted{V: "v", OID: entry.ID, Ts: clk.Now().UnixMilli()}
	waitHeldOrder(t, c, entry.ID, HeldWorking)
	if stale := c.Do(ReplaceOrder{Venue: "v", OrderID: stop.ID, StopPrice: 9.9, ExpectedHeldPhase: HeldWaiting, ExpectedRiskEntryPhase: "WAITING"}); stale.Accepted {
		t.Fatal("stop drag silently changed sizing semantics after buy activation")
	}
}

func TestRiskStopDragKeepsOldTriggerWhenSharesAreCommitted(t *testing.T) {
	c, clk, broker, ctx := newRiskCore(t)
	ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 10, SellStop: 9.8,
		Mode: "Dollar", Value: 100, MaxQty: 5})
	if !ack.Accepted {
		t.Fatalf("risk entry: %+v", ack)
	}
	entry := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.RiskEntry != nil })
	stopID := entry.RiskEntry.StopID
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(2, clk.Now(), 10))
	select {
	case req := <-broker.submits:
		if req.ClientOrderID != entry.ID || req.Qty != 5 {
			t.Fatalf("entry child: %+v", req)
		}
	case <-time.After(time.Second):
		t.Fatal("entry did not trigger")
	}
	broker.ev <- OrderAccepted{V: "v", OID: entry.ID, Ts: clk.Now().UnixMilli()}
	broker.ev <- OrderFilled{F: Fill{Venue: "v", OrderID: entry.ID, Symbol: "AAPL", Side: SideBuy, Qty: 5, Price: 10}, CumQty: 5, AvgPrice: 10}
	stop := waitOrder(t, c, stopID, func(o Order) bool { return o.Qty == 5 })
	sell := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideSell, Type: TypeLimit, TIF: TIFDay, Qty: 2, LimitPrice: 10.1})
	if !sell.Accepted {
		t.Fatalf("independent sell: %+v", sell)
	}
	select {
	case <-broker.submits:
	case <-time.After(time.Second):
		t.Fatal("independent sell did not reach broker")
	}
	broker.ev <- OrderAccepted{V: "v", OID: sell.OrderID, Ts: clk.Now().UnixMilli()}
	waitOrder(t, c, sell.OrderID, func(o Order) bool { return o.Status == StatusAccepted })
	move := ReplaceOrder{Venue: "v", OrderID: stopID, StopPrice: 9.9,
		ExpectedHeldPhase: stop.Held.Phase, ExpectedRiskEntryPhase: "ACTIVATED"}
	if edited := c.Do(move); !edited.Accepted {
		t.Fatalf("non-crossing edit: %+v", edited)
	}
	move.StopPrice = 10
	if edited := c.Do(move); edited.Accepted || edited.Reason != "stop stays at $9.9: 5 shares needed, 3 available" {
		t.Fatalf("immediately triggering edit: %+v", edited)
	}
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(3, clk.Now(), 9.9))
	broker.ev <- OrderCanceled{V: "v", OID: sell.OrderID, Ts: clk.Now().UnixMilli()}
	waitOrder(t, c, sell.OrderID, func(o Order) bool { return o.Status == StatusCanceled })
	select {
	case req := <-broker.submits:
		t.Fatalf("overlapping protective order reached broker: %+v", req)
	default:
	}
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(4, clk.Now(), 9.9))
	select {
	case req := <-broker.submits:
		if req.ClientOrderID != stopID || req.Qty != 5 || req.LimitPrice != 9.9 {
			t.Fatalf("wrong protective order after sell canceled: %+v", req)
		}
	case <-time.After(time.Second):
		t.Fatal("protection was lost while the sell was working")
	}
}

func TestRiskEntryRecoveryKeepsPairPausedWithoutBrokerReplay(t *testing.T) {
	c, clk, _, ctx := newRiskCore(t)
	ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 10, SellStop: 9.8, Mode: "CashPct", Value: 1, MaxQty: 40})
	entry := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.RiskEntry != nil })
	stop := waitOrder(t, c, entry.RiskEntry.StopID, func(o Order) bool { return o.Held != nil })
	if entry.Qty != 40 || entry.RiskEntry.Budget != 1000 {
		t.Fatalf("preview cap and Cash risk: %+v", entry)
	}
	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, EligiblePrint{Gap: true, RecvTsMs: clk.Now().UnixMilli()})
	waitHeldOrder(t, c, stop.ID, HeldPaused)
	broker := newHeldTestBroker()
	recovered := NewCore(CoreConfig{Venues: []VenueID{"v"}, Gate: c.gate, Store: c.store, Brokers: map[VenueID]Broker{"v": broker}, Clock: clk})
	if err := recovered.Recover(ctx); err != nil {
		t.Fatal(err)
	}
	restored := waitHeldOrder(t, recovered, entry.ID, HeldPaused)
	protection := waitHeldOrder(t, recovered, stop.ID, HeldPaused)
	if restored.RiskEntry == nil || restored.RiskEntry.StopID != stop.ID || protection.RiskEntryID != entry.ID {
		t.Fatal("pair linkage lost during recovery")
	}
	if protection.Held.PausedReason != "engine restarted; resume manually" {
		t.Fatalf("restart retained the feed-gap pause: %+v", protection.Held)
	}
	select {
	case req := <-broker.submits:
		t.Fatalf("restart replayed order: %+v", req)
	default:
	}
}

func TestRiskEntryReconciledFillsGrowPausedProtection(t *testing.T) {
	c, clk, broker, ctx := newRiskCore(t)
	ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 10, SellStop: 9.8, Mode: "Dollar", Value: 100, MaxQty: 500})
	entry := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.RiskEntry != nil })
	stop := waitOrder(t, c, entry.RiskEntry.StopID, func(o Order) bool { return o.Held != nil })
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(2, clk.Now(), 10))
	<-broker.submits
	broker.ev <- OrderAccepted{V: "v", OID: entry.ID, Ts: clk.Now().UnixMilli()}
	waitHeldOrder(t, c, entry.ID, HeldWorking)
	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, EligiblePrint{Gap: true, RecvTsMs: clk.Now().UnixMilli()})
	waitHeldOrder(t, c, stop.ID, HeldPaused)
	broker.ev <- BrokerConnDown{V: "v"}
	waitOrder(t, c, stop.ID, func(o Order) bool {
		return o.Held.PausedReason == "venue connection lost; reconcile and resume manually"
	})
	entry.Type = TypeLimit
	entry.Held = nil
	entry.RiskEntry = nil
	entry.ExecutedQty = 100
	entry.LeavesQty = 400
	entry.Status = StatusPartiallyFilled
	broker.ev <- BrokerSnapshot{V: "v", Account: AccountSnapshot{Venue: "v", BuyingPower: 100000, AvailableCash: 100000, TsMs: clk.Now().UnixMilli()}, Positions: []Position{{Venue: "v", Symbol: "AAPL", Qty: 100, AvgPrice: 10}}, Orders: []Order{entry}}
	updated := waitOrder(t, c, stop.ID, func(o Order) bool { return o.Qty == 100 })
	if updated.Held.Phase != HeldPaused {
		t.Fatal("reconciliation automatically resumed protection")
	}
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(3, clk.Now(), 9.9))
	for !c.PreviewEligiblePrint(ctx, "AAPL").Trusted {
		time.Sleep(time.Millisecond)
	}
	if resume := c.Do(ResumeHeldOrder{Venue: "v", OrderID: stop.ID}); !resume.Accepted {
		t.Fatalf("resume: %+v", resume)
	}
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(4, clk.Now(), 9.8))
	select {
	case req := <-broker.submits:
		if req.Side != SideSell || req.Qty != 100 {
			t.Fatalf("reconciled protection: %+v", req)
		}
	case <-time.After(time.Second):
		t.Fatal("resumed protection missing")
	}
}

func TestRiskEntryWaitingEditCapsReviewedQuantity(t *testing.T) {
	c, _, _, _ := newRiskCore(t)
	ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 10, SellStop: 9.8, Mode: "Dollar", Value: 100, MaxQty: 500})
	entry := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.RiskEntry != nil })
	if edit := c.Do(ReplaceOrder{Venue: "v", OrderID: entry.ID, Qty: 100, StopPrice: 10, ExpectedHeldPhase: HeldWaiting, ExpectedRiskEntryPhase: "WAITING"}); !edit.Accepted {
		t.Fatalf("edit: %+v", edit)
	}
	updated := waitOrder(t, c, entry.ID, func(o Order) bool { return o.RiskEntry != nil })
	if updated.Qty != 100 {
		t.Fatalf("entry grew above reviewed preview: %+v", updated)
	}
}

func TestRiskEntryReconciledLateFillRequiresResume(t *testing.T) {
	c, clk, broker, ctx := newRiskCore(t)
	ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 10, SellStop: 9.8, Mode: "Dollar", Value: 100, MaxQty: 500})
	entry := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.RiskEntry != nil })
	stop := waitOrder(t, c, entry.RiskEntry.StopID, func(o Order) bool { return o.Held != nil })
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(2, clk.Now(), 10))
	<-broker.submits
	broker.ev <- OrderAccepted{V: "v", OID: entry.ID, Ts: clk.Now().UnixMilli()}
	broker.ev <- OrderFilled{F: Fill{Venue: "v", OrderID: entry.ID, Symbol: "AAPL", Side: SideBuy, Qty: 100, Price: 10, TsMs: clk.Now().UnixMilli()}, CumQty: 100, AvgPrice: 10}
	waitOrder(t, c, stop.ID, func(o Order) bool { return o.Qty == 100 })
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(3, clk.Now(), 9.8))
	<-broker.submits
	broker.ev <- OrderAccepted{V: "v", OID: stop.ID, Ts: clk.Now().UnixMilli()}
	stop = waitHeldOrder(t, c, stop.ID, HeldWorking)
	broker.ev <- BrokerConnDown{V: "v"}
	for c.PreviewEligiblePrint(ctx, "AAPL").Trusted {
		time.Sleep(time.Millisecond)
	}
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(4, clk.Now(), 9.8))
	for !c.PreviewEligiblePrint(ctx, "AAPL").Trusted {
		time.Sleep(time.Millisecond)
	}
	entry.Type, entry.Held, entry.RiskEntry = TypeLimit, nil, nil
	entry.ExecutedQty, entry.LeavesQty, entry.Status = 120, 380, StatusPartiallyFilled
	stop.Type, stop.Held, stop.RiskEntryID = TypeLimit, nil, ""
	broker.ev <- BrokerSnapshot{V: "v", Account: AccountSnapshot{Venue: "v", BuyingPower: 100000, AvailableCash: 100000, TsMs: clk.Now().UnixMilli()}, Positions: []Position{{Venue: "v", Symbol: "AAPL", Qty: 120, AvgPrice: 10}}, Orders: []Order{entry, stop}}
	deadline := time.After(time.Second)
	for {
		select {
		case u := <-c.Updates():
			if update, ok := u.(OrderUpdate); ok && update.Order.RiskEntryID == entry.ID && update.Order.ID != stop.ID {
				if update.Order.Qty != 20 || update.Order.Held.Phase != HeldPaused {
					t.Fatalf("reconciled late protection must await Resume: %+v", update.Order)
				}
				return
			}
		case <-deadline:
			t.Fatal("reconciled late protection missing")
		}
	}
}

func TestRiskEntryMarketOnTriggerUsesExecutionSession(t *testing.T) {
	rth := time.Date(2026, 11, 24, 14, 30, 1, 0, time.UTC)
	pre := rth.Add(-2 * time.Second)
	post := rth.Add(7 * time.Hour)
	const fractionalQty = 1.098901098
	for _, tc := range []struct {
		name          string
		start, exitAt time.Time
		side          Side
		qty           float64
		entryMarket   bool
		exitMarket    bool
	}{
		{"regular fractional long", rth, rth, SideBuy, fractionalQty, true, true},
		{"regular short", rth, rth, SideShort, 1, true, true},
		{"premarket long", pre, pre, SideBuy, 1, false, false},
		{"premarket long exits in regular hours", pre, rth, SideBuy, 1, false, true},
		{"postmarket long", post, post, SideBuy, 1, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b := newHeldTestBroker()
			b.fractional = tc.qty != 1
			c, clk, _, ctx := newHeldCoreWithBroker(t, tc.start, nil, nil, nil, b)
			publishRiskTestAccount(t, c, AccountSnapshot{
				Venue: "v", BuyingPower: 1000, AvailableCash: 1000, TsMs: clk.Now().UnixMilli(),
			})

			const symbol = "US.NVDA"
			entryTrigger, entryPrint, stopTrigger, exitPrint := 159.52, 159.57, 158.77, 158.45
			if tc.side == SideShort {
				entryTrigger, entryPrint, stopTrigger, exitPrint = 158.77, 158.70, 159.52, 160.10
			}
			cushionPct := 10.0
			ack := c.Do(SubmitRiskEntry{
				Venue: "v", Symbol: symbol, Side: tc.side, BuyStop: entryTrigger, SellStop: stopTrigger,
				Mode: "Dollar", Value: 1, MaxQty: tc.qty, MarketOnTriggerRTH: true,
				EntryStopDistancePct: &cushionPct, ProtectionStopDistancePct: &cushionPct,
			})
			if !ack.Accepted {
				t.Fatalf("admission: %+v", ack)
			}
			entry := waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
			publish := func(seq int64, price float64) {
				t.Helper()
				clk.Advance(time.Millisecond)
				p := eligible(seq, clk.Now(), price)
				p.Symbol = symbol
				feedCorroboratedPrint(t, c, ctx, p)
			}
			assertChild := func(o Order, market bool) {
				t.Helper()
				wantType, wantSession, wantLimit := TypeLimit, o.Session, o.LimitPrice
				if market {
					wantType, wantSession, wantLimit = TypeMarket, SessionRTH, 0
				}
				select {
				case req := <-b.submits:
					if req.ClientOrderID != o.ID || req.Side != o.Side || req.Type != wantType ||
						req.Session != wantSession || req.TIF != TIFDay || req.LimitPrice != wantLimit ||
						req.StopPrice != 0 || math.Abs(req.Qty-tc.qty) > 1e-9 {
						t.Fatalf("child = %+v, want type %v, session %v, limit %v, qty %v", req, wantType, wantSession, wantLimit, tc.qty)
					}
				case <-time.After(time.Second):
					t.Fatal("no child reached broker")
				}
				b.ev <- OrderAccepted{V: "v", OID: o.ID, Ts: clk.Now().UnixMilli()}
				working := waitHeldOrder(t, c, o.ID, HeldWorking)
				if working.Held.MarketChild != market {
					t.Fatalf("wrong persisted child type: %+v", working.Held)
				}
				if market {
					edit := c.Do(ReplaceOrder{Venue: "v", OrderID: o.ID, LimitPrice: o.LimitPrice,
						ExpectedHeldPhase: HeldWorking, ExpectedRiskEntryPhase: "ACTIVATED"})
					if edit.Accepted {
						t.Fatal("market child accepted price modification")
					}
				}
			}

			publish(1, entryPrint)
			assertChild(entry, tc.entryMarket)
			b.ev <- OrderFilled{F: Fill{Venue: "v", OrderID: entry.ID, Symbol: symbol, Side: entry.Side, Qty: tc.qty,
				Price: entryPrint, TsMs: clk.Now().UnixMilli()}, CumQty: tc.qty, AvgPrice: entryPrint}
			stop := waitOrder(t, c, entry.RiskEntry.StopID, func(o Order) bool { return math.Abs(o.Qty-tc.qty) < 1e-9 })
			if advance := tc.exitAt.Sub(clk.Now()); advance > 0 {
				clk.Advance(advance)
			}
			publish(2, exitPrint)
			assertChild(stop, tc.exitMarket)
		})
	}
}

func TestFractionalRiskEntryKeepsPreciseProtectionAfterSale(t *testing.T) {
	b := newHeldTestBroker()
	b.fractional = true
	at := time.Date(2026, 11, 27, 16, 0, 0, 0, time.UTC)
	c, clk, _, ctx := newHeldCoreWithBroker(t, at, nil, nil, nil, b)
	publishRiskTestAccount(t, c, AccountSnapshot{Venue: "v", BuyingPower: 1000, AvailableCash: 1000, TsMs: clk.Now().UnixMilli()})
	symbol := "US.AAPL"
	ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: symbol, BuyStop: 10, SellStop: 9, Mode: "Dollar", Value: .75, MaxQty: .75})
	if !ack.Accepted {
		t.Fatal(ack)
	}
	entry := waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
	if entry.Qty != .75 || entry.Session != SessionRTH || entry.Held.DeadlineMs != time.Date(2026, 11, 27, 18, 0, 0, 0, time.UTC).UnixMilli() {
		t.Fatalf("fractional entry: %+v", entry)
	}

	clk.Advance(time.Millisecond)
	print := eligible(1, clk.Now(), 10)
	print.Symbol = symbol
	feedCorroboratedPrint(t, c, ctx, print)
	select {
	case req := <-b.submits:
		if req.Qty != .75 || req.Session != SessionRTH {
			t.Fatalf("fractional child: %+v", req)
		}
	case <-time.After(time.Second):
		t.Fatal("missing fractional child")
	}
	b.ev <- OrderAccepted{V: "v", OID: entry.ID, Ts: clk.Now().UnixMilli()}
	b.ev <- OrderFilled{F: Fill{Venue: "v", OrderID: entry.ID, Symbol: symbol, Side: SideBuy, Qty: .75, Price: 10, TsMs: clk.Now().UnixMilli()}, CumQty: .75, AvgPrice: 10}
	stop := waitOrder(t, c, entry.RiskEntry.StopID, func(o Order) bool { return o.Qty == .75 })
	b.ev <- BrokerPosition{Position: Position{Venue: "v", Symbol: symbol, Qty: .375, AvgPrice: 10}}
	waitOrder(t, c, stop.ID, func(o Order) bool { return o.Qty == .375 })
}
