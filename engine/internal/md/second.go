package md

import (
	"context"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/earlisreal/eTape/engine/internal/feed"
	"github.com/earlisreal/eTape/engine/internal/session"
)

type secondSeries struct {
	agg         *tickAgg
	start, end  int64
	gap         bool
	activeUntil time.Time
	revision    uint64
}

const secondTail = 600

func (e *barEngine) markSecondGaps(c *Core) {
	for _, sb := range e.symbols {
		sb.suspendSecondCoverage(c)
	}
}

func (sb *symbolBars) applySecond(c *Core, t feed.Tick) *Bar {
	if !strings.HasPrefix(t.Symbol, "US.") {
		return nil
	}
	state := &sb.second
	if t.TsMs < state.start {
		return nil
	}
	if state.agg == nil || t.TsMs >= state.end {
		at := time.UnixMilli(t.TsMs)
		day, start, _ := session.StockChartDay(at)
		if at.Before(start) || !at.Before(day.DataClose) {
			return nil
		}
		until := state.activeUntil
		*state = secondSeries{agg: newTickAgg(t.Symbol, session.TF1s), start: start.UnixMilli(), end: day.DataClose.UnixMilli(), gap: true, activeUntil: until}
		sb.series[session.TF1s] = &series{}
		if sb.agg10.hasTrusted && sb.agg10.trustedCloseTs <= t.TsMs {
			state.agg.seedAnchorAt(sb.agg10.trustedClose, 0, sb.agg10.trustedCloseTs)
		}
		if until.After(c.currentTime()) {
			c.emit(BarSnapshot{Symbol: sb.symbol, TF: session.TF1s})
			c.inds.reseedSymTF(c, sb.symbol, session.TF1s)
		}
	}
	series := sb.series[session.TF1s]
	covered := c.secondCoverage.Verified && c.secondCoverage.Revision != 0 && t.Delivery == feed.DeliveryRealtime
	if !covered || state.revision != c.secondCoverage.Revision {
		state.gap = true
	}
	if state.gap && state.agg.open[session.BucketStartMs(t.TsMs, session.TF1s)] != nil {
		state.agg.open[session.BucketStartMs(t.TsMs, session.TF1s)].gap = true
	}
	state.revision = c.secondCoverage.Revision
	state.agg.observeTurnoverCoverage(t, turnoverRevision(c, t))
	discardUnanchoredSeconds(state.agg, t)
	var forming *Bar
	for _, b := range state.agg.addTick(t, state.gap) {
		previous := series.get(b.BucketMs)
		b.secondFromLive = (b.InProgress && covered) || (previous != nil && previous.secondFromLive)
		if b.InProgress {
			state.gap = !covered
			b.SecondLive = covered
		} else {
			if c.cfg.Recorder != nil {
				c.record(feed.Recording{Kind: "second_boundary", Symbol: b.Symbol, Timeframe: "1s", TimeMs: b.BucketMs, Data: SecondBoundary{
					Gap: b.Gap, Open: b.O, TurnoverKnown: &b.TurnoverKnown, Turnover: b.Turnover, Volume: b.V,
				}})
			}
			if minute := sb.series[session.TF1m].get(b.BucketMs / 60000 * 60000); minute != nil && !minute.InProgress {
				b, _ = trim10sBarToAuthRange(b, *minute)
			}
		}
		series.upsert(b)
		if b.InProgress {
			forming = &b
		} else if state.activeUntil.After(c.currentTime()) {
			c.publishBar(b)
		}
	}
	if !state.activeUntil.After(c.currentTime()) && len(series.bars) > secondTail {
		copy(series.bars, series.bars[len(series.bars)-secondTail:])
		series.bars = series.bars[:secondTail]
	}
	if state.activeUntil.After(c.currentTime()) {
		return forming
	}
	return nil
}

func (e *barEngine) expireSeconds(c *Core, now time.Time) {
	var coverage map[string]uint64
	if c.cfg.TradeRateCoverage != nil {
		coverage = c.cfg.TradeRateCoverage()
	}
	for _, sb := range e.symbols {
		s := &sb.second
		if !s.activeUntil.IsZero() && !s.activeUntil.After(now) {
			s.activeUntil = time.Time{}
			bars := sb.series[session.TF1s].bars
			if len(bars) > secondTail {
				sb.series[session.TF1s].bars = append([]Bar(nil), bars[len(bars)-secondTail:]...)
			}
			c.emit(BarSnapshot{Symbol: sb.symbol, TF: session.TF1s})
		}
		if coverage != nil && sb.agg10.turnoverRevision != 0 && coverage[sb.symbol] != sb.agg10.turnoverRevision {
			sb.suspendTenSecondTurnover(c)
		}
		if coverage != nil && coverage[sb.symbol] != s.revision {
			sb.suspendSecondCoverage(c)
		}
	}
}

func (sb *symbolBars) suspendSecondCoverage(c *Core) {
	sb.second.gap = true
	if sb.second.agg != nil {
		sb.second.agg.interruptTurnover()
	}
	if tail := sb.series[session.TF1s].last(); tail != nil && (tail.SecondLive || (tail.InProgress && tail.TurnoverKnown)) {
		tail.SecondLive = false
		if tail.InProgress {
			tail.Turnover, tail.TurnoverKnown = 0, false
		}
		if sb.second.activeUntil.After(c.currentTime()) {
			c.emit(BarUpdate{Bar: *tail})
		}
	}
}

// RecoverSecondBars constructs a chart-only projection from accepted,
// eligibility-stamped reports. The caller supplies them in processing order.
type SecondBoundary struct {
	Gap           bool
	Open          float64
	TurnoverKnown *bool   `json:",omitempty"`
	Turnover      float64 `json:",omitempty"`
	Volume        int64   `json:",omitempty"`
}

func RecoverSecondBars(symbol string, ticks []feed.Tick, boundaries map[int64]SecondBoundary) []Bar {
	a := newTickAgg(symbol, session.TF1s)
	a.turnoverRevision = 1 // availability is checked against each recorded boundary below
	bars := &series{}
	for _, tick := range ticks {
		at := session.BucketStartMs(tick.TsMs, session.TF1s)
		boundary, known := boundaries[at]
		if known && a.open[at] == nil && !tick.LastEligible {
			a.seedAnchorAt(boundary.Open, 0, at)
		}
		discardUnanchoredSeconds(a, tick)
		for _, b := range a.addTick(tick, !known || boundary.Gap) {
			bars.upsert(b)
		}
	}
	for i := range bars.bars {
		b := &bars.bars[i]
		b.InProgress = false
		boundary, known := boundaries[b.BucketMs]
		covered := known && !boundary.Gap
		if boundary.TurnoverKnown != nil {
			// Check the replay against the finalized live total. This also
			// detects a partial archive without hiding unrelated seconds.
			covered = *boundary.TurnoverKnown && b.V == boundary.Volume &&
				math.Abs(b.Turnover-boundary.Turnover) <= math.Abs(boundary.Turnover)*1e-12
			if covered {
				b.Turnover = boundary.Turnover
			}
		}
		if !covered || !b.TurnoverKnown {
			b.Turnover, b.TurnoverKnown = 0, false
		}
	}
	return bars.bars
}

func discardUnanchoredSeconds(a *tickAgg, tick feed.Tick) {
	at := session.BucketStartMs(tick.TsMs, session.TF1s)
	for ts, bucket := range a.open {
		if ts < at && !bucket.hasAnchor && !bucket.hasLast {
			delete(a.open, ts)
		}
	}
}

type mergeSecondsMsg struct {
	symbol string
	start  int64
	bars   []Bar
	done   chan struct{}
	final  bool
}

func (mergeSecondsMsg) isInMsg() {}

func (c *Core) MergeSecondHistory(ctx context.Context, symbol string, start int64, bars []Bar, final bool) error {
	done := make(chan struct{})
	select {
	case c.inbox <- mergeSecondsMsg{symbol: symbol, start: start, bars: bars, done: done, final: final}:
	case <-ctx.Done():
		return ctx.Err()
	}
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (c *Core) mergeSeconds(msg mergeSecondsMsg) {
	day, start, _ := session.StockChartDay(c.currentTime())
	if start.UnixMilli() != msg.start {
		close(msg.done)
		return
	}
	sb := c.bars.sym(msg.symbol)
	newDay := sb.second.start != msg.start
	wasActive := sb.second.activeUntil.After(c.currentTime())
	if newDay {
		sb.second = secondSeries{agg: newTickAgg(msg.symbol, session.TF1s), start: msg.start, end: day.DataClose.UnixMilli(), gap: true}
		sb.series[session.TF1s] = &series{}
	}
	s := sb.series[session.TF1s]
	sb.second.activeUntil = c.currentTime().Add(2 * time.Minute)
	recovered := make([]Bar, 0, len(msg.bars))
	for _, b := range msg.bars {
		if b.BucketMs < msg.start || b.BucketMs >= sb.second.end {
			continue
		}
		if minute := sb.series[session.TF1m].get(b.BucketMs / 60000 * 60000); minute != nil && !minute.InProgress {
			b, _ = trim10sBarToAuthRange(b, *minute)
		}
		if existing := s.get(b.BucketMs); existing != nil {
			// A complete recovered second can repair a clipped recent cache
			// candle. Never overwrite a live or still-forming candle.
			if !existing.InProgress && !existing.secondFromLive && !b.Gap {
				*existing = b
			}
			continue
		}
		recovered = append(recovered, b)
	}
	if len(recovered) > 0 {
		s.bars = append(s.bars, recovered...)
		slices.SortFunc(s.bars, func(a, b Bar) int {
			switch {
			case a.BucketMs < b.BucketMs:
				return -1
			case a.BucketMs > b.BucketMs:
				return 1
			default:
				return 0
			}
		})
	}
	if len(msg.bars) > 0 || msg.final || newDay || !wasActive {
		c.emit(BarSnapshot{Symbol: msg.symbol, TF: session.TF1s, Bars: append([]Bar(nil), s.bars...)})
	}
	if msg.final {
		c.inds.reseedSymTF(c, msg.symbol, session.TF1s)
	}
	c.emit(SecondHistoryReadyUpdate{Symbol: msg.symbol, Done: msg.done, Progress: !msg.final && (len(msg.bars) > 0 || newDay || !wasActive)})
}

type SecondHistoryReadyUpdate struct {
	Symbol   string
	Done     chan struct{}
	Progress bool
}

func (SecondHistoryReadyUpdate) isUpdate() {}
