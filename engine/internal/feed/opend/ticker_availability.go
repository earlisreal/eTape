package opend

import "github.com/earlisreal/eTape/engine/internal/feed"

// TickerAvailability reports acknowledged live coverage separately from quota
// starvation. A disconnect or a rejected subscription is not usable coverage.
func (m *subManager) TickerAvailability(symbol string) (active, capacity bool) {
	return m.SubscriptionAvailability(symbol, feed.SubTicker)
}

func (m *subManager) SubscriptionAvailability(symbol string, sub feed.SubType) (active, capacity bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	key := subKey{Symbol: symbol, Sub: sub}
	if m.connectionDown || m.quarantine[key] {
		return false, false
	}
	_, active = m.active[key]
	return active, !active && m.starved[symbol]
}

func (f *OpenDFeed) TickerAvailability(symbol string) (active, capacity bool) {
	return f.sub.TickerAvailability(symbol)
}

// TradeRateCoverage lists acknowledged live ticker revisions past the cache gate.
// A busy feed returns nil since push delivery can be waiting for the core.
func (f *OpenDFeed) TradeRateCoverage() map[string]uint64 {
	if !f.mu.TryLock() {
		return nil
	}
	defer f.mu.Unlock()
	if !f.sub.mu.TryLock() {
		return nil
	}
	defer f.sub.mu.Unlock()
	out := make(map[string]uint64)
	if !f.sub.connectionDown {
		for key, slot := range f.sub.active {
			if key.Sub == feed.SubTicker && !f.sub.quarantine[key] && f.tradeRateReady(key.Symbol, slot.revision) {
				out[key.Symbol] = slot.revision
			}
		}
	}
	return out
}

func (f *OpenDFeed) TradeRateValid(symbol string, revision uint64) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	coverage := f.sub.ExecutionCoverage(symbol, feed.SubTicker)
	return coverage.Verified && coverage.Revision == revision && f.tradeRateReady(symbol, revision)
}

func (f *OpenDFeed) tradeRateReady(symbol string, revision uint64) bool {
	return revision != 0 && !f.tickerGated[symbol] &&
		f.seedStates[seedKey{symbol: symbol, sub: feed.SubTicker}].tickerRevision == revision
}

func (m *subManager) ExecutionCoverage(symbol string, sub feed.SubType) feed.Coverage {
	m.mu.Lock()
	defer m.mu.Unlock()
	k := subKey{Symbol: symbol, Sub: sub}
	s := m.active[k]
	if m.connectionDown || m.quarantine[k] || s == nil {
		return feed.Coverage{}
	}
	return feed.Coverage{Verified: true, Revision: s.revision, SinceMs: s.subscribedAt.UnixMilli()}
}
