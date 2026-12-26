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
	core.Feed(feed.TicksEvent{Ticks: []feed.Tick{
		tick(1, 100, 10, 100, feed.Buy),
		tick(2, 999, 11, 200, feed.Buy),
		tick(3, 1000, 12, 300, feed.Buy),
		tick(4, 800, 13, 400, feed.Buy),
	}})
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
	if first.InProgress || first.O != 10 || first.C != 11 || first.V != 300 || latest.BucketMs != t0Ms+1000 {
		t.Fatalf("unexpected second candles: %+v %+v", first, latest)
	}
	ten := collectBars(updates, session.TF10s)
	if ten[len(ten)-1].V != 1000 {
		t.Fatalf("late second report did not reach open 10s bar: %+v", ten)
	}
}
