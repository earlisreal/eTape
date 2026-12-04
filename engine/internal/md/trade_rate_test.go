package md

import (
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/earlisreal/eTape/engine/internal/feed"
)

// Replay identical batches through normal market-data processing with and
// without the counter. Keep the fixture generation outside each timed batch.
func BenchmarkTradeRateMarketDataReplay(b *testing.B) {
	const symbolCount, batchSize, batchesPerSecond = 300, 20, 5000
	start := time.Unix(1700000000, 0)
	coverage := make(map[string]uint64, symbolCount)
	fixtures := make([]feed.TicksEvent, symbolCount)
	for i := range fixtures {
		symbol := "US.REPLAY" + strconv.Itoa(i)
		coverage[symbol] = 1
		fixtures[i] = feed.TicksEvent{
			Execution: feed.Coverage{Verified: true, Revision: 1},
			Ticks:     make([]feed.Tick, batchSize),
		}
		for j := range fixtures[i].Ticks {
			fixtures[i].Ticks[j] = feed.Tick{Symbol: symbol, Price: 10, Volume: 10,
				Delivery: feed.DeliveryRealtime, Condition: feed.TradeConditionAutomaticMatch}
		}
	}
	for _, name := range []string{"baseline", "trade_rate"} {
		b.Run(name, func(b *testing.B) {
			cfg := Config{TapeRing: 128}
			if name == "trade_rate" {
				cfg.TradeRateCoverage = func() map[string]uint64 { return coverage }
			}
			c := New(cfg)
			c.applyTime(start)
			n := 0
			latencies := make([]time.Duration, 0, batchesPerSecond)
			b.ReportAllocs()
			for b.Loop() {
				ev := fixtures[n%symbolCount]
				at := start.Add(time.Duration(n) * (time.Second / batchesPerSecond))
				for j := range ev.Ticks {
					ev.Ticks[j].Seq = int64(n*batchSize + j + 1)
					ev.Ticks[j].TsMs = at.UnixMilli()
				}
				started := time.Now()
				c.applyEventAt(ev, at)
				latencies = append(latencies, time.Since(started))
				for len(c.updates) != 0 {
					<-c.updates
				}
				for len(c.eligiblePrints) != 0 {
					<-c.eligiblePrints
				}
				n++
				if n%batchesPerSecond == 0 {
					c.applyTime(at.Add(time.Second / batchesPerSecond))
				}
			}
			b.ReportMetric(float64(c.DropStats().Total()), "drops")
			b.ReportMetric(float64(b.Elapsed().Nanoseconds())/float64(n*batchSize), "ns/print")
			slices.Sort(latencies)
			b.ReportMetric(float64(latencies[(len(latencies)-1)*95/100].Nanoseconds())/1000, "p95-us/batch")
			b.ReportMetric(float64(latencies[(len(latencies)-1)*99/100].Nanoseconds())/1000, "p99-us/batch")
		})
	}
}

func TestTradeRateIncludesAuctionAndExtendedExecutions(t *testing.T) {
	const symbol = "US.TEST"
	for _, tc := range []struct {
		name string
		at   time.Time
		kind feed.TradeReportCondition
	}{
		{"opening auction", time.Date(2026, 12, 4, 14, 30, 0, 0, time.UTC), feed.TradeConditionMarketCenterOpening},
		{"premarket execution", time.Date(2026, 12, 4, 14, 25, 0, 0, time.UTC), feed.TradeConditionFormT},
	} {
		t.Run(tc.name, func(t *testing.T) {
			revision := uint64(1)
			c := New(Config{TapeRing: 8, TradeRateCoverage: func() map[string]uint64 {
				return map[string]uint64{symbol: revision}
			}})
			c.applyTime(tc.at)
			c.applyEventAt(feed.TicksEvent{Execution: feed.Coverage{Verified: true, Revision: revision},
				Ticks: []feed.Tick{{Symbol: symbol, Price: 10, Volume: 10, Seq: 1, TsMs: tc.at.UnixMilli(),
					Delivery: feed.DeliveryRealtime, Condition: tc.kind}}}, tc.at)
			fullAt := tc.at.Add(time.Minute)
			c.applyTime(fullAt)
			if n, ok := c.TradeRatesAt(fullAt)(symbol); n != 1 || !ok {
				t.Fatalf("rate = %d, %t; want 1, true", n, ok)
			}
			if _, ok := c.TradeRatesAt(fullAt.Add(3 * time.Second))(symbol); ok {
				t.Fatal("stale sample was available at admission")
			}
			revision++
			c.applyTime(fullAt.Add(time.Second))
			if _, ok := c.TradeRatesAt(fullAt.Add(time.Second))(symbol); ok {
				t.Fatal("coverage revision reused an earlier window")
			}
		})
	}
}

func TestTradeRateWaitsForCoverageAndExpires(t *testing.T) {
	const symbol = "US.TEST"
	start := time.Unix(1700000000, 0)
	c := New(Config{TapeRing: 8, TradeRateCoverage: func() map[string]uint64 {
		return map[string]uint64{symbol: 1}
	}})
	c.applyTime(start)
	if _, ok := c.TradeRatesAt(start)(symbol); ok {
		t.Fatal("initial coverage has no complete minute")
	}
	at := start.Add(3 * time.Second)
	c.applyEventAt(feed.TicksEvent{
		Execution: feed.Coverage{Verified: true, Revision: 1},
		Ticks: []feed.Tick{
			{Symbol: symbol, TsMs: at.UnixMilli(), Seq: 1, Price: 10, Volume: 20, Delivery: feed.DeliveryRealtime, Condition: feed.TradeConditionOddLot},
			{Symbol: symbol, TsMs: at.UnixMilli(), Seq: 1, Price: 10, Volume: 20, Delivery: feed.DeliveryRealtime, Condition: feed.TradeConditionOddLot},
			{Symbol: symbol, TsMs: at.UnixMilli(), Seq: 2, Price: 10, Volume: 20, Delivery: feed.DeliveryRealtime, Condition: feed.TradeConditionDelayed},
		},
	}, at)
	at = start.Add(time.Minute)
	c.applyTime(at)
	if n, ok := c.TradeRatesAt(at)(symbol); !ok || n != 1 {
		t.Fatalf("first full minute = %d, %t; want 1, true", n, ok)
	}
	at = at.Add(4 * time.Second)
	c.applyTime(at)
	if n, ok := c.TradeRatesAt(at)(symbol); !ok || n != 0 {
		t.Fatalf("quiet minute = %d, %t; want 0, true", n, ok)
	}
	c.applyEventAt(feed.SymbolGapEvent{Symbol: symbol}, at)
	if _, ok := c.TradeRatesAt(at)(symbol); ok {
		t.Fatal("rate remained available after a known gap")
	}
}
