package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/earlisreal/eTape/engine/internal/exec"
)

func (s *Store) SaveCycleCheckpoint(cp exec.CycleCheckpoint) error {
	b, err := json.Marshal(cp)
	if err != nil {
		return err
	}
	done := make(chan error, 1)
	s.writes <- cycleCheckpointOp{venue: cp.Venue, startMs: cp.StartMs, payload: string(b), done: done}
	return <-done
}

type cycleCheckpointOp struct {
	venue   exec.VenueID
	startMs int64
	payload string
	done    chan error
}

func (cycleCheckpointOp) render() []pendingWrite { return nil }

func (s *Store) LoadCycleCheckpoint(venue exec.VenueID) (exec.CycleCheckpoint, bool, error) {
	var raw string
	err := s.db.QueryRow(`SELECT payload FROM exec_cycle_checkpoints WHERE venue=?`, venue).Scan(&raw)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return exec.CycleCheckpoint{}, false, nil
		}
		return exec.CycleCheckpoint{}, false, err
	}
	var cp exec.CycleCheckpoint
	if err := json.Unmarshal([]byte(raw), &cp); err != nil {
		return cp, false, err
	}
	return cp, true, nil
}

func (s *Store) QueryVenueFillsSince(ctx context.Context, venue string, fromMs int64) ([]exec.FillRow, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT f.order_id,f.symbol,f.side,f.qty,f.price,f.ts,f.venue,
        COALESCE(json_extract(e.payload, '$.F.entryPrice'), 0), json_extract(e.payload, '$.F.paper')
        FROM fills f JOIN exec_events e ON e.seq=f.seq WHERE f.venue=? AND f.ts>=? AND `+activeFillSQL+` ORDER BY f.ts,f.seq`, venue, fromMs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []exec.FillRow
	for rows.Next() {
		var f exec.FillRow
		var paper []byte
		if err := rows.Scan(&f.OrderID, &f.Symbol, &f.Side, &f.Qty, &f.Price, &f.TsMs, &f.Venue, &f.EntryPrice, &paper); err != nil {
			return nil, err
		}
		if err := readPaper(paper, &f.Paper); err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

const (
	execEventInsertSQL = `INSERT INTO exec_events (ts, source, venue, type, order_id, payload)
        VALUES (?, ?, ?, ?, ?, ?)`
	fillInsertSQL = `INSERT INTO fills (seq, order_id, symbol, side, qty, price, ts, venue)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
)

// execAppendOp is a synchronous write: it commits its own transaction in the
// writer goroutine and reports the assigned seq (or an error) back on done.
type execAppendOp struct {
	env  exec.EventEnvelope
	fill *exec.FillRow
	done chan execAppendResult
}

type execAppendResult struct {
	seq int64
	err error
}

func (execAppendOp) render() []pendingWrite { return nil } // handled specially by the writer

// AppendExecEvent persists one exec event (and, for OrderFilled, its fills-
// projection row) in a single transaction, synchronously. It returns the
// AUTOINCREMENT seq. On error the caller (Core) blocks the order — the event log
// is the source of truth and must be durable before the broker POST.
func (s *Store) AppendExecEvent(env exec.EventEnvelope, fill *exec.FillRow) (int64, error) {
	op := execAppendOp{env: env, fill: fill, done: make(chan execAppendResult, 1)}
	s.writes <- op
	r := <-op.done
	return r.seq, r.err
}

// commitExecAppend runs in the writer goroutine only (invoked from the writer
// select). It owns the sole DB write handle, so this cannot race the batched
// journal/archive commits.
func (s *Store) commitExecAppend(op execAppendOp) execAppendResult {
	tx, err := s.db.Begin()
	if err != nil {
		return execAppendResult{err: err}
	}
	res, err := tx.Exec(execEventInsertSQL, op.env.TsMs, op.env.Source, op.env.Venue,
		op.env.Kind, op.env.OrderID, string(op.env.Payload))
	if err != nil {
		_ = tx.Rollback()
		return execAppendResult{err: err}
	}
	seq, err := res.LastInsertId()
	if err != nil {
		_ = tx.Rollback()
		return execAppendResult{err: err}
	}
	if op.fill != nil {
		if _, err := tx.Exec(fillInsertSQL, seq, op.fill.OrderID, op.fill.Symbol, op.fill.Side,
			op.fill.Qty, op.fill.Price, op.fill.TsMs, op.fill.Venue); err != nil {
			_ = tx.Rollback()
			return execAppendResult{err: err}
		}
	}
	if err := tx.Commit(); err != nil {
		_ = tx.Rollback()
		return execAppendResult{err: err}
	}
	return execAppendResult{seq: seq}
}

// Materialize the excluded pairs once. A correlated lookup in exec_events
// otherwise revisits every update for an order for each of its updates.
const archivedOrdersSQL = `archived_orders AS MATERIALIZED (
 SELECT DISTINCT prior.venue, prior.order_id
 FROM paper_periods p JOIN paper_executions x ON x.period=p.id
 JOIN exec_events prior ON prior.seq=x.seq WHERE p.ended_ms IS NOT NULL
)`

const activeOrderHistorySQL = `NOT EXISTS (
 SELECT 1 FROM paper_periods p WHERE p.venue=e.venue AND p.ended_ms IS NULL AND e.ts<p.started_ms
) AND NOT EXISTS (
 SELECT 1 FROM archived_orders a WHERE a.order_id=e.order_id AND a.venue=e.venue
)`

// ReadExecEventsSince returns events with ts >= fromMs, ordered by seq (the boot
// recovery order). Payload bytes are copied out of the row scan.
func (s *Store) ReadExecEventsSince(fromMs int64) ([]exec.EventEnvelope, error) {
	rows, err := s.db.Query(
		`WITH `+archivedOrdersSQL+` SELECT seq, ts, source, venue, type, order_id, payload
         FROM exec_events e WHERE ts >= ? AND `+activeOrderHistorySQL+` ORDER BY seq`, fromMs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []exec.EventEnvelope
	for rows.Next() {
		var e exec.EventEnvelope
		var payload string
		if err := rows.Scan(&e.Seq, &e.TsMs, &e.Source, &e.Venue, &e.Kind, &e.OrderID, &payload); err != nil {
			return nil, err
		}
		e.Payload = []byte(payload)
		out = append(out, e)
	}
	return out, rows.Err()
}

// ReadExecOrderHistoriesSince returns complete event histories for orders with
// at least one non-empty order_id event at/after fromMs. Durable reconcile
// seeds are also candidates so an older still-working external order is not
// appended again after a midnight restart. The set-based query includes
// pre-cutoff submission events needed to reconstruct full terminal rows.
func (s *Store) ReadExecOrderHistoriesSince(fromMs int64) ([]exec.EventEnvelope, error) {
	rows, err := s.db.Query(
		`WITH `+archivedOrdersSQL+`, touched AS (
			SELECT DISTINCT order_id
			FROM exec_events
			WHERE order_id <> '' AND (ts >= ? OR source = 'reconcile')
		)
		SELECT e.seq, e.ts, e.source, e.venue, e.type, e.order_id, e.payload
		FROM touched t CROSS JOIN exec_events e ON e.order_id = t.order_id
		WHERE `+activeOrderHistorySQL+`
		ORDER BY e.seq`, fromMs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []exec.EventEnvelope
	for rows.Next() {
		var e exec.EventEnvelope
		var payload string
		if err := rows.Scan(&e.Seq, &e.TsMs, &e.Source, &e.Venue, &e.Kind, &e.OrderID, &payload); err != nil {
			return nil, err
		}
		e.Payload = []byte(payload)
		out = append(out, e)
	}
	return out, rows.Err()
}

// ReadExecOrderHistoriesFor reads full event histories for the supplied live
// order IDs, so recovery can restore durable action state without replaying the
// entire event log.
func (s *Store) ReadExecOrderHistoriesFor(orderIDs []string) ([]exec.EventEnvelope, error) {
	if len(orderIDs) == 0 {
		return nil, nil
	}
	marks, args := make([]string, len(orderIDs)), make([]any, len(orderIDs))
	for i, id := range orderIDs {
		marks[i], args[i] = "?", id
	}
	rows, err := s.db.Query(`SELECT seq, ts, source, venue, type, order_id, payload
		FROM exec_events WHERE order_id IN (`+strings.Join(marks, ",")+") ORDER BY seq", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []exec.EventEnvelope
	for rows.Next() {
		var e exec.EventEnvelope
		var payload string
		if err := rows.Scan(&e.Seq, &e.TsMs, &e.Source, &e.Venue, &e.Kind, &e.OrderID, &payload); err != nil {
			return nil, err
		}
		e.Payload = []byte(payload)
		out = append(out, e)
	}
	return out, rows.Err()
}

// ReadExecPerpetualRiskOrderHistories restores the opening and linked protective
// orders across day boundaries. Terminal stop rows prevent duplicate protection.
func (s *Store) ReadExecPerpetualRiskOrderHistories(venue exec.VenueID) ([]exec.EventEnvelope, error) {
	rows, err := s.db.Query(`WITH plans AS (
		SELECT order_id, json_extract(payload, '$.Order.Perpetual.protectionId') AS stop_id
		FROM exec_events
		WHERE venue = ?1 AND type = 'order_submitted'
			AND json_extract(payload, '$.Order.Perpetual.localProtection') = 1
		UNION ALL
		SELECT order_id, json_extract(payload, '$.Entry.Perpetual.protectionId')
		FROM exec_events
		WHERE venue = ?1 AND type = 'risk_entry_changed'
			AND json_extract(payload, '$.Entry.Perpetual.lateAddClose') = 1
	), linked AS (
		SELECT order_id FROM plans WHERE stop_id IS NOT NULL
		UNION
		SELECT stop_id FROM plans WHERE stop_id IS NOT NULL
	)
	SELECT e.seq, e.ts, e.source, e.venue, e.type, e.order_id, e.payload
	FROM linked JOIN exec_events e ON e.order_id = linked.order_id
	WHERE e.venue = ?1
	ORDER BY e.seq`, venue)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []exec.EventEnvelope
	for rows.Next() {
		var e exec.EventEnvelope
		if err := rows.Scan(&e.Seq, &e.TsMs, &e.Source, &e.Venue, &e.Kind, &e.OrderID, &e.Payload); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// QueryFills returns fills for a symbol in [fromMs, toMs), ascending — the chart-
// annotation backfill query (Plan 6 exposes it on exec.fills).
func (s *Store) QueryFills(symbol string, fromMs, toMs int64) ([]exec.FillRow, error) {
	rows, err := s.db.Query(
		`SELECT f.order_id,f.symbol,f.side,f.qty,f.price,f.ts,f.venue,
         COALESCE(json_extract(e.payload,'$.F.entryPrice'),0),json_extract(e.payload,'$.F.paper')
         FROM fills f JOIN exec_events e ON e.seq=f.seq
         WHERE f.symbol=? AND f.ts>=? AND f.ts<? AND `+activeFillSQL+` ORDER BY f.ts,f.seq`, symbol, fromMs, toMs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []exec.FillRow
	for rows.Next() {
		var f exec.FillRow
		var paper []byte
		if err := rows.Scan(&f.OrderID, &f.Symbol, &f.Side, &f.Qty, &f.Price, &f.TsMs, &f.Venue, &f.EntryPrice, &paper); err != nil {
			return nil, err
		}
		if err := readPaper(paper, &f.Paper); err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// QueryFillsSince returns fills across ALL venues/symbols with ts >= fromMs,
// ordered by (ts, seq) — the Trade History boot-seed input
// (Core.seedTrades), which needs every symbol at once rather than QueryFills'
// single-symbol scope. It is a "since" query with no upper bound (unlike
// QueryFills' closed [fromMs, toMs) range), and is ctx-aware via
// QueryContext so a canceled boot doesn't hang on slow I/O.
func (s *Store) QueryFillsSince(ctx context.Context, fromMs int64) ([]exec.FillRow, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT f.order_id, f.symbol, f.side, f.qty, f.price, f.ts, f.venue,
                COALESCE(json_extract(e.payload, '$.F.multiplier'), 0)
         FROM fills f JOIN exec_events e ON e.seq = f.seq
         WHERE f.ts >= ? AND `+activeFillSQL+` ORDER BY f.ts, f.seq`, fromMs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []exec.FillRow
	for rows.Next() {
		var f exec.FillRow
		if err := rows.Scan(&f.OrderID, &f.Symbol, &f.Side, &f.Qty, &f.Price, &f.TsMs, &f.Venue, &f.Multiplier); err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// ExportFills returns fills for one venue in [fromMs, toMs), ascending by
// (ts, fill_id) — the trade-export input. Unlike QueryFills (single-symbol)
// and QueryFillsSince (all-venues, no upper bound, no fill_id), it is
// venue-scoped, range-bounded, and carries fill_id so the exporter can mint
// stable externalIds. ctx-aware so a slow/canceled export doesn't hang.
func (s *Store) ExportFills(ctx context.Context, venue string, fromMs, toMs int64) ([]exec.ExportFillRow, error) {
	return s.exportFills(ctx, venue, "", fromMs, toMs)
}
