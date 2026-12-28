package md

import (
	"context"
	"testing"
	"time"

	"github.com/earlisreal/eTape/engine/internal/clock"
	"github.com/earlisreal/eTape/engine/internal/feed"
	"github.com/earlisreal/eTape/engine/internal/session"
)

func TestStockSecondCandlesFinalizeIndependently(t *testing.T) {
	at := time.UnixMilli(t0Ms)
	_, start, _ := session.StockChartDay(at)
	core := New(Config{Clock: clock.NewFake(at)})
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	go func() { _ = core.Run(ctx) }()
	activated := make(chan error, 1)
	go func() { activated <- core.MergeSecondHistory(ctx, "US.AAPL", start.UnixMilli(), nil, false) }()
activate:
	for {
		select {
		case update := <-core.Updates():
			if ready, ok := update.(SecondHistoryReadyUpdate); ok {
				close(ready.Done)
				break activate
			}
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
	if err := <-activated; err != nil {
		t.Fatal(err)
	}
	ticks := []feed.Tick{
		tick(1, 0, 10, 50, feed.Buy),
		tick(2, 100, 10, 100, feed.Buy),
		tick(3, 999, 11, 200, feed.Buy),
		tick(3, 999, 11, 200, feed.Buy),
		tick(4, 1000, 12, 300, feed.Buy),
		tick(5, 800, 13, 400, feed.Buy),
	}
	for i := range ticks {
		ticks[i].Delivery = feed.DeliveryRealtime
	}
	core.Feed(feed.TicksEvent{Execution: feed.Coverage{Verified: true, Revision: 1}, Ticks: ticks})
	var updates []Update
	for {
		select {
		case update := <-core.Updates():
			updates = append(updates, update)
			if len(collectBars(updates, session.TF1s)) >= 2 && len(collectBars(updates, session.TF10s)) > 0 {
				goto checked
			}
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
checked:
	seconds := collectBars(updates, session.Timeframe("1s"))
	if len(seconds) < 2 {
		t.Fatalf("missing second candles: %+v", seconds)
	}
	first, latest := seconds[len(seconds)-2], seconds[len(seconds)-1]
	if first.InProgress || first.O != 10 || first.C != 11 || first.V != 350 || !first.TurnoverKnown || first.Turnover != 3700 || latest.BucketMs != t0Ms+1000 {
		t.Fatalf("unexpected second candles: %+v %+v", first, latest)
	}
	ten := collectBars(updates, session.TF10s)
	if ten[len(ten)-1].V != 1050 || !ten[len(ten)-1].TurnoverKnown || ten[len(ten)-1].Turnover != 12500 {
		t.Fatalf("late second report did not reach open 10s bar: %+v", ten)
	}

	core.Feed(feed.SymbolGapEvent{Symbol: "US.AAPL"})
	next := tick(6, 10_000, 14, 100, feed.Buy)
	next.Delivery = feed.DeliveryRealtime
	core.Feed(feed.TicksEvent{Execution: feed.Coverage{Verified: true, Revision: 2}, Ticks: []feed.Tick{next}})
	var cleared bool
	for {
		select {
		case update := <-core.Updates():
			u, ok := update.(BarUpdate)
			if !ok || u.Bar.TF != session.TF10s {
				continue
			}
			if u.Bar.BucketMs == t0Ms && u.Bar.TurnoverKnown {
				t.Fatalf("interrupted bar still has turnover: %+v", u.Bar)
			}
			cleared = cleared || (u.Bar.BucketMs == t0Ms && u.Bar.InProgress)
			if u.Bar.BucketMs == t0Ms+10_000 {
				if !cleared || !u.Bar.TurnoverKnown || u.Bar.Turnover != 1400 {
					t.Fatalf("next fully covered bar: %+v, previous amount cleared: %v", u.Bar, cleared)
				}
				return
			}
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
}

func TestRecoveredSecondRequiresMatchingRecordedTurnover(t *testing.T) {
	known := true
	boundaries := map[int64]SecondBoundary{
		t0Ms: {TurnoverKnown: &known, Volume: 300, Turnover: 800},
	}
	ticks := []feed.Tick{tick(1, 0, 2, 100, feed.Buy), tick(2, 10, 3, 200, feed.Buy)}
	full := RecoverSecondBars("US.AAPL", ticks, boundaries)
	if len(full) != 1 || !full[0].TurnoverKnown || full[0].Turnover != 800 {
		t.Fatalf("covered recovery: %+v", full)
	}
	partial := RecoverSecondBars("US.AAPL", ticks[:1], boundaries)
	if len(partial) != 1 || partial[0].TurnoverKnown {
		t.Fatalf("partial recovery: %+v", partial)
	}
}
