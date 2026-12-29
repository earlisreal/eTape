package scan

import (
	"errors"
	"time"

	"github.com/earlisreal/eTape/engine/internal/session"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
)

const scannerRefreshTimeout = 30 * time.Second

type scannerRefresh struct {
	requestID       string
	requestedAt     time.Time
	phase           session.Phase
	cycle           int64
	candidates      map[string]refreshCandidate // nil until a fresh rank page is available
	recoveryChecked map[string]int
	rejected        map[string]time.Time
	committed       bool
}

type refreshCandidate struct {
	rank                   rankItem
	hints                  []earlierRankQuote // only needed for earlier rank candidates
	snapshot               scannerSnapshot
	previousRegularQuoteAt time.Time
}

type refreshEligibility uint8

const (
	refreshPending refreshEligibility = iota
	refreshRejected
	refreshMatches
)

func (p *Poller) RefreshScanner(connID uint64, args wsmsg.RefreshScannerArgs) error {
	if !scannerIdentityPart.MatchString(args.WorkspaceID) || !scannerIdentityPart.MatchString(args.PanelID) ||
		!scannerIdentityPart.MatchString(args.RequestID) {
		return errors.New("invalid Scanner refresh identity")
	}
	p.scannerLifecycleMu.Lock()
	defer p.scannerLifecycleMu.Unlock()
	p.mu.Lock()
	defer p.mu.Unlock()
	id := scannerPanelID(args.WorkspaceID, args.PanelID)
	state := p.scannerPanels[id]
	connection, connected := p.scannerConnections[connID]
	if !connected || connection.workspaceID != args.WorkspaceID || state == nil || !p.scannerPanelActiveLocked(id) {
		return errors.New("scanner panel is unavailable")
	}
	now := p.clk.Now()
	phase := session.PhaseAt(now)
	if phase == session.Closed {
		return errors.New("market is closed")
	}
	if state.refresh != nil && !state.refresh.committed {
		return errors.New("scanner refresh already in progress")
	}
	state.generation++
	state.refresh = &scannerRefresh{
		requestID: args.RequestID, requestedAt: now, phase: phase, cycle: session.TradingCycleStart(now).UnixMilli(),
	}
	p.pokeScannerPoll()
	return nil
}

func (p *Poller) scannerRefreshPending() bool {
	p.mu.RLock()
	defer p.mu.RUnlock()
	for _, state := range p.scannerPanels {
		if state.refresh != nil {
			return true
		}
	}
	return false
}

func (state *scannerPanelState) cancelRefresh(reason string) {
	if state.refresh != nil && !state.refresh.committed {
		state.refreshResult = &wsmsg.ScannerRefreshResult{RequestID: state.refresh.requestID, Error: reason}
	}
	state.refresh = nil
}

func (r *scannerRefresh) expired(now time.Time, phase session.Phase, cycle int64) bool {
	return r.phase != phase || r.cycle != cycle || !now.Before(r.requestedAt.Add(scannerRefreshTimeout))
}

// Collect a finite set once discovery succeeds. The original board supplies
// symbols, while eligibility is based on fresh inputs to the same filters.
func (p *Poller) collectRefreshCandidates(state *scannerPanelState, ranked []rankItem, rankAt time.Time,
	rankErr error, now time.Time, phase session.Phase, cycle, poolDay int64, all map[string]rankItem) {
	r := state.refresh
	if r == nil || r.expired(now, phase, cycle) {
		return
	}
	if r.candidates == nil && rankErr == nil && rankAt.After(r.requestedAt) {
		r.candidates = make(map[string]refreshCandidate)
		if phase == session.RTH && isMoverMode(state.filters.Mode) {
			r.recoveryChecked = make(map[string]int)
			for symbol, hints := range p.earlierRankHintsLocked(state.filters.Mode) {
				r.candidates[symbol] = refreshCandidate{hints: hints}
				r.recoveryChecked[symbol] = len(hints)
			}
		}
		for symbol, item := range state.board {
			if !item.closedPreview {
				r.candidates[symbol] = refreshCandidate{previousRegularQuoteAt: item.regularQuoteAt}
			}
		}
		for _, item := range ranked {
			if item.sessionVolume != nil {
				item.sessionVolumePhase, item.sessionVolumePoolDay = phase, poolDay
			}
			previous := r.candidates[item.Symbol]
			r.candidates[item.Symbol] = refreshCandidate{rank: item, previousRegularQuoteAt: previous.previousRegularQuoteAt}
		}
	}
	for symbol := range r.candidates {
		if _, exists := all[symbol]; !exists {
			all[symbol] = rankItem{Symbol: symbol, dailyRequired: true}
		}
	}
}

// advanceRefresh is called under the publication locks. The replacement and
// its alert baseline become visible together. A pending or failed first pass
// leaves ordinary admissions for this panel alone until the next poll.
func (p *Poller) advanceRefresh(id, sess string, state *scannerPanelState, now time.Time, phase session.Phase,
	cycle, poolDay, metricDay int64, observed map[string]scannerSnapshot) (skipOrdinary bool, blocked map[string]bool, warming []wsmsg.ScannerRow) {
	r := state.refresh
	if r == nil {
		return false, nil, nil
	}
	if r.expired(now, phase, cycle) {
		reason := "Scanner refresh timed out"
		if r.phase != phase || r.cycle != cycle {
			reason = "Scanner session changed. Try refreshing again."
		}
		state.cancelRefresh(reason)
		return !r.committed && r.phase == phase && r.cycle == cycle, nil, nil
	}
	matches := make(map[string]rankItem)
	if r.committed {
		blocked = make(map[string]bool, len(r.candidates))
	}
	for symbol, candidate := range r.candidates {
		if blocked != nil {
			blocked[symbol] = true
		}
		if fresh, ok := observed[symbol]; ok {
			candidate.snapshot = fresh
			r.candidates[symbol] = candidate
		}
		item, eligibility, warm := p.checkRefreshCandidate(symbol, candidate, state.filters, phase, poolDay, metricDay)
		warming = append(warming, warm...)
		if eligibility == refreshPending {
			continue
		}
		delete(r.candidates, symbol)
		if eligibility == refreshMatches {
			matches[symbol] = item
		} else {
			if r.rejected == nil {
				r.rejected = make(map[string]time.Time)
			}
			r.rejected[symbol] = now
		}
	}
	if !r.committed {
		if len(matches) == 0 && (r.candidates == nil || len(r.candidates) != 0) {
			return true, nil, warming
		}
		state.board = matches
		state.seen = map[string]map[string]bool{sess: {}}
		state.quietSymbols = nil
		state.rebuildSymbols = nil
		// Recovery evidence already considered by Refresh should not
		// repeatedly try removed rows. Newly recovered evidence can still
		// seed the board through the ordinary recovery path.
		state.recoveryChecked = r.recoveryChecked
		state.refreshRejected, state.refreshRejectedPhase = r.rejected, phase
		state.historyReady = true
		state.baseline = true
		state.refreshRevision++
		state.refreshResult = &wsmsg.ScannerRefreshResult{RequestID: r.requestID}
		r.committed = true
		if p.boardStore != nil && isMoverMode(state.filters.Mode) {
			p.discardSavedBoardLocked(id)
			state.savedBoard = ""
		}
		skipOrdinary = true
	}
	for symbol, item := range matches {
		state.board[symbol] = item
		state.seedQuietly(symbol)
	}
	// A late evaluation can add the first rejection after a partial success.
	state.refreshRejected = r.rejected
	if len(r.candidates) == 0 {
		state.refresh = nil
	}
	return skipOrdinary, blocked, warming
}

func (p *Poller) checkRefreshCandidate(symbol string, candidate refreshCandidate, filters wsmsg.ScannerFilters,
	phase session.Phase, poolDay, metricDay int64) (rankItem, refreshEligibility, []wsmsg.ScannerRow) {
	if p.otc[symbol] {
		return rankItem{}, refreshRejected, nil
	}
	item := candidate.rank
	item.Symbol, item.dailyRequired = symbol, true
	snap := candidate.snapshot
	if snap.basic == nil {
		return item, refreshPending, nil
	}
	// Movers need a verified percentage. In RTH a rank price alone cannot
	// establish it. An extended-hours rank with a valid comparison can serve
	// as the current quote if the snapshot supplied only the daily metrics.
	if phase == session.RTH && (isMoverMode(filters.Mode) || filters.MinPrice > 0 || filters.MaxPrice > 0) {
		item.Last, item.ChangePct = 0, 0
	} else if isMoverMode(filters.Mode) && item.rankComparisonClose == 0 {
		item.Last, item.ChangePct = 0, 0
	}
	rankLast, rankChange := item.Last, item.ChangePct
	item = applyScannerSnapshot(item, snap, phase, poolDay)
	at := snapshotObservationTime(snap.basic)
	stale := !at.IsZero() && (at.After(snap.at) || session.PhaseAt(at) != phase || session.PoolDay(at) != poolDay)
	if phase == session.Overnight {
		stale = !overnightSnapshotCurrent(snap.basic, snap.at, poolDay)
	}
	if stale {
		if phase != session.RTH {
			item.Last, item.ChangePct = rankLast, rankChange
		}
		// A stale snapshot may still contain a session's historical fields.
		// Only the fresh rank can supply the active session's volume here.
		item.sessionVolume = candidate.rank.sessionVolume
		item.sessionVolumePhase = candidate.rank.sessionVolumePhase
		item.sessionVolumePoolDay = candidate.rank.sessionVolumePoolDay
		if filters.MinSessionVolume > 0 && item.sessionVolume == nil {
			return item, refreshPending, nil
		}
	}
	if phase == session.RTH && item.regularQuoteAt.Before(candidate.previousRegularQuoteAt) &&
		(isMoverMode(filters.Mode) || filters.MinPrice > 0 || filters.MaxPrice > 0) {
		return item, refreshPending, nil
	}
	if isMoverMode(filters.Mode) && !finitePositive(item.Last) {
		return item, refreshPending, nil
	}
	if len(candidate.hints) != 0 && !item.recoverySnapshot.confirms(candidate.hints) {
		return item, refreshRejected, nil
	}
	if (filters.MinPrice > 0 || filters.MaxPrice > 0) && !finitePositive(item.Last) {
		return item, refreshPending, nil
	}
	item = currentSessionItem(item, phase, poolDay)
	item = currentDailyItem(item, metricDay)
	if item.dailyDate == 0 && (filters.MinVolume > 0 || filters.MinTurnover > 0 || filters.MinRelativeVolume > 0) {
		return item, refreshPending, nil
	}
	item.recoverySnapshot = earlierRankSnapshot{}
	if item.dailyVolume != nil {
		entry := p.relativeVolumeCache[relativeVolumeCacheKey{symbol: symbol, day: item.dailyDate}]
		item.RelativeVolume = relativeVolumeAtDate(entry.profile, item.dailyDate, *item.dailyVolume)
	}
	if filters.MinRelativeVolume > 0 && item.RelativeVolume == nil {
		withoutREL := filters
		withoutREL.MinRelativeVolume = 0
		rows := rankRowsFiltered([]rankItem{item}, p.floats, withoutREL)
		if len(rows) > 0 && p.relativeVolumeFetcher != nil {
			return item, refreshPending, rows
		}
	}
	if len(rankRowsFiltered([]rankItem{item}, p.floats, filters)) > 0 {
		return item, refreshMatches, nil
	}
	return item, refreshRejected, nil
}
