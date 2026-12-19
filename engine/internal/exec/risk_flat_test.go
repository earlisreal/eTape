package exec

import (
	"testing"
	"time"
)

func TestFixedRiskStopRetiresAfterManualFullClose(t *testing.T) {
	c, clk, b, _, _, stop := filledRiskPosition(t, nil)
	closeShares := func(qty float64) {
		t.Helper()
		ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideSell, Type: TypeLimit, TIF: TIFDay, LimitPrice: 10, Qty: qty})
		if !ack.Accepted {
			t.Fatal(ack)
		}
		select {
		case req := <-b.submits:
			if req.ClientOrderID != ack.OrderID {
				t.Fatalf("unexpected close order: %+v", req)
			}
		case <-time.After(time.Second):
			t.Fatal("close did not reach broker")
		}
		b.ev <- OrderFilled{F: Fill{Venue: "v", OrderID: ack.OrderID, Symbol: "AAPL", Side: SideSell, Qty: qty,
			Price: 10, TsMs: clk.Now().UnixMilli()}, CumQty: qty, AvgPrice: 10}
	}
	closeShares(40)
	waitOrder(t, c, stop.ID, func(o Order) bool { return o.Working() && o.LeavesQty == 60 })
	closeShares(60)
	waitOrder(t, c, stop.ID, func(o Order) bool { return o.Status == StatusCanceled })
	ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 11, SellStop: 10, Mode: "Dollar", Value: 20, MaxQty: 20})
	if !ack.Accepted {
		t.Fatalf("new Position Cycle blocked: %+v", ack)
	}
}

func TestStockRiskFlatCancelsPartialEntryAndClosesProvenLateFill(t *testing.T) {
	c, clk, b, ctx := newRiskCore(t)
	ack := c.Do(SubmitRiskEntry{Venue: "v", Symbol: "AAPL", BuyStop: 10, SellStop: 9.5, Mode: "Dollar", Value: 50, MaxQty: 100})
	if !ack.Accepted {
		t.Fatal(ack)
	}
	entry := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.RiskEntry != nil })
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(2, clk.Now(), 10))
	select {
	case <-b.submits:
	case <-time.After(time.Second):
		t.Fatal("missing opening order")
	}
	fill := OrderFilled{F: Fill{Venue: "v", OrderID: entry.ID, Symbol: "AAPL", Side: SideBuy, Qty: 40, Price: 10},
		CumQty: 40, LeavesQty: 60, AvgPrice: 10}
	b.ev <- OrderAccepted{V: "v", OID: entry.ID}
	b.ev <- fill
	stop := waitOrder(t, c, entry.RiskEntry.StopID, func(o Order) bool { return o.LeavesQty == 40 })
	b.ev <- BrokerPosition{Position: Position{Venue: "v", Symbol: "AAPL"}}
	waitOrder(t, c, stop.ID, func(o Order) bool { return o.Status == StatusCanceled })
	waitOrder(t, c, entry.ID, func(o Order) bool { return o.Status == StatusCanceled })
	fill.F.Qty, fill.CumQty, fill.LeavesQty = 5, 45, 55
	fill.PositionExecID = "late-fill"
	b.ev <- fill
	b.ev <- fill
	select {
	case exit := <-b.submits:
		if exit.Side != SideSell || exit.Qty != 5 || exit.ClientOrderID == stop.ID {
			t.Fatalf("wrong late-fill exit: %+v", exit)
		}
	case <-time.After(time.Second):
		t.Fatal("missing late-fill exit")
	}
	b.ev <- BrokerPositions{V: "v", Positions: []Position{{Venue: "v", Symbol: "AAPL", Qty: 5}}}
	waitPosition(t, c, "AAPL", 5)
	if b.cancelCount() != 1 || len(b.submits) != 0 {
		t.Fatal("cleanup repeated a broker action")
	}
}

func TestFixedProtectionWaitsForReconciliationAfterBrokerDisconnect(t *testing.T) {
	c, _, b, _, _, stop := filledRiskPosition(t, nil)
	b.ev <- BrokerConnDown{V: "v"}
	waitOrder(t, c, stop.ID, func(o Order) bool { return o.Held.Phase == HeldPaused })
	b.ev <- BrokerSnapshot{V: "v", Positions: []Position{{Symbol: "AAPL", Qty: 100}}}
	waitPositionReadiness(t, c, "v", true)
	if resumed := c.Do(ResumeHeldOrder{Venue: "v", OrderID: stop.ID}); resumed.Accepted {
		t.Fatalf("resumed against a position with unverified continuity: %+v", resumed)
	}
	b.ev <- BrokerSnapshot{V: "v"}
	waitOrder(t, c, stop.ID, func(o Order) bool { return o.Status == StatusCanceled })
}

func TestRejectedVenueFlattenKeepsFixedProtection(t *testing.T) {
	c, _, b, _, _, stop := filledRiskPosition(t, nil)
	close := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideSell, Type: TypeLimit, TIF: TIFDay, LimitPrice: 10, Qty: 40})
	if !close.Accepted {
		t.Fatal(close)
	}
	if ack := c.Do(Flatten{Venue: "v"}); ack.Accepted {
		t.Fatalf("flatten overlapped a working close: %+v", ack)
	}
	b.ev <- OrderFilled{F: Fill{Venue: "v", OrderID: close.OrderID, Symbol: "AAPL", Side: SideSell, Qty: 40, Price: 10},
		CumQty: 40, AvgPrice: 10}
	waitOrder(t, c, stop.ID, func(o Order) bool { return o.Working() && o.LeavesQty == 60 })
}
