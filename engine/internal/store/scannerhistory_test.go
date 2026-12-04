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
	ctx := context.Background()
	options := Options{Path: filepath.Join(t.TempDir(), "history.db")}
	legacy, err := sql.Open("sqlite", options.Path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := legacy.Exec(strings.Replace(schemaSQL, " trades_per_min INTEGER,\n", "", 1)); err != nil {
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
	hit := ScannerHistoryHit{
		ScannerHistoryChanged: wsmsg.ScannerHistoryChanged{WorkspaceID: "main", PanelID: "scanner-a", Date: "2026-12-04"},
		ScannerHistoryRow:     wsmsg.ScannerHistoryRow{HitMs: 20, Symbol: "US.XYZ", Session: "rth", SessionVolume: &zero, TradesPerMin: &zeroRate},
		CycleStartMs:          10,
	}
	if changed, err := db.WriteScannerHistory(ctx, []ScannerHistoryHit{hit}, ""); err != nil || len(changed) != 1 {
		t.Fatalf("first write: %v, %v", changed, err)
	}
	hit.SessionVolume = nil
	hit.TradesPerMin = nil
	if changed, err := db.WriteScannerHistory(ctx, []ScannerHistoryHit{hit}, ""); err != nil || len(changed) != 0 {
		t.Fatalf("repeat write: %v, %v", changed, err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = Open(options)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	args := wsmsg.ScannerHistoryArgs{WorkspaceID: hit.WorkspaceID, PanelID: hit.PanelID, Date: hit.Date, Limit: 2}
	rows, err := db.ScannerHistoryPage(ctx, args)
	if err != nil || len(rows) != 2 || rows[0].TradesPerMin == nil || *rows[0].TradesPerMin != 0 || rows[1].TradesPerMin != nil || rows[0].FloatShares != nil || rows[0].SessionVolume == nil || *rows[0].SessionVolume != 0 {
		t.Fatalf("reopened rows: %+v, %v", rows, err)
	}
	if _, err := db.WriteScannerHistory(ctx, nil, "2026-12-05"); err != nil {
		t.Fatal(err)
	}
	sources, err := db.ScannerHistorySources(ctx, "main", "2026-11-01", "2026-12-05")
	if err != nil || len(sources) != 0 {
		t.Fatalf("expired sources: %+v, %v", sources, err)
	}
}
