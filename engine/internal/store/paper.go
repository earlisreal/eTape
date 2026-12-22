package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/earlisreal/eTape/engine/internal/exec"
)

const activeFillSQL = `(EXISTS (SELECT 1 FROM paper_executions x JOIN paper_periods p ON p.id=x.period
 WHERE x.seq=f.seq AND p.ended_ms IS NULL) OR NOT EXISTS(SELECT 1 FROM paper_periods p WHERE p.venue=f.venue))`

func readPaper(raw []byte, dest **exec.PaperExecution) error {
	if len(raw) == 0 {
		return nil
	}
	return json.Unmarshal(raw, dest)
}

func (s *Store) ExportPaperFills(ctx context.Context, venue, period string, from, to int64) ([]exec.ExportFillRow, error) {
	return s.exportFills(ctx, venue, period, from, to)
}

func (s *Store) exportFills(ctx context.Context, venue, period string, from, to int64) ([]exec.ExportFillRow, error) {
	scope := activeFillSQL
	args := []any{venue, from, to}
	if period != "" {
		scope = `EXISTS (SELECT 1 FROM paper_executions x JOIN paper_periods p ON p.id=x.period
   WHERE x.seq=f.seq AND p.id=? AND p.ended_ms IS NULL)`
		args = append(args, period)
	}
	rows, err := s.db.QueryContext(ctx, `SELECT f.fill_id,f.symbol,f.side,f.qty,f.price,f.ts,f.venue,json_extract(e.payload,'$.F.paper')
  FROM fills f JOIN exec_events e ON e.seq=f.seq
  WHERE f.venue=? AND f.ts>=? AND f.ts<? AND `+scope+` ORDER BY f.ts,f.fill_id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []exec.ExportFillRow
	for rows.Next() {
		var f exec.ExportFillRow
		var raw []byte
		if err := rows.Scan(&f.FillID, &f.Symbol, &f.Side, &f.Qty, &f.Price, &f.TsMs, &f.Venue, &raw); err != nil {
			return nil, err
		}
		if err := readPaper(raw, &f.Paper); err != nil {
			return nil, err
		}
		result = append(result, f)
	}
	return result, rows.Err()
}

const PaperPageSize = 100

func (s *Store) PaperHistory(ctx context.Context, venue, period string, before int64, fills bool) ([]exec.ClosedTrade, []exec.FillRow, int64, error) {
	if before <= 0 {
		before = 1 << 53
	}
	if fills {
		rows, err := s.db.QueryContext(ctx, `SELECT f.seq,f.order_id,f.symbol,f.side,f.qty,f.price,f.ts,f.venue,
    COALESCE(json_extract(e.payload,'$.F.entryPrice'),0),json_extract(e.payload,'$.F.paper')
   FROM paper_periods p JOIN paper_executions x ON x.period=p.id JOIN fills f ON f.seq=x.seq JOIN exec_events e ON e.seq=f.seq
   WHERE p.venue=? AND p.id=? AND p.ended_ms IS NULL AND f.seq<? ORDER BY f.seq DESC LIMIT 101`, venue, period, before)
		if err != nil {
			return nil, nil, 0, err
		}
		defer rows.Close()
		out := []exec.FillRow{}
		var cursor int64
		for rows.Next() {
			if len(out) == PaperPageSize {
				return nil, out, cursor, nil
			}
			var f exec.FillRow
			var raw []byte
			if err := rows.Scan(&cursor, &f.OrderID, &f.Symbol, &f.Side, &f.Qty, &f.Price, &f.TsMs, &f.Venue, &f.EntryPrice, &raw); err != nil {
				return nil, nil, 0, err
			}
			if err := readPaper(raw, &f.Paper); err != nil {
				return nil, nil, 0, err
			}
			out = append(out, f)
		}
		return nil, out, 0, rows.Err()
	}
	rows, err := s.db.QueryContext(ctx, `SELECT t.seq,t.payload FROM paper_trades t JOIN paper_periods p ON p.id=t.period
		WHERE p.venue=? AND t.period=? AND p.ended_ms IS NULL AND t.seq<? ORDER BY t.seq DESC LIMIT 101`, venue, period, before)
	if err != nil {
		return nil, nil, 0, err
	}
	defer rows.Close()
	out := []exec.ClosedTrade{}
	var cursor int64
	for rows.Next() {
		if len(out) == PaperPageSize {
			return out, nil, cursor, nil
		}
		var raw []byte
		var trade exec.ClosedTrade
		if err := rows.Scan(&cursor, &raw); err != nil {
			return nil, nil, 0, err
		}
		if err := json.Unmarshal(raw, &trade); err != nil {
			return nil, nil, 0, err
		}
		out = append(out, trade)
	}
	return out, nil, 0, rows.Err()
}

type paperWrite struct {
	next   exec.PaperCheckpoint
	events []exec.Event
	done   chan paperResult
}

type paperResult struct {
	seqs []int64
	err  error
}

func (paperWrite) render() []pendingWrite { return nil }

func (s *Store) LoadPaper(venue exec.VenueID) (exec.PaperCheckpoint, error) {
	var cp exec.PaperCheckpoint
	var payload []byte
	err := s.db.QueryRow("SELECT payload FROM paper_periods WHERE venue=? AND ended_ms IS NULL", venue).Scan(&payload)
	if errors.Is(err, sql.ErrNoRows) {
		return cp, nil
	}
	if err == nil {
		err = json.Unmarshal(payload, &cp)
	}
	return cp, err
}

// CommitPaper atomically changes the simulator's balance and its execution
// history.
func (s *Store) CommitPaper(next exec.PaperCheckpoint, events []exec.Event) ([]int64, error) {
	done := make(chan paperResult, 1)
	s.writes <- paperWrite{next: next, events: events, done: done}
	result := <-done
	return result.seqs, result.err
}

func (s *Store) commitPaper(w paperWrite) (result paperResult) {
	result.seqs, result.err = s.writePaper(w)
	return result
}

func (s *Store) writePaper(w paperWrite) ([]int64, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	period := w.next.Period
	raw, err := json.Marshal(w.next)
	if err != nil {
		return nil, err
	}
	result, err := tx.Exec(`INSERT INTO paper_periods(id,venue,started_ms,payload) VALUES(?,?,?,?)
		ON CONFLICT(id) DO UPDATE SET payload=excluded.payload WHERE ended_ms IS NULL AND venue=excluded.venue`,
		w.next.Period, w.next.Account.Venue, w.next.StartedMs, raw)
	if err != nil {
		return nil, err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return nil, fmt.Errorf("paper: write to inactive period %s", w.next.Period)
	}
	closed := make(map[string]exec.ClosedTrade, len(w.next.Closed))
	for _, trip := range w.next.Closed {
		closed[trip.PaperCloseFill] = trip
	}
	seqs := make([]int64, 0, len(w.events))
	for _, event := range w.events {
		kind, payload, err := exec.EncodeEvent(event)
		if err != nil {
			return nil, err
		}
		if event.Venue() != w.next.Account.Venue {
			return nil, errors.New("paper: event belongs to another venue")
		}
		result, err := tx.Exec(execEventInsertSQL, event.TsMs(), exec.SrcWS.String(), event.Venue(),
			kind, event.OrderID(), string(payload))
		if err != nil {
			return nil, err
		}
		seq, err := result.LastInsertId()
		if err != nil {
			return nil, err
		}
		if f, ok := event.(exec.OrderFilled); ok {
			if f.F.Paper == nil || f.F.Paper.Period != period || f.F.Paper.ID == "" {
				return nil, errors.New("paper: fill has invalid execution identity")
			}
			if _, err := tx.Exec("INSERT INTO paper_executions(id,period,seq) VALUES (?,?,?)", f.F.Paper.ID, period, seq); err != nil {
				return nil, err
			}
			if trip, ok := closed[f.F.Paper.ID]; ok {
				trip.Seq = seq
				data, err := json.Marshal(trip)
				if err != nil {
					return nil, err
				}
				if _, err := tx.Exec("INSERT INTO paper_trades(seq,period,cycle,payload) VALUES (?,?,?,?)", seq, period, trip.PaperCycle, data); err != nil {
					return nil, err
				}
			}
			if _, err := tx.Exec(fillInsertSQL, seq, f.F.OrderID, f.F.Symbol, f.F.Side.String(),
				f.F.Qty, f.F.Price, f.F.TsMs, f.F.Venue); err != nil {
				return nil, err
			}
		}
		seqs = append(seqs, seq)
	}
	return seqs, tx.Commit()
}

type paperReset struct {
	expected string
	next     exec.PaperCheckpoint
	done     chan error
}

func (paperReset) render() []pendingWrite { return nil }

// ResetPaper clears one venue and funds its replacement account in the same write.
func (s *Store) ResetPaper(expected string, next exec.PaperCheckpoint) error {
	done := make(chan error, 1)
	s.writes <- paperReset{expected: expected, next: next, done: done}
	return <-done
}

func (s *Store) resetPaper(reset paperReset) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	venue := reset.next.Account.Venue
	var current string
	if err := tx.QueryRow("SELECT id FROM paper_periods WHERE venue=? AND ended_ms IS NULL", venue).Scan(&current); err != nil {
		return err
	}
	if current != reset.expected {
		return fmt.Errorf("paper: reset of inactive period %s", reset.expected)
	}
	// Legacy rows only have a venue ID. The stock Simulator acknowledges
	// orders with their client ID, or SIM-<number> in older releases.
	var mixedVenue bool
	err = tx.QueryRow(`SELECT EXISTS (
		SELECT 1 FROM exec_events WHERE venue=?1 AND type='order_accepted'
			AND json_extract(payload,'$.BrokerOrderID') <> ''
			AND json_extract(payload,'$.BrokerOrderID') NOT GLOB 'SIM-[0-9]*'
			AND (json_extract(payload,'$.BrokerOrderID') <> order_id OR
				ts < (SELECT min(started_ms) FROM paper_periods WHERE venue=?1))
	) OR EXISTS (
		SELECT 1 FROM fills WHERE venue=?1 AND symbol LIKE 'PERP.%'
	)`, venue).Scan(&mixedVenue)
	if err != nil {
		return err
	}
	if mixedVenue {
		return errors.New("this venue ID has history from another broker; use a dedicated Simulator venue ID")
	}
	for _, query := range []string{
		"DELETE FROM paper_trades WHERE period IN (SELECT id FROM paper_periods WHERE venue=?)",
		"DELETE FROM paper_executions WHERE period IN (SELECT id FROM paper_periods WHERE venue=?)",
		"DELETE FROM paper_periods WHERE venue=?",
		"DELETE FROM fills WHERE venue=?",
		"DELETE FROM exec_events WHERE venue=?",
		"DELETE FROM exec_cycle_checkpoints WHERE venue=?",
	} {
		if _, err := tx.Exec(query, venue); err != nil {
			return err
		}
	}
	raw, err := json.Marshal(reset.next)
	if err != nil {
		return err
	}
	if _, err := tx.Exec("INSERT INTO paper_periods(id,venue,started_ms,payload) VALUES(?,?,?,?)",
		reset.next.Period, venue, reset.next.StartedMs, raw); err != nil {
		return err
	}
	return tx.Commit()
}
