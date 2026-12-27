package store

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/earlisreal/eTape/engine/internal/exec"
)

func openTestStore(t *testing.T) *Store {
	t.Helper()
	s, err := Open(Options{Path: filepath.Join(t.TempDir(), "t.db")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

func TestAppendExecEventSeqAndReadBack(t *testing.T) {
	s := openTestStore(t)
	mk := func(ts int64, oid string) exec.EventEnvelope {
		return exec.EventEnvelope{TsMs: ts, Source: "local", Venue: "sim-1", OrderID: oid, Kind: "order_submitted", Payload: []byte(`{"Order":{"ID":"` + oid + `"}}`)}
	}
	s1, err := s.AppendExecEvent(mk(1000, "ETa"), nil)
	if err != nil {
		t.Fatal(err)
	}
	s2, err := s.AppendExecEvent(mk(1001, "ETb"), nil)
	if err != nil {
		t.Fatal(err)
	}
	if s2 <= s1 {
		t.Fatalf("seq not increasing: %d then %d", s1, s2)
	}
	got, err := s.ReadExecEventsSince(0)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].Seq != s1 || got[1].Seq != s2 || got[0].OrderID != "ETa" || got[1].OrderID != "ETb" {
		t.Fatalf("read-back wrong: %+v", got)
	}
	// fromMs filter excludes older events.
	since, _ := s.ReadExecEventsSince(1001)
	if len(since) != 1 || since[0].OrderID != "ETb" {
		t.Fatalf("since filter wrong: %+v", since)
	}
}

func TestReadExecOrderHistoriesSinceReturnsCompleteCandidateHistories(t *testing.T) {
	s := openTestStore(t)
	mk := func(ts int64, oid string) exec.EventEnvelope {
		return exec.EventEnvelope{TsMs: ts, Source: "ws", Venue: "sim-1", OrderID: oid, Kind: "order_canceled", Payload: []byte(`{}`)}
	}
	appendEvent := func(env exec.EventEnvelope) {
		t.Helper()
		if _, err := s.AppendExecEvent(env, nil); err != nil {
			t.Fatal(err)
		}
	}
	appendEvent(mk(90, "excluded"))
	appendEvent(mk(50, "old"))
	appendEvent(mk(120, "other"))
	appendEvent(mk(150, "old"))
	appendEvent(mk(160, "")) // stream_gap-like rows never identify a candidate order

	got, err := s.ReadExecOrderHistoriesSince(100)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 {
		t.Fatalf("got %d candidate-history events, want 3: %+v", len(got), got)
	}
	if got[0].OrderID != "old" || got[0].TsMs != 50 ||
		got[1].OrderID != "other" || got[1].TsMs != 120 ||
		got[2].OrderID != "old" || got[2].TsMs != 150 {
		t.Fatalf("candidate histories not in global seq order or missing pre-cutoff event: %+v", got)
	}
}

func TestOrderHistoryRecoverySkipsUnrelatedJournalHistory(t *testing.T) {
	s := openTestStore(t)
	_, err := s.db.Exec(`WITH RECURSIVE old(n) AS (
		SELECT 1 UNION ALL SELECT n+1 FROM old WHERE n<3000
	) INSERT INTO exec_events(ts,source,venue,type,order_id,payload)
	SELECT 1,'local','broker','held_order_changed','unrelated','{}' FROM old;
	INSERT INTO paper_periods(id,venue,started_ms,payload) VALUES ('p','sim',0,'{}');
	INSERT INTO exec_events(ts,source,venue,type,order_id,payload)
	VALUES (11,'local','sim','order_submitted','recent','{}');`)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	events, err := s.ReadExecOrderHistoriesSince(10)
	if err != nil || len(events) != 1 || events[0].OrderID != "recent" {
		t.Fatalf("recovered %d events, error %v", len(events), err)
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Errorf("recovering one order took %s", elapsed)
	}
}

func TestReadExecOrderHistoriesForRestoresOnlyRequestedLiveOrders(t *testing.T) {
	s := openTestStore(t)
	for _, env := range []exec.EventEnvelope{
		{TsMs: 10, Source: "local", Venue: "sim", OrderID: "ET1", Kind: "order_submitted", Payload: []byte(`{}`)},
		{TsMs: 11, Source: "local", Venue: "sim", OrderID: "ET2", Kind: "order_submitted", Payload: []byte(`{}`)},
		{TsMs: 12, Source: "local", Venue: "sim", OrderID: "ET1", Kind: "order_action_changed", Payload: []byte(`{}`)},
	} {
		if _, err := s.AppendExecEvent(env, nil); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.ReadExecOrderHistoriesFor([]string{"ET1"})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].OrderID != "ET1" || got[1].Kind != "order_action_changed" {
		t.Fatalf("order history = %+v, want ET1 submit and action events only", got)
	}
}

func TestReadExecPerpetualRiskOrderHistoriesRestoresLinkedStop(t *testing.T) {
	const venue = "mexc-live"
	s := openTestStore(t)
	entry := exec.OrderSubmitted{Order: exec.Order{Venue: venue, ID: "entry", UpdatedMs: 1,
		Perpetual: &exec.PerpetualOrder{ProtectionID: "stop", LocalProtection: true}}}
	stop := exec.OrderSubmitted{Order: exec.Order{Venue: venue, ID: "stop", UpdatedMs: 2}}
	paper := exec.OrderSubmitted{Order: exec.Order{Venue: "paper", ID: "paper", UpdatedMs: 3,
		Perpetual: &exec.PerpetualOrder{ProtectionID: "paper-stop"}}}
	lateAdd := entry.Order
	lateAdd.UpdatedMs = 5
	lateAdd.Perpetual = &exec.PerpetualOrder{ProtectionID: "late-stop", LocalProtection: true, WholePosition: true, LateAddClose: true}
	lateStop := exec.OrderSubmitted{Order: exec.Order{Venue: venue, ID: "late-stop", UpdatedMs: 6}}
	for _, ev := range []exec.Event{entry, stop, paper, exec.OrderCanceled{V: venue, OID: "stop", Ts: 4},
		exec.RiskEntryChanged{Entry: lateAdd}, lateStop} {
		kind, payload, err := exec.EncodeEvent(ev)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := s.AppendExecEvent(exec.EventEnvelope{Venue: string(ev.Venue()), OrderID: ev.OrderID(),
			TsMs: ev.TsMs(), Source: "local", Kind: kind, Payload: payload}, nil); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.ReadExecPerpetualRiskOrderHistories(venue)
	if err != nil || len(got) != 5 || got[0].OrderID != "entry" || got[1].OrderID != "stop" ||
		got[2].Kind != "order_canceled" || got[4].OrderID != "late-stop" {
		t.Fatalf("risk entry and stop history not restored: %+v, %v", got, err)
	}
}

func TestAppendExecEventFillProjection(t *testing.T) {
	s := openTestStore(t)
	env := exec.EventEnvelope{TsMs: 2000, Source: "ws", Venue: "sim-1", OrderID: "ETc", Kind: "order_filled", Payload: []byte(`{}`)}
	fill := &exec.FillRow{OrderID: "ETc", Symbol: "AAPL", Side: "BUY", Qty: 10, Price: 100, TsMs: 2000, Venue: "sim-1"}
	seq, err := s.AppendExecEvent(env, fill)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := s.QueryFills("AAPL", 0, 9999)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].OrderID != "ETc" || rows[0].Qty != 10 || rows[0].Price != 100 {
		t.Fatalf("fill query wrong: %+v", rows)
	}
	// The fill row references the event seq.
	var refSeq int64
	if err := s.db.QueryRow("SELECT seq FROM fills WHERE order_id='ETc'").Scan(&refSeq); err != nil {
		t.Fatal(err)
	}
	if refSeq != seq {
		t.Fatalf("fill seq FK = %d, want %d", refSeq, seq)
	}
}

// TestQueryFillsSinceAllSymbolsOrderedSinceBoundary exercises the seed query's
// two distinguishing properties versus QueryFills: it spans every
// symbol/venue (not one), and it is an open-ended "since" query (a lower
// bound only, no upper bound) ordered by ts.
func TestQueryFillsSinceAllSymbolsOrderedSinceBoundary(t *testing.T) {
	s := openTestStore(t)
	mk := func(ts int64, oid, venue string) exec.EventEnvelope {
		return exec.EventEnvelope{TsMs: ts, Source: "ws", Venue: venue, OrderID: oid, Kind: "order_filled", Payload: []byte(`{}`)}
	}
	fill := func(oid, symbol, venue string, ts int64) *exec.FillRow {
		return &exec.FillRow{OrderID: oid, Symbol: symbol, Side: "BUY", Qty: 1, Price: 10, TsMs: ts, Venue: venue}
	}
	// Before the fromMs boundary (5000): must be excluded.
	if _, err := s.AppendExecEvent(mk(1000, "before-1", "sim-1"), fill("before-1", "AAPL", "sim-1", 1000)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AppendExecEvent(mk(4999, "before-2", "sim-2"), fill("before-2", "MSFT", "sim-2", 4999)); err != nil {
		t.Fatal(err)
	}
	// At/after the boundary, across two symbols and venues: must be included.
	if _, err := s.AppendExecEvent(mk(6000, "after-1", "sim-2"), fill("after-1", "MSFT", "sim-2", 6000)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AppendExecEvent(mk(5000, "at-1", "sim-1"), fill("at-1", "AAPL", "sim-1", 5000)); err != nil {
		t.Fatal(err)
	}
	got, err := s.QueryFillsSince(context.Background(), 5000)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("expected 2 fills at/after boundary, got %d: %+v", len(got), got)
	}
	// Ordered by ts ascending regardless of insertion order.
	if got[0].OrderID != "at-1" || got[0].Symbol != "AAPL" || got[0].Venue != "sim-1" || got[0].TsMs != 5000 {
		t.Fatalf("first fill wrong: %+v", got[0])
	}
	if got[1].OrderID != "after-1" || got[1].Symbol != "MSFT" || got[1].Venue != "sim-2" || got[1].TsMs != 6000 {
		t.Fatalf("second fill wrong: %+v", got[1])
	}
}

func TestQueryFillsSinceRestoresPerpetualMultiplier(t *testing.T) {
	s := openTestStore(t)
	event := exec.OrderFilled{F: exec.Fill{Venue: "mexc-paper", OrderID: "paper-fill", Symbol: "PERP.MEXC.BTC_USDT",
		Side: exec.SideSell, Qty: 4, Price: 99000, TsMs: 5000, Multiplier: .0001}}
	row, _ := exec.FillRowOf(event)
	if _, err := s.AppendExecEvent(exec.EnvelopeOf(event, exec.SrcLocal, 0), row); err != nil {
		t.Fatal(err)
	}
	fills, err := s.QueryFillsSince(context.Background(), 5000)
	if err != nil || len(fills) != 1 || fills[0].Qty != 4 || fills[0].Multiplier != .0001 {
		t.Fatalf("restored fills = %+v, %v", fills, err)
	}
}

// TestExportFillsByVenueAndRange exercises ExportFills' two distinguishing
// properties versus QueryFills/QueryFillsSince: it is scoped to ONE venue,
// and it is a closed [fromMs, toMs) range (not "since"), and it carries
// fill_id (the PK) for the exporter's externalId.
func TestExportFillsByVenueAndRange(t *testing.T) {
	s := openTestStore(t)
	mk := func(ts int64, oid, venue string) exec.EventEnvelope {
		return exec.EventEnvelope{TsMs: ts, Source: "ws", Venue: venue, OrderID: oid, Kind: "order_filled", Payload: []byte(`{}`)}
	}
	fill := func(oid, symbol, venue string, ts int64) *exec.FillRow {
		return &exec.FillRow{OrderID: oid, Symbol: symbol, Side: "BUY", Qty: 1, Price: 10, TsMs: ts, Venue: venue}
	}
	// Other venue: excluded regardless of ts.
	if _, err := s.AppendExecEvent(mk(2000, "other-venue", "sim-2"), fill("other-venue", "MSFT", "sim-2", 2000)); err != nil {
		t.Fatal(err)
	}
	// Same venue, before the range: excluded.
	if _, err := s.AppendExecEvent(mk(999, "before", "sim-1"), fill("before", "AAPL", "sim-1", 999)); err != nil {
		t.Fatal(err)
	}
	// Same venue, in range (out of insertion order): included, ascending by ts.
	if _, err := s.AppendExecEvent(mk(2000, "second", "sim-1"), fill("second", "AAPL", "sim-1", 2000)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AppendExecEvent(mk(1000, "first", "sim-1"), fill("first", "AAPL", "sim-1", 1000)); err != nil {
		t.Fatal(err)
	}
	// Same venue, AT the upper bound: excluded (toMs is exclusive).
	if _, err := s.AppendExecEvent(mk(3000, "at-upper", "sim-1"), fill("at-upper", "AAPL", "sim-1", 3000)); err != nil {
		t.Fatal(err)
	}
	got, err := s.ExportFills(context.Background(), "sim-1", 1000, 3000)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("expected 2 fills, got %d: %+v", len(got), got)
	}
	if got[0].TsMs != 1000 || got[1].TsMs != 2000 {
		t.Fatalf("expected ts order [1000,2000], got [%d,%d]", got[0].TsMs, got[1].TsMs)
	}
	if got[0].Venue != "sim-1" || got[1].Venue != "sim-1" {
		t.Fatalf("venue filter leaked: %+v", got)
	}
	if got[0].FillID == 0 || got[1].FillID == 0 || got[0].FillID == got[1].FillID {
		t.Fatalf("expected distinct nonzero fill_id PKs, got %d and %d", got[0].FillID, got[1].FillID)
	}
}
