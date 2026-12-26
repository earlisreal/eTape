package exec

import (
	"context"
	"testing"
	"time"

	"github.com/earlisreal/eTape/engine/internal/clock"
	"github.com/earlisreal/eTape/engine/internal/session"
)

type closedOrderTestStore struct{ heldTestStore }

func (s *closedOrderTestStore) ReadExecOrderHistoriesSince(cutoff int64) ([]EventEnvelope, error) {
	recent, err := s.ReadExecEventsSince(cutoff)
	if err != nil {
		return nil, err
	}
	var ids []string
	for _, event := range recent {
		ids = append(ids, event.OrderID)
	}
	return s.ReadExecOrderHistoriesFor(ids)
}

func TestClosedOrderTimesAfterLinkedExit(t *testing.T) {
	for _, tc := range []struct {
		name   string
		time   time.Time
		oldBuy bool
	}{
		{"same pool day", time.Date(2026, 11, 17, 9, 7, 55, 0, session.Loc()), false},
		{"prior pool day entry", time.Date(2026, 11, 17, 20, 0, 2, 0, session.Loc()), true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			exitAt := tc.time.UnixMilli()
			entryAt := tc.time.Add(-33 * time.Second).UnixMilli()
			clk := clock.NewFake(tc.time.Add(time.Millisecond))
			store := &closedOrderTestStore{}
			config := CoreConfig{Venues: []VenueID{"v"}, Store: store, Clock: clk,
				Brokers: map[VenueID]Broker{"v": newHeldTestBroker()}}
			c := NewCore(config)
			entry := Order{ID: "entry", Venue: "v", Symbol: "US.AAPL", Side: SideBuy,
				Qty: 100, UpdatedMs: entryAt - 2, RiskEntry: &RiskEntry{StopID: "stop"}}
			stop := Order{ID: "stop", Venue: "v", Symbol: entry.Symbol, Side: SideSell,
				Qty: 60, UpdatedMs: entryAt - 2, RiskEntryID: entry.ID}
			appendEvent := func(event Event, source Source) {
				t.Helper()
				if err := c.appendAndFold(event, source); err != nil {
					t.Fatal(err)
				}
			}
			fill := func(order Order, qty, cum, leaves float64, ts int64) {
				t.Helper()
				appendEvent(OrderFilled{F: Fill{OrderID: order.ID, Venue: order.Venue,
					Symbol: order.Symbol, Side: order.Side, Qty: qty, Price: 10, TsMs: ts},
					CumQty: cum, LeavesQty: leaves, AvgPrice: 10}, SrcWS)
			}
			appendEvent(RiskEntryChanged{Entry: entry, Stop: stop}, SrcLocal)
			fill(entry, 40, 40, 60, entryAt-1)
			fill(entry, 60, 100, 0, entryAt)
			reduction := Order{ID: "reduce", Venue: "v", Symbol: entry.Symbol, Side: SideSell,
				Qty: 40, UpdatedMs: exitAt - 1000}
			appendEvent(OrderSubmitted{Order: reduction}, SrcLocal)
			fill(reduction, 40, 40, 0, exitAt-1000)
			entry = c.order(entry.ID)
			risk := *entry.RiskEntry
			risk.Closing = true
			entry.RiskEntry, entry.UpdatedMs = &risk, exitAt-3000
			appendEvent(RiskEntryChanged{Entry: entry, Stop: stop}, SrcLocal)
			fill(stop, 60, 60, 0, exitAt)

			checkUpdates := func(c *Core, wantEntry bool) {
				t.Helper()
				var foundEntry, foundStop bool
				for len(c.Updates()) > 0 {
					update, ok := (<-c.Updates()).(ClosedOrderUpdate)
					if !ok {
						continue
					}
					row := update.ClosedOrder.Order
					switch row.ID {
					case entry.ID:
						foundEntry = true
						if row.UpdatedMs != entryAt {
							t.Errorf("entry close = %d, want %d", row.UpdatedMs, entryAt)
						}
					case stop.ID:
						foundStop = true
						if row.UpdatedMs != exitAt {
							t.Errorf("stop close = %d, want %d", row.UpdatedMs, exitAt)
						}
					}
				}
				if foundEntry != wantEntry || !foundStop {
					t.Errorf("emitted entry = %v (want %v), stop = %v (want true)", foundEntry, wantEntry, foundStop)
				}
			}

			// Recover with no recorded flat boundary, so startup reconciliation
			// records it and can emit updates before the final history snapshot.
			recoveryConfig := config
			recoveryConfig.Store = &closedOrderTestStore{heldTestStore{events: append([]EventEnvelope(nil), store.events...)}}
			recovered := NewCore(recoveryConfig)
			if err := recovered.Recover(context.Background()); err != nil {
				t.Fatal(err)
			}
			checkUpdates(recovered, !tc.oldBuy)
			if err := c.retireFlatRiskProtection(context.Background(), "v", entry.Symbol); err != nil {
				t.Fatal(err)
			}
			checkUpdates(c, true)

			recovered = NewCore(config)
			if err := recovered.Recover(context.Background()); err != nil {
				t.Fatal(err)
			}
			checkUpdates(recovered, !tc.oldBuy)
		})
	}
}

func TestClosedOrderTimeAfterReopen(t *testing.T) {
	c := NewCore(CoreConfig{Store: &heldTestStore{}})
	stop := Order{ID: "stop", Venue: "v", Symbol: "US.AAPL", Status: StatusCanceled, UpdatedMs: 1000}
	for _, step := range []struct {
		status    OrderStatus
		updatedMs int64
		closedMs  int64
	}{
		{StatusCanceled, 1000, 1000},
		{StatusCanceled, 2000, 1000},
		{StatusSubmitted, 3000, 0},
		{StatusCanceled, 4000, 4000},
	} {
		stop.Status, stop.UpdatedMs = step.status, step.updatedMs
		if err := c.appendAndFold(RiskEntryChanged{Entry: stop}, SrcLocal); err != nil {
			t.Fatal(err)
		}
		var closedMs int64
		for len(c.Updates()) > 0 {
			if update, ok := (<-c.Updates()).(ClosedOrderUpdate); ok {
				closedMs = update.ClosedOrder.Order.UpdatedMs
			}
		}
		if closedMs != step.closedMs {
			t.Fatalf("close time after %s at %d = %d, want %d", step.status, step.updatedMs, closedMs, step.closedMs)
		}
	}
}
