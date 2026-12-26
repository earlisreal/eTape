package uihub

import (
	"context"
	"encoding/json"
	"time"

	"github.com/earlisreal/eTape/engine/internal/md"
	"github.com/earlisreal/eTape/engine/internal/session"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
)

type secondHistoryMerger interface {
	MergeSecondHistory(context.Context, string, int64, []md.Bar, bool) error
}

type secondHistoryJob struct {
	done      chan struct{}
	cancel    context.CancelFunc
	consumers int
	partial   bool
}

func stockSecondDay(now time.Time) *wsmsg.StockSecondDay {
	day, start, next := session.StockChartDay(now)
	return &wsmsg.StockSecondDay{
		StartMs: start.UnixMilli(), OpenMs: day.Open.UnixMilli(), CloseMs: day.Close.UnixMilli(),
		EndMs: day.DataClose.UnixMilli(), NextMs: next.UnixMilli(),
	}
}

func (q *queries) recoverStockSeconds(ctx context.Context, raw json.RawMessage) wsmsg.QueryStockSecondHistoryResult {
	out := wsmsg.QueryStockSecondHistoryResult{Partial: true}
	var request wsmsg.QueryStockSecondHistoryArgs
	now := q.clk.Now()
	day := stockSecondDay(now)
	if json.Unmarshal(raw, &request) != nil || len(request.RequestID) > 64 {
		return out
	}
	if request.Cancel {
		q.secondMu.Lock()
		if cancel := q.secondRequests[request.RequestID]; cancel != nil {
			cancel()
		}
		q.secondMu.Unlock()
		return out
	}
	if !alpacaMarginSymbol.MatchString(request.Symbol) ||
		request.StartMs != day.StartMs || q.secondHistory == nil {
		return out
	}
	if request.Refresh {
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		_ = q.secondHistory.MergeSecondHistory(ctx, request.Symbol, day.StartMs, nil, false)
		return out
	}
	q.secondMu.Lock()
	requestID := request.RequestID
	request.RequestID = ""
	if requestID != "" {
		if q.secondRequests[requestID] != nil {
			q.secondMu.Unlock()
			return out
		}
		var cancel context.CancelFunc
		ctx, cancel = context.WithCancel(ctx)
		q.secondRequests[requestID] = cancel
		defer func() {
			cancel()
			q.secondMu.Lock()
			delete(q.secondRequests, requestID)
			q.secondMu.Unlock()
		}()
	}
	job := q.secondJobs[request]
	if job == nil {
		if len(q.secondJobs) >= 32 {
			q.secondMu.Unlock()
			return out
		}
		work, cancel := context.WithTimeout(context.WithoutCancel(ctx), 45*time.Second)
		job = &secondHistoryJob{done: make(chan struct{}), cancel: cancel, partial: true}
		q.secondJobs[request] = job
		go func() {
			defer close(job.done)
			defer cancel()
			q.loadStockSeconds(work, request, day, now)
			job.partial = q.stockSecondsPartial(request.Symbol, day, now)
		}()
	}
	job.consumers++
	q.secondMu.Unlock()
	defer func() {
		q.secondMu.Lock()
		defer q.secondMu.Unlock()
		job.consumers--
		if job.consumers == 0 {
			delete(q.secondJobs, request)
			job.cancel()
		}
	}()
	select {
	case <-job.done:
		out.Partial = job.partial
	case <-ctx.Done():
	}
	return out
}

func (q *queries) stockSecondsPartial(symbol string, day *wsmsg.StockSecondDay, now time.Time) bool {
	end := min(day.EndMs, now.Truncate(time.Second).UnixMilli())
	if end <= day.StartMs {
		return false
	}
	if q.charts == nil {
		return true
	}
	window := q.charts.QueryChartWindow(0, wsmsg.QueryChartWindowArgs{
		Symbol: symbol, Timeframe: "1s", FromMs: day.StartMs, ToMs: min(day.EndMs, end+1000),
	})
	bars := window.Bars
	if len(bars) == 0 || wireBarMs(bars[0]) != day.StartMs {
		return true
	}
	for _, bar := range bars[1:] {
		if bar.Gap {
			return true
		}
	}
	tail := bars[len(bars)-1]
	return wireBarMs(tail)+1000 < end && !tail.SecondLive
}

func (q *queries) loadStockSeconds(ctx context.Context, request wsmsg.QueryStockSecondHistoryArgs, day *wsmsg.StockSecondDay, now time.Time) {
	select {
	case q.secondSlots <- struct{}{}:
		defer func() { <-q.secondSlots }()
	case <-ctx.Done():
		return
	}
	if err := q.secondHistory.MergeSecondHistory(ctx, request.Symbol, day.StartMs, nil, false); err != nil {
		return
	}

	// Read the recent slice independently so an expensive earlier page
	// cannot hold back the first archived candles.
	var older []md.Bar
	if q.profileReader != nil {
		readCtx, finishReads := context.WithTimeout(ctx, 30*time.Second)
		defer finishReads()
		to := min(day.EndMs, now.Truncate(time.Second).UnixMilli())
		recent := max(day.StartMs, to-5*time.Minute.Milliseconds())
		if recent < to {
			if bars, err := q.profileReader.ReadStockSeconds(readCtx, request.Symbol, recent, to); err == nil && len(bars) > 0 {
				_ = q.secondHistory.MergeSecondHistory(ctx, request.Symbol, day.StartMs, bars, false)
			}
		}
		for to := recent; to > day.StartMs && readCtx.Err() == nil; {
			from := max(day.StartMs, to-5*time.Minute.Milliseconds())
			bars, err := q.profileReader.ReadStockSeconds(readCtx, request.Symbol, from, to)
			if err == nil {
				older = append(older, bars...)
			}
			to = from
		}
	}
	if ctx.Err() == nil {
		_ = q.secondHistory.MergeSecondHistory(ctx, request.Symbol, day.StartMs, older, true)
	}
}
