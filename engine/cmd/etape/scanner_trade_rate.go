package main

import (
	"context"
	"sync/atomic"

	"github.com/earlisreal/eTape/engine/internal/feed/opend"
	"github.com/earlisreal/eTape/engine/internal/uihub"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
)

type scannerTradeRateFeed struct {
	live atomic.Pointer[opend.OpenDFeed]
	demo atomic.Pointer[map[string]uint64]
}

func (f *scannerTradeRateFeed) coverage() map[string]uint64 {
	if live := f.live.Load(); live != nil {
		return live.TradeRateCoverage()
	}
	if demo := f.demo.Load(); demo != nil {
		return *demo
	}
	return nil
}

func (f *scannerTradeRateFeed) valid(symbol string, revision uint64) bool {
	if live := f.live.Load(); live != nil {
		return live.TradeRateValid(symbol, revision)
	}
	return revision != 0 && f.coverage()[symbol] == revision
}

func (f *scannerTradeRateFeed) loss() uint64 {
	if live := f.live.Load(); live != nil {
		return live.BookLoss() // The same raw OpenD push queue carries ticker and book.
	}
	return 0
}

type scannerTradeRateUpdates chan map[string]int

func (updates scannerTradeRateUpdates) publish(rates map[string]int) {
	// The core is the sole writer. Replace an unread sample if the hub is busy.
	select {
	case <-updates:
	default:
	}
	updates <- rates
}

func (updates scannerTradeRateUpdates) forward(ctx context.Context, hub *uihub.Hub) {
	for {
		select {
		case <-ctx.Done():
			return
		case rates := <-updates:
			hub.Publish(wsmsg.TopicScannerTradeRate, "", wsmsg.ScannerTradeRates{Rates: rates})
		}
	}
}
