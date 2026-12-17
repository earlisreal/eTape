package scan

import (
	"context"
	"encoding/json"
	"log/slog"
	"math"
	"time"

	"github.com/earlisreal/eTape/engine/internal/session"
	"github.com/earlisreal/eTape/engine/internal/store"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
)

type savedScannerRow struct {
	Last           float64   `json:"last"`
	ChangePct      float64   `json:"changePct"`
	RegularQuoteAt time.Time `json:"regularQuoteAt"`
}

type savedScannerBoard struct {
	Filters wsmsg.ScannerFilters       `json:"filters"`
	Rows    map[string]savedScannerRow `json:"rows"`
}

func (p *Poller) loadScannerBoards(ctx context.Context, db *store.Store) {
	cycle := session.TradingCycleStart(p.clk.Now()).UnixMilli()
	payloads, err := db.ScannerBoards(ctx, cycle)
	if err != nil {
		slog.Warn("scanner: loading saved boards failed", "error", err)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.boardStore, p.savedBoardCycle = db, cycle
	p.savedBoards = make(map[string]savedScannerBoard, len(payloads))
	for id, payload := range payloads {
		var board savedScannerBoard
		if err := json.Unmarshal([]byte(payload), &board); err != nil {
			slog.Warn("scanner: reading saved board failed", "scanner", id, "error", err)
			continue
		}
		p.savedBoards[id] = board
	}
}

func (p *Poller) startScannerCycleLocked(cycle int64) {
	if p.scannerCycle == cycle {
		return
	}
	p.scannerCycle = cycle
	if p.earlierRankCancel != nil {
		p.earlierRankCancel()
	}
	p.earlierRanks = make(map[earlierRankSource]earlierRankPage)
	p.earlierRankRetryAt = time.Time{}
	p.panelRankCache = make(map[string]scannerRankCache)
	if p.savedBoardCycle != cycle {
		p.savedBoards = nil
	}
	if p.boardStore != nil {
		p.boardStore.PruneScannerBoards(cycle)
	}
}

func (p *Poller) preparePanelCycleLocked(id string, state *scannerPanelState, cycle int64) {
	if state.cycle == cycle {
		return
	}
	state.cycle = cycle
	state.board = make(map[string]rankItem)
	state.seen = make(map[string]map[string]bool)
	state.baseline = true
	state.quietSymbols = nil
	state.recoveryChecked, state.rebuildSymbols = nil, nil
	state.refreshRejected = nil
	state.savedBoard = ""
	board, found := p.savedBoards[id]
	skipRestore := state.skipRestore
	state.skipRestore = false
	delete(p.savedBoards, id)
	if !found || p.savedBoardCycle != cycle || skipRestore || !sameFilters(board.Filters, state.filters) {
		return
	}
	for symbol, row := range board.Rows {
		if symbol == "" || !finitePositive(row.Last) || math.IsNaN(row.ChangePct) || math.IsInf(row.ChangePct, 0) {
			continue
		}
		state.board[symbol] = rankItem{
			Symbol: symbol, Last: row.Last, ChangePct: row.ChangePct, dailyRequired: true,
			snapshotAt: row.RegularQuoteAt, regularQuoteAt: row.RegularQuoteAt,
		}
	}
}

func (p *Poller) savePanelBoardLocked(id string, state *scannerPanelState) {
	if p.boardStore == nil || !isMoverMode(state.filters.Mode) || len(state.board) == 0 {
		return
	}
	board := savedScannerBoard{Filters: state.filters, Rows: make(map[string]savedScannerRow, len(state.board))}
	for symbol, item := range state.board {
		if finitePositive(item.Last) && !math.IsNaN(item.ChangePct) && !math.IsInf(item.ChangePct, 0) {
			board.Rows[symbol] = savedScannerRow{item.Last, item.ChangePct, item.regularQuoteAt}
		}
	}
	if len(board.Rows) == 0 {
		return
	}
	bytes, err := json.Marshal(board)
	if err != nil {
		slog.Warn("scanner: encoding board failed", "scanner", id, "error", err)
		return
	}
	payload := string(bytes)
	now := p.clk.Now()
	// Periodic refresh also retries a queued checkpoint lost to a transient
	// SQLite write failure in the shared buffered writer.
	if (payload != state.savedBoard || now.Sub(state.savedBoardAt) >= time.Minute) &&
		p.boardStore.QueueScannerBoard(id, state.cycle, payload) {
		state.savedBoard, state.savedBoardAt = payload, now
	}
}

func (p *Poller) discardSavedBoardLocked(id string) {
	delete(p.savedBoards, id)
	if p.boardStore != nil {
		p.boardStore.DeleteScannerBoard(id)
	}
}
