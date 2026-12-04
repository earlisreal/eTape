package uihub

import (
	"context"
	"encoding/json"
	"regexp"
	"time"

	"github.com/earlisreal/eTape/engine/internal/store"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
)

type scannerHistoryReader interface {
	ScannerHistorySources(context.Context, string, string, string) ([]wsmsg.ScannerHistorySource, error)
	ScannerHistoryPage(context.Context, wsmsg.ScannerHistoryArgs) ([]wsmsg.ScannerHistoryRow, error)
}

var historyIdentity = regexp.MustCompile(`^[a-z0-9-]{1,64}$`)

func (q *queries) queryScannerHistory(ctx context.Context, query string, raw json.RawMessage) any {
	sources := query == "QueryScannerHistorySources"
	failure := func(message string) any {
		if sources {
			return wsmsg.ScannerHistorySources{Error: message}
		}
		return wsmsg.ScannerHistoryPage{Error: message}
	}
	var args wsmsg.ScannerHistoryArgs
	if json.Unmarshal(raw, &args) != nil || !historyIdentity.MatchString(args.WorkspaceID) {
		return failure("Invalid Scanner History request")
	}
	if q.scannerHistory == nil {
		return failure("Scanner History is unavailable")
	}
	today, floor := store.ScannerHistoryDates(q.clk.Now())
	if sources {
		rows, err := q.scannerHistory.ScannerHistorySources(ctx, args.WorkspaceID, floor, today)
		if err != nil {
			return failure("Could not load Scanner History sources")
		}
		return wsmsg.ScannerHistorySources{Sources: rows, Today: today, FirstDate: floor}
	}
	_, dateErr := time.Parse(time.DateOnly, args.Date)
	if !historyIdentity.MatchString(args.PanelID) || dateErr != nil || args.Date < floor || args.Date > today ||
		args.Limit < 0 || args.Limit > 200 || (args.Before != nil && (args.Before.HitMs <= 0 || args.Before.ID <= 0)) {
		return failure("Invalid Scanner History page")
	}
	if args.Limit == 0 {
		args.Limit = 100
	}
	rows, err := q.scannerHistory.ScannerHistoryPage(ctx, args)
	if err != nil {
		return failure("Could not load Scanner History hits")
	}
	page := wsmsg.ScannerHistoryPage{Rows: rows}
	if len(rows) > args.Limit {
		page.Rows = rows[:args.Limit]
		last := page.Rows[len(page.Rows)-1]
		page.Next = &wsmsg.ScannerHistoryCursor{HitMs: last.HitMs, ID: last.ID}
	}
	return page
}
