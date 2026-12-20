package uihub

import (
	"context"

	"github.com/earlisreal/eTape/engine/internal/exec"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
)

type paperHistoryReader interface {
	PaperPeriods(context.Context, string) ([]exec.PaperPeriod, error)
	PaperHistory(context.Context, string, string, string, int64, bool) ([]exec.ClosedTrade, []exec.FillRow, int64, error)
	ExportPaperFills(context.Context, string, string, int64, int64) ([]exec.ExportFillRow, error)
}

func mapPaperFill(f *exec.PaperExecution) *wsmsg.PaperFill {
	if f == nil {
		return nil
	}
	return &wsmsg.PaperFill{ID: f.ID, Period: f.Period, Model: f.Model, Reason: f.Reason, PriceSource: f.PriceSource, EvidenceMs: f.EvidenceMs}
}

func (q *queries) paperPeriods(ctx context.Context, venue string) wsmsg.PaperPeriodsResult {
	reader, ok := q.fills.(paperHistoryReader)
	if !ok {
		return wsmsg.PaperPeriodsResult{Error: "Simulator history is unavailable"}
	}
	rows, err := reader.PaperPeriods(ctx, venue)
	if err != nil {
		return wsmsg.PaperPeriodsResult{Error: "Could not load simulator periods"}
	}
	out := wsmsg.PaperPeriodsResult{Periods: make([]wsmsg.PaperPeriod, 0, len(rows))}
	for _, p := range rows {
		out.Periods = append(out.Periods, wsmsg.PaperPeriod(p))
	}
	return out
}

func (q *queries) paperHistory(ctx context.Context, a wsmsg.PaperHistoryArgs) wsmsg.PaperHistoryResult {
	reader, ok := q.fills.(paperHistoryReader)
	if !ok {
		return wsmsg.PaperHistoryResult{Error: "Simulator history is unavailable"}
	}
	trades, fills, cursor, err := reader.PaperHistory(ctx, a.Venue, a.Period, a.Cycle, a.Before, a.Fills)
	if err != nil {
		return wsmsg.PaperHistoryResult{Error: "Could not load simulator history"}
	}
	out := wsmsg.PaperHistoryResult{Trades: make([]wsmsg.ClosedTradeRow, 0, len(trades)), Fills: make([]wsmsg.Fill, 0, len(fills)), Before: cursor}
	for _, t := range trades {
		out.Trades = append(out.Trades, mapClosedTrade(t))
	}
	for _, f := range fills {
		out.Fills = append(out.Fills, fillRowToWire(f))
	}
	return out
}
