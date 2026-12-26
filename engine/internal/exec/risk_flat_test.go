package exec

import (
	"context"
	"testing"
	"time"

	"github.com/earlisreal/eTape/engine/internal/clock"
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
	canceledAt := waitOrder(t, c, entry.ID, func(o Order) bool { return o.Status == StatusCanceled }).UpdatedMs
	clk.Advance(time.Second)
	fill.F.Qty, fill.CumQty, fill.LeavesQty = 5, 45, 55
	fill.F.TsMs = clk.Now().UnixMilli()
	fill.PositionExecID = "late-fill"
	b.ev <- fill
	b.ev <- fill
	deadline := time.After(time.Second)
history:
	for {
		select {
		case update := <-c.Updates():
			if row, ok := update.(ClosedOrderUpdate); ok && row.ClosedOrder.Order.ID == entry.ID &&
				row.ClosedOrder.Order.ExecutedQty == 45 {
				canceled := row.ClosedOrder.Order
				if canceled.Status != StatusCanceled || canceled.Action == nil || canceled.Action.Phase != ActionConfirmed {
					t.Fatalf("wrong late fill history: %+v", canceled)
				}
				if canceled.UpdatedMs != canceledAt {
					t.Fatalf("close time after late fill = %d, want cancellation time %d", canceled.UpdatedMs, canceledAt)
				}
				break history
			}
		case <-deadline:
			t.Fatal("closed order history did not record late fill")
		}
	}
	waitOrder(t, c, entry.ID, func(o Order) bool { return o.Status == StatusCanceled && o.ExecutedQty == 45 })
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

func TestRecoveryFinishesRetirementAfterSameSideReentry(t *testing.T) {
	clk := clock.NewFake(time.Date(2026, 10, 6, 14, 0, 0, 0, time.UTC))
	store := &heldTestStore{}
	broker := newHeldTestBroker()
	broker.setPositions([]Position{{Venue: "v", Symbol: "AAPL", Qty: 20, AvgPrice: 11}})
	entry := Order{ID: "old-entry", Venue: "v", Symbol: "AAPL", Side: SideBuy, Status: StatusFilled, ExecutedQty: 100,
		UpdatedMs: clk.Now().UnixMilli(), RiskEntry: &RiskEntry{StopID: "old-stop", Closing: true, FlatConfirmedQty: 100,
			CycleClose: &riskCycleClose{Fills: map[string]float64{"old-entry": 100}, CancelIDs: []string{"old-stop"}}}}
	stop := Order{ID: "old-stop", Venue: "v", Symbol: "AAPL", Side: SideSell, Status: StatusSubmitted,
		Qty: 100, LeavesQty: 100, RiskEntryID: entry.ID,
		Held: &HeldOrder{Phase: HeldWaiting, DeadlineMs: clk.Now().Add(time.Hour).UnixMilli()}}
	if _, err := store.AppendExecEvent(EnvelopeOf(RiskEntryChanged{Entry: entry, Stop: stop}, SrcLocal, 0), nil); err != nil {
		t.Fatal(err)
	}
	c := NewCore(CoreConfig{Venues: []VenueID{"v"}, Brokers: map[VenueID]Broker{"v": broker}, Store: store, Clock: clk})
	if err := c.Recover(context.Background()); err != nil {
		t.Fatal(err)
	}
	waitOrder(t, c, stop.ID, func(o Order) bool { return o.Status == StatusCanceled })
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

func TestDefinitivelyFailedVenueFlattenReleasesResidualProtection(t *testing.T) {
	c, clk, b, ctx, entry, stop := filledRiskPosition(t, nil)
	b.setPositions([]Position{{Venue: "v", Symbol: "AAPL", Qty: 100, AvgPrice: 10}})
	b.mu.Lock()
	delete(b.orders, entry.ID)
	b.flattenErr = ErrFlattenRejected
	b.mu.Unlock()
	if ack := c.Do(Flatten{Venue: "v"}); !ack.Accepted {
		t.Fatal(ack)
	}
	waitFlattenPending(t, c, "v", true)
	waitFlattenPending(t, c, "v", false)
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(3, clk.Now(), 9.5))
	select {
	case exit := <-b.submits:
		if exit.ClientOrderID != stop.ID || exit.Qty != 100 {
			t.Fatalf("wrong protective exit: %+v", exit)
		}
	case <-time.After(time.Second):
		t.Fatal("residual position lost its stop after rejected flatten")
	}
}
