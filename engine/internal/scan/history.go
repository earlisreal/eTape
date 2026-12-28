package scan

import (
	"context"
	"log/slog"
	"math"
	"strings"
	"time"

	"github.com/earlisreal/eTape/engine/internal/session"
	"github.com/earlisreal/eTape/engine/internal/store"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
)

func appendHistoryRows(out []store.ScannerHistoryHit, rows []wsmsg.ScannerRow, admitted map[string]bool, identity, phase string, at, cycle time.Time) []store.ScannerHistoryHit {
	workspaceID, panelID, ok := strings.Cut(identity, "/")
	if !ok {
		return out
	}
	key := wsmsg.ScannerHistoryChanged{WorkspaceID: workspaceID, PanelID: panelID, Date: at.In(session.Loc()).Format(time.DateOnly)}
	for _, row := range rows {
		if !admitted[row.Symbol] {
			continue
		}
		hit := store.ScannerHistoryHit{
			ScannerHistoryChanged: key,
			CycleStartMs:          cycle.UnixMilli(),
			ScannerHistoryRow:     wsmsg.ScannerHistoryRow{HitMs: at.UnixMilli(), Session: phase, Symbol: row.Symbol},
		}
		if row.Last != nil && finitePositive(*row.Last) {
			value := *row.Last
			hit.Price = &value
		}
		if row.ChangePct != nil && !math.IsNaN(*row.ChangePct) && !math.IsInf(*row.ChangePct, 0) {
			value := *row.ChangePct
			hit.ChangePct = &value
		}
		if row.FloatShares != nil && finiteNonNegative(*row.FloatShares) {
			value := *row.FloatShares
			hit.FloatShares = &value
		}
		if row.SessionVolume != nil {
			value := *row.SessionVolume
			hit.SessionVolume = &value
		}
		out = append(out, hit)
	}
	return out
}

const historyTradeRateWait = time.Minute

func setHistoryTradeRate(hit *store.ScannerHistoryHit, rate wsmsg.TradeRateEstimate, at time.Time) {
	hit.TradesPerMin = &rate.Rate
	hit.TradeRateSeconds = rate.Seconds
	hit.TradeRateSampleMs = at.UnixMilli()
}

// SetTradeRateReader wires the immutable rate sample before the poller starts.
func (p *Poller) SetTradeRateReader(read func(time.Time) func(string) (wsmsg.TradeRateEstimate, time.Time, bool)) {
	p.tradeRatesAt = read
}

// RunWithHistory owns the recorder and joins it before its caller closes the store.
func (p *Poller) RunWithHistory(ctx context.Context, db *store.Store) error {
	p.loadScannerBoards(ctx, db)
	p.mu.Lock()
	p.managedPanels = true
	p.mu.Unlock()
	batches := make(chan []store.ScannerHistoryHit, 64)
	done := make(chan struct{})
	var lastOverflow time.Time
	p.recordHistory = func(hits []store.ScannerHistoryHit) {
		select {
		case batches <- hits:
		default:
			now := p.clk.Now()
			if lastOverflow.IsZero() || now.Sub(lastOverflow) >= time.Minute {
				lastOverflow = now
				slog.Warn("scanner history: write queue full, some hits were lost")
			}
		}
	}
	go func() {
		defer close(done)
		p.writeHistory(ctx, db, batches)
	}()
	err := p.Run(ctx)
	close(batches)
	<-done
	return err
}

func (p *Poller) writeHistory(ctx context.Context, db *store.Store, batches <-chan []store.ScannerHistoryHit) {
	ticker := p.clk.NewTicker(time.Minute)
	defer ticker.Stop()
	var rateTick <-chan time.Time
	if p.tradeRatesAt != nil {
		rateTicker := p.clk.NewTicker(time.Second)
		defer rateTicker.Stop()
		rateTick = rateTicker.C()
	}
	var pending []store.ScannerHistoryHit
	prunedDate := ""
	write := func(parent context.Context, hits []store.ScannerHistoryHit) bool {
		today, floor := store.ScannerHistoryDates(p.clk.Now())
		if today == prunedDate {
			floor = ""
			if len(hits) == 0 {
				return true
			}
		}
		var err error
		for attempt := 0; attempt < 2; attempt++ {
			writeCtx, cancel := context.WithTimeout(parent, 2*time.Second)
			var changed []wsmsg.ScannerHistoryChanged
			changed, err = db.WriteScannerHistory(writeCtx, hits, floor)
			cancel()
			if err == nil {
				prunedDate = today
				if p.pub != nil && ctx.Err() == nil {
					for _, key := range changed {
						p.pub.Publish(wsmsg.TopicScannerHistoryChanged, key.WorkspaceID+"/"+key.PanelID+"/"+key.Date, key)
					}
				}
				return true
			}
			if parent.Err() != nil {
				break
			}
		}
		slog.Warn("scanner history: persistence failed", "hits", len(hits), "error", err)
		return false
	}
	write(context.Background(), nil)
	for {
		select {
		case hits, ok := <-batches:
			if !ok {
				return
			}
			if write(context.Background(), hits) && rateTick != nil {
				for _, hit := range hits {
					if hit.TradesPerMin == nil {
						pending = append(pending, hit)
					}
				}
			}
		case <-rateTick:
			if len(pending) == 0 {
				continue
			}
			now := p.clk.Now()
			read := p.tradeRatesAt(now)
			remaining := pending[:0]
			var updates []store.ScannerHistoryHit
			for _, hit := range pending {
				until := hit.HitMs + historyTradeRateWait.Milliseconds()
				if hit.TradesPerMin == nil {
					if rate, at, ok := read(hit.Symbol); ok && at.UnixMilli() > hit.HitMs && at.UnixMilli() <= until {
						setHistoryTradeRate(&hit, rate, at)
					}
				}
				if hit.TradesPerMin != nil {
					updates = append(updates, hit)
				} else if now.UnixMilli() <= until {
					remaining = append(remaining, hit)
				}
			}
			pending = remaining
			if len(updates) > 0 && !write(context.Background(), updates) {
				for _, hit := range updates {
					if now.UnixMilli() <= hit.HitMs+historyTradeRateWait.Milliseconds() {
						pending = append(pending, hit)
					}
				}
			}
		case <-ticker.C():
			write(context.Background(), nil)
		case <-ctx.Done():
			drain, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			for hits := range batches {
				if drain.Err() != nil {
					slog.Warn("scanner history: shutdown drain timed out")
					return
				}
				write(drain, hits)
			}
			return
		}
	}
}
