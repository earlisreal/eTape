package scan

import (
	"context"
	"math"
	"time"

	snappb "github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotgetsecuritysnapshot"
	"github.com/earlisreal/eTape/engine/internal/session"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
)

const scannerRecoveryAttempts = 2
const scannerRecoveryBackoff = 31 * time.Second
const scannerRankEndTolerance = 10 * time.Second

type earlierRankSource struct {
	phase session.Phase
	mode  string
}

type earlierRankPage struct {
	observed   []rankItem
	observedAt time.Time
	recovered  []rankItem
	attempts   int
	ready      bool
}

type earlierRankQuote struct {
	phase session.Phase
	price float64
	close float64
	dated bool
}

type earlierRankSnapshot struct {
	close  float64
	prices [3]float64
}

var earlierRankPhases = [...]session.Phase{session.PreMarket, session.Overnight, session.PostMarket}
var moverModes = [...]string{"gainers", "losers"}

func isMoverMode(mode string) bool {
	return mode == "gainers" || mode == "losers"
}

func (p *Poller) rememberEarlierRank(cycle int64, fetchedAt time.Time, phase session.Phase, mode string, items []rankItem) {
	if phase == session.RTH || phase == session.Closed || session.PhaseAt(fetchedAt) != phase ||
		session.TradingCycleStart(fetchedAt).UnixMilli() != cycle {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.earlierRanks[earlierRankSource{phase, mode}] = earlierRankPage{observed: items, observedAt: fetchedAt}
}

// All active panels share the cycle's rank pages. A missing page gets a single
// background request outside the live poll and can retry once after cooldown.
func (p *Poller) recoverEarlierRank(now time.Time, cycle int64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	ctx := p.workCtx
	if ctx == nil || ctx.Err() != nil || p.earlierRankBusy || now.Before(p.earlierRankRetryAt) ||
		p.scannerCycle != cycle || session.PhaseAt(now) != session.RTH {
		return
	}
	for _, phase := range earlierRankPhases {
		for _, mode := range moverModes {
			key := earlierRankSource{phase, mode}
			page := p.earlierRanks[key]
			if page.ready || page.nearPhaseEnd(phase, now, cycle) ||
				page.attempts >= scannerRecoveryAttempts || !p.earlierRankNeededLocked(mode) {
				continue
			}
			page.attempts++
			p.earlierRanks[key] = page
			requestCtx, cancel := context.WithCancel(ctx)
			p.earlierRankBusy = true
			p.earlierRankMode, p.earlierRankCancel = mode, cancel
			p.earlierRankWG.Add(1)
			go p.fetchEarlierRank(requestCtx, cancel, cycle, key)
			return
		}
	}
}

func (page earlierRankPage) nearPhaseEnd(phase session.Phase, now time.Time, cycle int64) bool {
	if len(page.observed) == 0 {
		return false
	}
	schedule := session.Schedule(now)
	end := schedule.Open
	switch phase {
	case session.Overnight:
		end = schedule.Date.Add(4 * time.Hour)
	case session.PostMarket:
		end = session.Schedule(time.UnixMilli(cycle)).DataClose
	}
	return !page.observedAt.Before(end.Add(-scannerRankEndTolerance))
}

func (p *Poller) earlierRankNeededLocked(mode string) bool {
	for id, panel := range p.scannerPanels {
		if panel.filters.Mode == mode && p.scannerPanelActiveLocked(id) {
			return true
		}
	}
	return false
}

func (p *Poller) cancelUnusedEarlierRankLocked() {
	if p.earlierRankCancel != nil && !p.earlierRankNeededLocked(p.earlierRankMode) {
		p.earlierRankCancel()
	}
}

func (p *Poller) fetchEarlierRank(ctx context.Context, cancel context.CancelFunc, cycle int64, key earlierRankSource) {
	defer p.earlierRankWG.Done()
	defer cancel()
	items, err := p.fetchRank(ctx, key.phase, key.mode)
	now := p.clk.Now()
	p.mu.Lock()
	p.earlierRankBusy = false
	p.earlierRankMode, p.earlierRankCancel = "", nil
	if ctx.Err() == nil && p.scannerCycle == cycle && session.TradingCycleStart(now).UnixMilli() == cycle && session.PhaseAt(now) == session.RTH {
		if err != nil {
			p.earlierRankRetryAt = now.Add(scannerRecoveryBackoff)
		} else {
			page := p.earlierRanks[key]
			page.recovered, page.ready = items, true
			p.earlierRanks[key] = page
		}
	}
	p.mu.Unlock()
	if ctx.Err() == nil {
		p.pokeScannerPoll()
	}
}

func (p *Poller) earlierRankHintsLocked(mode string) map[string][]earlierRankQuote {
	hints := make(map[string][]earlierRankQuote)
	for _, phase := range earlierRankPhases {
		page := p.earlierRanks[earlierRankSource{phase, mode}]
		add := func(items []rankItem, dated bool) {
			for _, item := range items {
				if item.Symbol == "" {
					continue
				}
				hints[item.Symbol] = append(hints[item.Symbol], earlierRankQuote{
					phase: phase, price: item.Last, close: item.rankComparisonClose, dated: dated,
				})
			}
		}
		add(page.observed, true)
		add(page.recovered, false)
	}
	return hints
}

func (p *Poller) panelRecoveryCandidates(panels []activeScannerPanel, all map[string]rankItem) map[string]map[string][]earlierRankQuote {
	p.mu.RLock()
	defer p.mu.RUnlock()
	byMode := make(map[string]map[string][]earlierRankQuote)
	for _, mode := range moverModes {
		byMode[mode] = p.earlierRankHintsLocked(mode)
	}
	recovered := make(map[string]map[string][]earlierRankQuote)
	for _, panel := range panels {
		state := p.scannerPanels[panel.id]
		if state == nil || !isMoverMode(panel.filters.Mode) || !sameFilters(panel.filters, state.filters) {
			continue
		}
		hints := byMode[panel.filters.Mode]
		candidates := make(map[string][]earlierRankQuote)
		add := func(symbol string, evidence []earlierRankQuote) {
			if _, admitted := state.board[symbol]; admitted || state.recoveryChecked[symbol] >= len(evidence) {
				return
			}
			candidates[symbol] = evidence
			if _, known := all[symbol]; !known {
				all[symbol] = rankItem{Symbol: symbol, dailyRequired: true}
			}
		}
		for symbol, evidence := range hints {
			if !state.rebuildSymbols[symbol] {
				add(symbol, evidence)
			}
		}
		for symbol := range state.rebuildSymbols {
			evidence := append([]earlierRankQuote{{dated: true}}, hints[symbol]...)
			add(symbol, evidence)
		}
		recovered[panel.id] = candidates
	}
	return recovered
}

func (p *Poller) admitRecoveredRows(state *scannerPanelState, candidates map[string][]earlierRankQuote,
	items map[string]rankItem, poolFilters wsmsg.ScannerFilters, warmingRows *[]wsmsg.ScannerRow) {
	for symbol, hints := range candidates {
		item := items[symbol]
		if _, admitted := state.board[symbol]; admitted || item.recoverySnapshot.close == 0 {
			continue
		}
		if item.recoverySnapshot.confirms(hints) {
			if len(rankRowsFiltered([]rankItem{item}, p.floats, state.filters)) > 0 {
				item.recoverySnapshot = earlierRankSnapshot{}
				state.board[symbol] = item
				state.seedQuietly(symbol)
			} else if state.filters.MinRelativeVolume > 0 && item.RelativeVolume == nil {
				if rows := rankRowsFiltered([]rankItem{item}, p.floats, poolFilters); len(rows) > 0 {
					*warmingRows = append(*warmingRows, rows...)
					continue
				}
			}
		}
		if state.recoveryChecked == nil {
			state.recoveryChecked = make(map[string]int)
		}
		state.recoveryChecked[symbol] = len(hints)
	}
}

func (state *scannerPanelState) seedQuietly(symbol string) {
	if state.quietSymbols == nil {
		state.quietSymbols = make(map[string]bool)
	}
	state.quietSymbols[symbol] = true
}

func rthQuoteTime(basic *snappb.SnapshotBasicData, now time.Time) time.Time {
	at := snapshotObservationTime(basic)
	schedule := session.Schedule(now)
	if !schedule.TradingDay || at.Before(schedule.Open) || !at.Before(schedule.Close) || at.After(now) ||
		basic.GetVolume() <= 0 || !finitePositive(basic.GetCurPrice()) || !finitePositive(basic.GetLastClosePrice()) {
		return time.Time{}
	}
	return at
}

// Inactive ranks have no date. Corroborate them using the matching extended
// price and the preceding close on the current RTH snapshot. An inactive rank
// price or percentage is never used as the live Scanner value.
func (snapshot earlierRankSnapshot) confirms(hints []earlierRankQuote) bool {
	for _, hint := range hints {
		if hint.dated {
			return true
		}
		if !finitePositive(hint.close) || !finitePositive(snapshot.close) || math.Abs(hint.close-snapshot.close) > snapshot.close*0.0001 {
			continue
		}
		for i, phase := range earlierRankPhases {
			price := snapshot.prices[i]
			if hint.phase == phase && finitePositive(price) && math.Abs(price-hint.price) <= price*0.0001 {
				return true
			}
		}
	}
	return false
}

func rankComparisonClose(price float64, pct *float64) float64 {
	if pct == nil || !finitePositive(price) || !finitePositive(1+*pct/100) {
		return 0
	}
	return price / (1 + *pct/100)
}
