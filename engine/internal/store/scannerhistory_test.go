package store

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
)

func TestScannerHistoryKeepsFirstHitAndReopens(t *testing.T) {
	ctx := context.Background()
	options := Options{Path: filepath.Join(t.TempDir(), "history.db")}
	db, err := Open(options)
	if err != nil {
		t.Fatal(err)
	}
	zero := int64(0)
	hit := ScannerHistoryHit{
		ScannerHistoryChanged: wsmsg.ScannerHistoryChanged{WorkspaceID: "main", PanelID: "scanner-a", Date: "2026-12-04"},
		ScannerHistoryRow:     wsmsg.ScannerHistoryRow{HitMs: 20, Symbol: "US.XYZ", Session: "rth", SessionVolume: &zero},
		CycleStartMs:          10,
	}
	if changed, err := db.WriteScannerHistory(ctx, []ScannerHistoryHit{hit}, ""); err != nil || len(changed) != 1 {
		t.Fatalf("first write: %v, %v", changed, err)
	}
	hit.SessionVolume = nil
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
	args := wsmsg.ScannerHistoryArgs{WorkspaceID: hit.WorkspaceID, PanelID: hit.PanelID, Date: hit.Date, Limit: 1}
	rows, err := db.ScannerHistoryPage(ctx, args)
	if err != nil || len(rows) != 1 || rows[0].FloatShares != nil || rows[0].SessionVolume == nil || *rows[0].SessionVolume != 0 {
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
