package md

import (
	"maps"
	"time"

	"github.com/earlisreal/eTape/engine/internal/feed"
)

const (
	tradeRateSeconds       = 60
	tradeRateFutureSeconds = 10
)

type tradeRateBucket struct {
	second int64
	count  int
}

type tradeRateWindow struct {
	revision uint64
	since    time.Time
	// Keep completed, current, and ahead-of-clock seconds in separate slots.
	buckets [tradeRateSeconds + 1 + tradeRateFutureSeconds]tradeRateBucket
}

type tradeRateReading struct {
	count    int
	revision uint64
}

type tradeRateSample struct {
	at       time.Time
	feedLoss uint64
	inbox    uint64
	readings map[string]tradeRateReading
}

func (c *Core) resetTradeRates(symbol string) {
	if symbol == "" {
		clear(c.tradeRates)
		c.tradeRateLatest.Store(nil)
	} else {
		delete(c.tradeRates, symbol)
		if previous := c.tradeRateLatest.Load(); previous != nil {
			if _, exists := previous.readings[symbol]; !exists {
				return
			}
			sample := *previous
			sample.readings = maps.Clone(previous.readings)
			delete(sample.readings, symbol)
			c.tradeRateLatest.Store(&sample)
		}
	}
}

func countsAsTrade(t feed.Tick) bool {
	if t.Delivery != feed.DeliveryRealtime || t.Price <= 0 || t.Volume <= 0 || t.Seq <= 0 {
		return false
	}
	switch t.Condition {
	case feed.TradeConditionAutomaticMatch, feed.TradeConditionIntermarketSweep,
		feed.TradeConditionOddLot, feed.TradeConditionOddLotIntermarketSweep,
		feed.TradeConditionAuction, feed.TradeConditionBunchedTrade,
		feed.TradeConditionNonAutomaticMatch, feed.TradeConditionSameBrokerAutomaticMatch,
		feed.TradeConditionSameBrokerNonAutomaticMatch, feed.TradeConditionRule127Or155,
		feed.TradeConditionMarketCenterOpening, feed.TradeConditionReopeningPrice,
		feed.TradeConditionClosingPrice:
		return true
	case feed.TradeConditionLate, feed.TradeConditionFormT, feed.TradeConditionExtendedHours:
		return isExtendedSession(t.TsMs)
	default:
		return false
	}
}

func (c *Core) countTrades(e feed.TicksEvent, symbol string, accepted []feed.Tick) {
	if e.Seed || !e.Execution.Verified {
		return
	}
	window := c.tradeRates[symbol]
	if window == nil || window.revision != e.Execution.Revision {
		return
	}
	now := c.currentTime()
	latest, from := now.Unix(), window.since.UnixMilli()
	for _, t := range accepted {
		second := t.TsMs / 1000
		if t.TsMs < from || second < latest-tradeRateSeconds || second > latest+tradeRateFutureSeconds || !countsAsTrade(t) {
			continue
		}
		bucket := &window.buckets[second%int64(len(window.buckets))]
		if bucket.second > second {
			continue
		}
		if bucket.second != second {
			*bucket = tradeRateBucket{second: second}
		}
		bucket.count++
	}
}

func (c *Core) publishTradeRates(now time.Time) {
	feedLoss := uint64(0)
	if c.cfg.TradeRateLoss != nil {
		feedLoss = c.cfg.TradeRateLoss()
	}
	inbox := c.droppedInbox.Load()
	if feedLoss != c.tradeRateFeedLoss || inbox != c.tradeRateInboxLoss ||
		(!c.tradeRateClock.IsZero() && now.Before(c.tradeRateClock)) {
		c.resetTradeRates("")
	}
	c.tradeRateClock, c.tradeRateFeedLoss, c.tradeRateInboxLoss = now, feedLoss, inbox
	coverage := c.cfg.TradeRateCoverage()
	if coverage == nil {
		// A contended coverage source cannot delay ingestion. Older rates
		// expire, while a later snapshot can reconcile symbol revisions.
		sample := c.tradeRateLatest.Load()
		if sample == nil || now.Sub(sample.at) >= 2*time.Second {
			c.tradeRateLatest.Store(nil)
			c.publishTradeRateChange(map[string]int{})
		}
		return
	}
	for symbol := range c.tradeRates {
		if _, active := coverage[symbol]; !active {
			delete(c.tradeRates, symbol)
		}
	}
	end := now.Truncate(time.Second)
	sample := &tradeRateSample{at: now, feedLoss: feedLoss, inbox: inbox, readings: make(map[string]tradeRateReading)}
	rates := make(map[string]int)
	for symbol, revision := range coverage {
		window := c.tradeRates[symbol]
		if window == nil || window.revision != revision {
			c.tradeRates[symbol] = &tradeRateWindow{revision: revision, since: now}
			continue
		}
		if window.since.After(end.Add(-time.Minute)) {
			continue
		}
		count := 0
		for _, bucket := range window.buckets {
			if bucket.second >= end.Unix()-tradeRateSeconds && bucket.second < end.Unix() {
				count += bucket.count
			}
		}
		sample.readings[symbol] = tradeRateReading{count: count, revision: revision}
		rates[symbol] = count
	}
	c.tradeRateLatest.Store(sample)
	c.publishTradeRateChange(rates)
}

func (c *Core) publishTradeRateChange(rates map[string]int) {
	if c.cfg.PublishTradeRates != nil && !maps.Equal(c.tradeRatePublished, rates) {
		c.tradeRatePublished = rates
		c.cfg.PublishTradeRates(rates)
	}
}

// TradeRatesAt captures the sample for a Scanner admission batch.
// A newer sample arriving during the batch cannot change what the batch saves.
func (c *Core) TradeRatesAt(at time.Time) func(string) (int, bool) {
	sample := c.tradeRateLatest.Load()
	return func(symbol string) (int, bool) {
		if sample == nil || sample.at.After(at) || at.Sub(sample.at) > 2*time.Second ||
			sample.inbox != c.droppedInbox.Load() ||
			(c.cfg.TradeRateLoss != nil && sample.feedLoss != c.cfg.TradeRateLoss()) {
			return 0, false
		}
		reading, ok := sample.readings[symbol]
		if ok && c.cfg.TradeRateValid != nil {
			ok = c.cfg.TradeRateValid(symbol, reading.revision)
		}
		return reading.count, ok
	}
}
