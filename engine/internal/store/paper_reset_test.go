package store

import (
	"testing"

	"github.com/earlisreal/eTape/engine/internal/exec"
)

func TestResetPaperClearsOnlySelectedVenueAndRollsBackOnFailure(t *testing.T) {
	s := openTestStore(t)
	const venue = exec.VenueID("sim")
	checkpoint := func(venue exec.VenueID, period string, started int64) exec.PaperCheckpoint {
		return exec.PaperCheckpoint{Period: period, StartedMs: started,
			Account: exec.AccountSnapshot{Venue: venue, AvailableCash: 10000}}
	}
	record := func(cp exec.PaperCheckpoint, id string, ts int64) {
		t.Helper()
		fill := exec.Fill{Venue: cp.Account.Venue, OrderID: id, Symbol: "US.TEST", Side: exec.SideBuy, Qty: 1, Price: 5,
			TsMs: ts, Paper: &exec.PaperExecution{ID: id, Period: cp.Period}}
		cp.Closed = []exec.ClosedTrade{{Venue: fill.Venue, Symbol: fill.Symbol, PaperCloseFill: id, PaperCycle: id, PaperPeriod: cp.Period}}
		if _, err := s.CommitPaper(cp, []exec.Event{exec.OrderFilled{F: fill}}); err != nil {
			t.Fatal(err)
		}
	}
	record(checkpoint(venue, "archived", 10), "old", 15)
	if _, err := s.db.Exec("UPDATE paper_periods SET ended_ms=20 WHERE id='archived'"); err != nil {
		t.Fatal(err)
	}
	record(checkpoint(venue, "current", 20), "active", 25)
	record(checkpoint("other-sim", "other", 20), "other-order", 25)
	for _, v := range []exec.VenueID{venue, "broker"} {
		f := exec.OrderFilled{F: exec.Fill{Venue: v, OrderID: "legacy-" + string(v),
			Symbol: "US.TEST", Side: exec.SideBuy, Qty: 1, Price: 5, TsMs: 5}}
		row, _ := exec.FillRowOf(f)
		if _, err := s.AppendExecEvent(exec.EnvelopeOf(f, exec.SrcWS, 0), row); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.SaveCycleCheckpoint(exec.CycleCheckpoint{Venue: venue, StartMs: 1}); err != nil {
		t.Fatal(err)
	}
	export := func(v, period string, want int) {
		t.Helper()
		var fills []exec.ExportFillRow
		var err error
		if period == "" {
			fills, err = s.ExportFills(t.Context(), v, 0, 100)
		} else {
			fills, err = s.ExportPaperFills(t.Context(), v, period, 0, 100)
		}
		if err != nil || len(fills) != want {
			t.Fatalf("export %s/%s: got %+v, err %v, want %d fills", v, period, fills, err, want)
		}
	}
	export(string(venue), "", 1)
	export(string(venue), "archived", 0)
	export(string(venue), "legacy", 0)

	if _, err := s.db.Exec("CREATE TRIGGER fail_paper_reset BEFORE INSERT ON paper_periods WHEN NEW.id='failed' BEGIN SELECT RAISE(ABORT,'fixture failure'); END"); err != nil {
		t.Fatal(err)
	}
	if err := s.ResetPaper("current", checkpoint(venue, "failed", 30)); err == nil {
		t.Fatal("reset succeeded despite transaction failure")
	}
	export(string(venue), "current", 1)
	if _, found, err := s.LoadCycleCheckpoint(venue); err != nil || !found {
		t.Fatalf("failed reset lost cycle checkpoint: found=%v err=%v", found, err)
	}
	if err := s.ResetPaper("current", checkpoint(venue, "funded", 30)); err != nil {
		t.Fatal(err)
	}
	if err := s.ResetPaper("current", checkpoint(venue, "retry", 31)); err == nil {
		t.Fatal("stale reset succeeded")
	}
	cp, err := s.LoadPaper(venue)
	if err != nil || cp.Period != "funded" || cp.Account.AvailableCash != 10000 {
		t.Fatalf("funded checkpoint = %+v, err=%v", cp, err)
	}
	// Inspect the old rows directly because the public queries also hide archives
	// before reset. This distinguishes deletion from a change in query scope.
	var deleted int
	err = s.db.QueryRow(`SELECT (SELECT count(*) FROM exec_events WHERE venue='sim')
		+ (SELECT count(*) FROM fills WHERE venue='sim')
		+ (SELECT count(*) FROM paper_periods WHERE venue='sim' AND id<>'funded')
		+ (SELECT count(*) FROM exec_cycle_checkpoints WHERE venue='sim')`).Scan(&deleted)
	if err != nil || deleted != 0 {
		t.Fatalf("purge left %d stale rows, err=%v", deleted, err)
	}
	export("other-sim", "other", 1)
	export("broker", "", 1)
	record(cp, "new", 35)
	export(string(venue), "", 1)
}

func TestResetPaperPreservesOrdersUnderAReusedBrokerVenueID(t *testing.T) {
	s := openTestStore(t)
	const venue = exec.VenueID("reused")
	old := exec.OrderAccepted{V: venue, OID: "etape-order", BrokerOrderID: "etape-order", Ts: 10}
	if _, err := s.AppendExecEvent(exec.EnvelopeOf(old, exec.SrcWS, 0), nil); err != nil {
		t.Fatal(err)
	}
	account := exec.PaperCheckpoint{Period: "before", StartedMs: 20, Account: exec.AccountSnapshot{Venue: venue}}
	if _, err := s.CommitPaper(account, nil); err != nil {
		t.Fatal(err)
	}
	next := account
	next.Period = "after"
	if err := s.ResetPaper(account.Period, next); err == nil {
		t.Fatal("reset accepted a venue ID with evidence of another broker's orders")
	}
	cp, err := s.LoadPaper(venue)
	if err != nil || cp.Period != "before" {
		t.Fatalf("original checkpoint = %+v, err=%v", cp, err)
	}
	var count int
	if err := s.db.QueryRow("SELECT count(*) FROM exec_events WHERE venue=?", venue).Scan(&count); err != nil || count != 1 {
		t.Fatalf("retained orders = %d, err=%v", count, err)
	}
}
