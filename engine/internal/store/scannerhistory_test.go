package store

import (
	"context"
	"database/sql"
	"path/filepath"
	"strings"
	"testing"

	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
)

func TestScannerHistoryKeepsFirstHitAndReopens(t *testing.T) {
	for _, hasTPM := range []bool{false, true} {
		name := "before TPM"
		if hasTPM {
			name = "with TPM"
		}
		t.Run(name, func(t *testing.T) { testScannerHistoryKeepsFirstHitAndReopens(t, hasTPM) })
	}
}

func testScannerHistoryKeepsFirstHitAndReopens(t *testing.T, hasTPM bool) {
	t.Helper()
	ctx := context.Background()
	options := Options{Path: filepath.Join(t.TempDir(), "history.db")}
	legacy, err := sql.Open("sqlite", options.Path)
	if err != nil {
		t.Fatal(err)
	}
	legacySchema := strings.Replace(schemaSQL, " change_pct REAL,\n", "", 1)
	if !hasTPM {
		legacySchema = strings.Replace(legacySchema, " trades_per_min INTEGER,\n trade_rate_seconds INTEGER,\n trade_rate_sample_ms INTEGER,\n", "", 1)
	}
	if _, err := legacy.Exec(legacySchema); err != nil {
		t.Fatal(err)
	}
	if _, err := legacy.Exec("INSERT INTO scanner_history(workspace_id,panel_id,cycle_start_ms,hit_ms,hit_date,session,symbol) VALUES ('main','scanner-a',10,19,'2026-12-04','rth','US.OLD')"); err != nil {
		t.Fatal(err)
	}
	if err := legacy.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := Open(options)
	if err != nil {
		t.Fatal(err)
	}
	zero := int64(0)
	zeroRate := 0
	change, flat, replacement := -4.25, 0.0, 12.5
	hit := ScannerHistoryHit{
		ScannerHistoryChanged: wsmsg.ScannerHistoryChanged{WorkspaceID: "main", PanelID: "scanner-a", Date: "2026-12-04"},
		ScannerHistoryRow:     wsmsg.ScannerHistoryRow{HitMs: 20, Symbol: "US.XYZ", Session: "rth", ChangePct: &change, SessionVolume: &zero, TradesPerMin: &zeroRate},
		CycleStartMs:          10,
	}
	if changed, err := db.WriteScannerHistory(ctx, []ScannerHistoryHit{hit}, ""); err != nil || len(changed) != 1 {
		t.Fatalf("first write: %v, %v", changed, err)
	}
	hit.SessionVolume = nil
	hit.TradesPerMin = nil
	hit.ChangePct = &replacement
	if changed, err := db.WriteScannerHistory(ctx, []ScannerHistoryHit{hit}, ""); err != nil || len(changed) != 0 {
		t.Fatalf("repeat write: %v, %v", changed, err)
	}
	late := hit
	late.Symbol = "US.LATE"
	late.HitMs = 18
	late.ChangePct = &flat
	lateRate := 24
	if _, err := db.WriteScannerHistory(ctx, []ScannerHistoryHit{late}, ""); err != nil {
		t.Fatal(err)
	}
	late.TradesPerMin = &lateRate
	late.ChangePct = &replacement
	late.TradeRateSeconds = 10
	late.TradeRateSampleMs = 10_018
	if changed, err := db.WriteScannerHistory(ctx, []ScannerHistoryHit{late}, ""); err != nil || len(changed) != 1 {
		t.Fatalf("late sample: %v, %v", changed, err)
	}
	late.TradeRateSeconds = 11
	if changed, err := db.WriteScannerHistory(ctx, []ScannerHistoryHit{late}, ""); err != nil || len(changed) != 0 {
		t.Fatalf("repeat late sample: %v, %v", changed, err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = Open(options)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	args := wsmsg.ScannerHistoryArgs{WorkspaceID: hit.WorkspaceID, PanelID: hit.PanelID, Date: hit.Date, Limit: 3}
	rows, err := db.ScannerHistoryPage(ctx, args)
	if err != nil || len(rows) != 3 || rows[0].TradesPerMin == nil || *rows[0].TradesPerMin != 0 || rows[1].TradesPerMin != nil || rows[0].FloatShares != nil || rows[0].SessionVolume == nil || *rows[0].SessionVolume != 0 {
		t.Fatalf("reopened rows: %+v, %v", rows, err)
	}
	if rate := rows[2]; rate.TradesPerMin == nil || *rate.TradesPerMin != 24 || rate.TradeRateSeconds != 10 || rate.TradeRateSampleMs != 10_018 {
		t.Fatalf("reopened late rate: %+v", rate)
	}
	if rows[0].ChangePct == nil || *rows[0].ChangePct != change || rows[1].ChangePct != nil ||
		rows[2].ChangePct == nil || *rows[2].ChangePct != flat {
		t.Fatalf("expected original, missing, and zero change after reopen, got %+v", rows)
	}
	if _, err := db.WriteScannerHistory(ctx, nil, "2026-12-05"); err != nil {
		t.Fatal(err)
	}
	sources, err := db.ScannerHistorySources(ctx, "main", "2026-11-01", "2026-12-05")
	if err != nil || len(sources) != 0 {
		t.Fatalf("expired sources: %+v, %v", sources, err)
	}
}
