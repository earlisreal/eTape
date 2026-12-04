package store

import (
	"context"
	"database/sql"
	"time"

	"github.com/earlisreal/eTape/engine/internal/session"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
)

func migrateScannerTradeRate(db *sql.DB) error {
	var exists bool
	if err := db.QueryRow("SELECT EXISTS(SELECT 1 FROM pragma_table_info('scanner_history') WHERE name = 'trades_per_min')").Scan(&exists); err != nil || exists {
		return err
	}
	_, err := db.Exec("ALTER TABLE scanner_history ADD COLUMN trades_per_min INTEGER")
	return err
}

type ScannerHistoryHit struct {
	wsmsg.ScannerHistoryChanged
	wsmsg.ScannerHistoryRow
	CycleStartMs int64
}

func ScannerHistoryDates(now time.Time) (today, first string) {
	date := session.Schedule(now).Date
	oldest := date
	if !session.IsTradingDay(oldest) {
		oldest = session.PreviousTradingDay(oldest)
	}
	for i := 1; i < 30; i++ {
		oldest = session.PreviousTradingDay(oldest)
	}
	return date.Format(time.DateOnly), oldest.Format(time.DateOnly)
}

type scannerHistoryOp struct {
	ctx   context.Context
	hits  []ScannerHistoryHit
	first string
	done  chan scannerHistoryResult
}

type scannerHistoryResult struct {
	changed []wsmsg.ScannerHistoryChanged
	err     error
}

func (scannerHistoryOp) render() []pendingWrite { return nil }

// WriteScannerHistory atomically inserts a batch and applies an optional expiry floor.
func (s *Store) WriteScannerHistory(ctx context.Context, hits []ScannerHistoryHit, first string) ([]wsmsg.ScannerHistoryChanged, error) {
	done := make(chan scannerHistoryResult, 1)
	select {
	case s.writes <- scannerHistoryOp{ctx: ctx, hits: hits, first: first, done: done}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	select {
	case result := <-done:
		return result.changed, result.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (s *Store) commitScannerHistory(op scannerHistoryOp) ([]wsmsg.ScannerHistoryChanged, error) {
	tx, err := s.db.BeginTx(op.ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	changed := make(map[wsmsg.ScannerHistoryChanged]bool)
	for _, hit := range op.hits {
		result, err := tx.ExecContext(op.ctx, `INSERT INTO scanner_history
			(workspace_id,panel_id,cycle_start_ms,hit_ms,hit_date,session,symbol,price,float_shares,session_volume,trades_per_min)
			VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(workspace_id,panel_id,cycle_start_ms,symbol) DO NOTHING`,
			hit.WorkspaceID, hit.PanelID, hit.CycleStartMs, hit.HitMs, hit.Date, hit.Session, hit.Symbol, hit.Price, hit.FloatShares, hit.SessionVolume, hit.TradesPerMin)
		if err != nil {
			return nil, err
		}
		inserted, err := result.RowsAffected()
		if err != nil {
			return nil, err
		}
		if inserted != 0 {
			changed[hit.ScannerHistoryChanged] = true
		}
	}
	if op.first != "" {
		if _, err := tx.ExecContext(op.ctx, "DELETE FROM scanner_history WHERE hit_date < ?", op.first); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	out := make([]wsmsg.ScannerHistoryChanged, 0, len(changed))
	for key := range changed {
		out = append(out, key)
	}
	return out, nil
}

func (s *Store) ScannerHistorySources(ctx context.Context, workspaceID, first, today string) ([]wsmsg.ScannerHistorySource, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT panel_id, MAX(hit_date) FROM scanner_history
		WHERE workspace_id = ? AND hit_date BETWEEN ? AND ? GROUP BY panel_id ORDER BY panel_id`, workspaceID, first, today)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []wsmsg.ScannerHistorySource{}
	for rows.Next() {
		var source wsmsg.ScannerHistorySource
		if err := rows.Scan(&source.PanelID, &source.LastDate); err != nil {
			return nil, err
		}
		out = append(out, source)
	}
	return out, rows.Err()
}

func (s *Store) ScannerHistoryPage(ctx context.Context, args wsmsg.ScannerHistoryArgs) ([]wsmsg.ScannerHistoryRow, error) {
	query := `SELECT id,hit_ms,session,symbol,price,float_shares,session_volume,trades_per_min FROM scanner_history
		WHERE workspace_id = ? AND panel_id = ? AND hit_date = ?`
	params := []any{args.WorkspaceID, args.PanelID, args.Date}
	if args.Before != nil {
		query += " AND (hit_ms,id) < (?,?)"
		params = append(params, args.Before.HitMs, args.Before.ID)
	}
	rows, err := s.db.QueryContext(ctx, query+" ORDER BY hit_ms DESC,id DESC LIMIT ?", append(params, args.Limit+1)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []wsmsg.ScannerHistoryRow{}
	for rows.Next() {
		var row wsmsg.ScannerHistoryRow
		if err := rows.Scan(&row.ID, &row.HitMs, &row.Session, &row.Symbol, &row.Price, &row.FloatShares, &row.SessionVolume, &row.TradesPerMin); err != nil {
			return nil, err
		}
		out = append(out, row)
	}
	return out, rows.Err()
}
