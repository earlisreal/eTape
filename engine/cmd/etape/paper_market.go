package main

import (
	"context"
	"log/slog"
	"sync/atomic"

	"github.com/earlisreal/eTape/engine/internal/broker/sim"
	"github.com/earlisreal/eTape/engine/internal/feed"
	"github.com/earlisreal/eTape/engine/internal/md"
)

type paperMarketEvent struct {
	md.ExecutionEvent
	generation uint64
}

// Disk stalls can pause paper matching without delaying live stop triggers.
// A dropped event immediately makes the existing paper books ineligible.
type paperMarketLane struct {
	papers             []*sim.Stock
	events             chan paperMarketEvent
	loss, acknowledged atomic.Uint64
}

func newPaperMarket(papers []*sim.Stock) *paperMarketLane {
	if len(papers) == 0 {
		return nil
	}
	lane := &paperMarketLane{papers: papers, events: make(chan paperMarketEvent, 2048)}
	for _, paper := range papers {
		paper.SetMarketHealth(func() bool { return lane.loss.Load() == lane.acknowledged.Load() })
	}
	return lane
}

func (p *paperMarketLane) feed(event md.ExecutionEvent) {
	if event.Print == nil && event.Status == nil && (event.Book == nil || event.Book.Seed) {
		return
	}
	if event.Print != nil && event.Print.Gap {
		p.loss.Add(1)
	}
	msg := paperMarketEvent{ExecutionEvent: event, generation: p.loss.Load()}
	select {
	case p.events <- msg:
	default:
		p.loss.Add(1)
	}
}

func (p *paperMarketLane) run(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case e := <-p.events:
			generation := p.loss.Load()
			if p.acknowledged.Load() != generation {
				for _, paper := range p.papers {
					paper.LiveGap()
				}
				p.acknowledged.Store(generation)
				if e.Print == nil || !e.Print.Gap {
					slog.Debug("stock simulator market data interrupted")
				}
			}
			if e.generation != generation {
				continue
			}
			for _, paper := range p.papers {
				switch {
				case e.Print != nil && !e.Print.Gap:
					paper.LivePrint(e.Print.Tick)
				case e.Book != nil:
					paper.VerifiedBook(e.Book.Depth, e.Book.Coverage)
				case e.Status != nil:
					paper.SetSuspended(e.Status.Symbol, e.Status.ProviderSuspended || e.Status.ProviderStatus == feed.ProviderStatusNonnormal)
				}
			}
		}
	}
}
