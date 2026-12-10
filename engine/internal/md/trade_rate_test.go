package md

import (
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/earlisreal/eTape/engine/internal/feed"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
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
			if reading, _, ok := c.TradeRatesAt(fullAt)(symbol); reading.Rate != 1 || reading.Seconds != 60 || !ok {
				t.Fatalf("rate = %d, %t; want 1, true", reading.Rate, ok)
			}
			if _, _, ok := c.TradeRatesAt(fullAt.Add(3 * time.Second))(symbol); ok {
				t.Fatal("stale sample was available at admission")
			}
			revision++
			c.applyTime(fullAt.Add(time.Second))
			if _, _, ok := c.TradeRatesAt(fullAt.Add(time.Second))(symbol); ok {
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
	if _, _, ok := c.TradeRatesAt(start)(symbol); ok {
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
	for _, elapsed := range []time.Duration{9, 10, 11} {
		at = start.Add(elapsed * time.Second)
		c.applyTime(at)
		reading, sampledAt, ok := c.TradeRatesAt(at)(symbol)
		if elapsed == 9 {
			if ok {
				t.Fatal("rate became available before 10 seconds")
			}
			continue
		}
		want := wsmsg.TradeRateEstimate{Rate: map[time.Duration]int{10: 6, 11: 5}[elapsed], Seconds: int(elapsed)}
		if !ok || reading != want || !sampledAt.Equal(at) {
			t.Fatalf("estimate at %v = %+v, %v, %t; want %+v", elapsed, reading, sampledAt, ok, want)
		}
	}
	at = start.Add(time.Minute)
	c.applyTime(at)
	if reading, _, ok := c.TradeRatesAt(at)(symbol); !ok || reading.Rate != 1 || reading.Seconds != 60 {
		t.Fatalf("first full minute = %d, %t; want 1, true", reading.Rate, ok)
	}
	at = at.Add(4 * time.Second)
	c.applyTime(at)
	if reading, _, ok := c.TradeRatesAt(at)(symbol); !ok || reading.Rate != 0 {
		t.Fatalf("quiet minute = %d, %t; want 0, true", reading.Rate, ok)
	}
	c.applyEventAt(feed.SymbolGapEvent{Symbol: symbol}, at)
	if _, _, ok := c.TradeRatesAt(at)(symbol); ok {
		t.Fatal("rate remained available after a known gap")
	}
}

func TestTradeRateBuffersTradesAheadOfEngineClock(t *testing.T) {
	const symbol = "US.NIVF"
	start := time.Date(2026, 12, 9, 10, 20, 0, 0, time.UTC)
	var published map[string]int
	c := New(Config{
		TapeRing:          8,
		TradeRateCoverage: func() map[string]uint64 { return map[string]uint64{symbol: 1} },
		PublishTradeRates: func(rates wsmsg.ScannerTradeRates) { published = rates.Rates },
	})
	c.applyTime(start)

	received := start.Add(time.Minute + 200*time.Millisecond)
	c.applyEventAt(feed.TicksEvent{
		Execution: feed.Coverage{Verified: true, Revision: 1},
		Ticks: []feed.Tick{
			{Symbol: symbol, TsMs: start.UnixMilli(), Seq: 1, Price: 0.64, Volume: 53, Delivery: feed.DeliveryRealtime, Condition: feed.TradeConditionOddLot},
			{Symbol: symbol, TsMs: received.Add(4400 * time.Millisecond).UnixMilli(), Seq: 2, Price: 0.64, Volume: 53, Delivery: feed.DeliveryRealtime, Condition: feed.TradeConditionOddLot},
			{Symbol: symbol, TsMs: start.Add(70 * time.Second).UnixMilli(), Seq: 3, Price: 0.64, Volume: 53, Delivery: feed.DeliveryRealtime, Condition: feed.TradeConditionOddLot},
			{Symbol: symbol, TsMs: start.Add(71 * time.Second).UnixMilli(), Seq: 4, Price: 0.64, Volume: 53, Delivery: feed.DeliveryRealtime, Condition: feed.TradeConditionOddLot},
		},
	}, received)

	for _, sample := range []struct {
		after time.Duration
		want  int
	}{
		{60*time.Second + 200*time.Millisecond, 1}, // Pending trades leave the oldest completed second intact.
		{64 * time.Second, 0},
		{65 * time.Second, 1}, // The observed 4.4-second skew counts after its exchange second ends.
		{71 * time.Second, 2}, // The last accepted future second is now complete.
		{72 * time.Second, 2}, // The trade past the limit was discarded.
		{125 * time.Second, 1},
		{131 * time.Second, 0},
	} {
		at := start.Add(sample.after)
		c.applyTime(at)
		if count, ok := published[symbol]; !ok || count != sample.want {
			t.Errorf("published TPM at %v = %d, available %t; want %d", sample.after, count, ok, sample.want)
		}
		if reading, _, ok := c.TradeRatesAt(at)(symbol); !ok || reading.Rate != sample.want {
			t.Errorf("admission TPM at %v = %d, available %t; want %d", sample.after, reading.Rate, ok, sample.want)
		}
	}
}
