package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/earlisreal/eTape/engine/internal/clock"
	"github.com/earlisreal/eTape/engine/internal/feed"
	"github.com/earlisreal/eTape/engine/internal/md"
	"github.com/earlisreal/eTape/engine/internal/session"
	"github.com/earlisreal/eTape/engine/internal/uihub"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
)

type openingFrame struct {
	Kind    string
	Topic   wsmsg.Topic
	CorrID  string
	Payload json.RawMessage
}

func TestOpeningBurstDelivery(t *testing.T) {
	if testing.Short() {
		t.Skip("three-client opening workload")
	}
	const symbols, rounds, printsPerBatch = 13, 48, 24
	const perSymbol = rounds*printsPerBatch + 1
	const total = symbols * perSymbol
	open := time.Date(2026, 12, 18, 14, 30, 0, 0, time.UTC)
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	var workers sync.WaitGroup
	core := md.New(md.Config{ExecutionData: true, Clock: clock.NewFake(open)})
	hub, server := uihub.New(clock.System{}, uihub.Config{
		MD: time.Second / 30, Account: time.Second, Position: time.Second, Buf: 4096,
		TapeCap: 200, OutBuf: 4096,
	}, nil, nil, core, nil, nil, nil, nil)
	httpServer := httptest.NewServer(server.Handler())
	defer func() {
		cancel()
		httpServer.Close()
		workers.Wait()
		server.Wait()
	}()
	workers.Go(func() { _ = hub.Run(ctx) })
	workers.Go(func() { _ = core.Run(ctx) })
	workers.Go(func() { forwardMD(ctx, core, nil, hub, nil, nil) })
	workers.Go(func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-core.EligiblePrints():
			case <-core.ExecutionEvents():
			}
		}
	})
	symbol := func(i int) string { return fmt.Sprintf("US.FIX%c", 'A'+i) }
	_, chartStart, _ := session.StockChartDay(open)
	for i := range symbols {
		sym := symbol(i)
		history := func(size int, span time.Duration) []feed.Bar {
			bars := make([]feed.Bar, size)
			for j := range bars {
				bars[j] = feed.Bar{Symbol: sym, BucketMs: open.Add(-time.Duration(size-j) * span).UnixMilli(),
					O: 100, H: 100, L: 100, C: 100, Volume: 1000}
			}
			return bars
		}
		core.SeedChartHistory(sym, nil, history(1800, time.Minute), history(1200, 10*time.Second))
	}

	clients := make([]*websocket.Conn, 3)
	study := make([]string, len(clients))
	for i := range clients {
		conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(httpServer.URL, "http")+"/ws", nil)
		if err != nil {
			t.Fatal(err)
		}
		clients[i] = conn
		defer func() { _ = conn.CloseNow() }()
		conn.SetReadLimit(16 << 20)
		for _, topic := range []wsmsg.Topic{wsmsg.TopicTape, wsmsg.TopicBars, wsmsg.TopicBook, wsmsg.TopicIndicator, wsmsg.TopicSysEvents} {
			if err := wsjson.Write(ctx, conn, wsmsg.SubscribeMsg{Kind: "subscribe", Topic: topic}); err != nil {
				t.Fatal(err)
			}
		}
		study[i] = symbol(6 * i)
		if err := core.MergeSecondHistory(ctx, study[i], chartStart.UnixMilli(), nil, true); err != nil {
			t.Fatal(err)
		}
		args, err := json.Marshal(map[string]string{"instanceId": "study", "symbol": study[i], "timeframe": "1m", "type": "VWAP"})
		if err != nil {
			t.Fatal(err)
		}
		if err := wsjson.Write(ctx, conn, wsmsg.CommandMsg{Kind: "command", CorrID: "vwap", Name: "SubscribeIndicator", Args: args}); err != nil {
			t.Fatal(err)
		}
		for {
			var frame openingFrame
			if err := wsjson.Read(ctx, conn, &frame); err != nil {
				t.Fatalf("subscribe client %d: %v", i, err)
			}
			if frame.Topic == wsmsg.TopicSysEvents && frame.Kind == "delta" {
				var event wsmsg.SysEvent
				if err := json.Unmarshal(frame.Payload, &event); err != nil {
					t.Fatal(err)
				}
				if event.Kind == "indicator-ready" && event.Detail == "study" {
					break
				}
			}
		}
	}

	results := make(chan error, len(clients))
	// The third client starts reading 250 ms later while the others drain continuously.
	for i, conn := range clients {
		workers.Go(func() {
			if i == 2 {
				select {
				case <-time.After(250 * time.Millisecond):
				case <-ctx.Done():
					results <- ctx.Err()
					return
				}
			}
			results <- readOpeningBurst(ctx, conn, study[i], open, total, perSymbol)
		})
	}

	started := time.Now()
	peak := 0
	for round := range rounds {
		for i := range symbols {
			sym := symbol(i)
			if round%4 == 0 {
				ts := open.Add(time.Duration(round) * 100 * time.Millisecond)
				core.FeedContext(ctx, feed.BookEvent{Book: feed.Book{Symbol: sym, TsMs: ts.UnixMilli(),
					Bids: []feed.BookLevel{{Price: 99.99, Volume: 100}}, Asks: []feed.BookLevel{{Price: 100.01, Volume: 100}}}})
				core.FeedContext(ctx, feed.Bars1mEvent{Bars: []feed.Bar{{Symbol: sym, BucketMs: open.UnixMilli(),
					O: 100, H: 102, L: 100, C: 101, Volume: 1000}}})
			}
			ticks := make([]feed.Tick, printsPerBatch)
			for j := range ticks {
				seq := int64(round*printsPerBatch + j + 1)
				ticks[j] = feed.Tick{Symbol: sym, Seq: seq, TsMs: open.UnixMilli() + seq, Price: 100 + float64(seq)/1000,
					Volume: 100, Type: feed.TransactionRegular, Condition: feed.TradeConditionAutomaticMatch}
			}
			core.FeedContext(ctx, feed.TicksEvent{Ticks: ticks})
		}
		peak = max(peak, len(core.Updates()))
	}
	next := open.Add(time.Minute).UnixMilli()
	for i := range symbols {
		sym := symbol(i)
		core.FeedContext(ctx, feed.Bars1mEvent{Bars: []feed.Bar{{Symbol: sym, BucketMs: next,
			O: 102, H: 102, L: 102, C: 102, Volume: 1000}}})
		core.FeedContext(ctx, feed.TicksEvent{Ticks: []feed.Tick{{Symbol: sym, Seq: perSymbol, TsMs: next,
			Price: 100 + float64(perSymbol)/1000, Volume: 100, Type: feed.TransactionRegular,
			Condition: feed.TradeConditionAutomaticMatch}}})
	}
	t.Logf("submitted %d prints in %s, sampled outgoing queue peak %d", total, time.Since(started).Round(time.Millisecond), peak)
	for range clients {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	drops := core.DropStats()
	t.Logf("three clients completed in %s, core drops %+v", time.Since(started).Round(time.Millisecond), drops)
	if drops.Total() != 0 {
		t.Errorf("market data dropped during opening workload: %+v", drops)
	}
}

func readOpeningBurst(ctx context.Context, conn *websocket.Conn, symbol string, open time.Time, total, perSymbol int) error {
	// 570 same-day history minutes at 100 followed by 101 and 102, each
	// with 1,000 shares. Midnight ET is the existing VWAP reset.
	const expectedVWAP = 100 + 3.0/572
	seen := make(map[string]int)
	received := 0
	opening := make(map[string]wsmsg.Bar)
	afterOpen := make(map[string]wsmsg.Bar)
	openBucket := open.Format("2006-01-02T15:04:05.000Z")
	nextBucket := open.Add(time.Minute).Format("2006-01-02T15:04:05.000Z")
	book := false
	var vwap float64
	for received < total || !book || math.Abs(vwap-expectedVWAP) > 1e-9 ||
		opening["1s"].V != 99_900 || opening["1s"].InProgress || afterOpen["1s"].V != 100 ||
		opening["10s"].V != float64((perSymbol-1)*100) || opening["10s"].InProgress ||
		opening["1m"].V != 1000 || opening["1m"].InProgress ||
		afterOpen["10s"].V != 100 || afterOpen["1m"].C != 102 {
		var frame openingFrame
		if err := wsjson.Read(ctx, conn, &frame); err != nil {
			return fmt.Errorf("%s received %d/%d prints, book=%t, opening=%v, next=%v, VWAP=%v: %w",
				symbol, received, total, book, opening, afterOpen, vwap, err)
		}
		if frame.Kind != "delta" {
			continue
		}
		switch frame.Topic {
		case wsmsg.TopicTape:
			var ticks []wsmsg.Tick
			if err := json.Unmarshal(frame.Payload, &ticks); err != nil {
				return err
			}
			for _, tick := range ticks {
				seen[tick.Symbol]++
				received++
				want := 100 + float64(seen[tick.Symbol])/1000
				if math.Abs(tick.Price-want) > 1e-8 || seen[tick.Symbol] > perSymbol {
					return fmt.Errorf("out of order or missing %s print %d, price %.3f, want %.3f", tick.Symbol, seen[tick.Symbol], tick.Price, want)
				}
			}
		case wsmsg.TopicBars:
			var bar wsmsg.Bar
			if err := json.Unmarshal(frame.Payload, &bar); err != nil {
				return err
			}
			if bar.Symbol == symbol && bar.BucketStart == openBucket {
				opening[bar.Timeframe] = bar
			}
			if bar.Symbol == symbol && bar.BucketStart == nextBucket {
				afterOpen[bar.Timeframe] = bar
			}
		case wsmsg.TopicBook:
			var value wsmsg.Book
			if err := json.Unmarshal(frame.Payload, &value); err != nil {
				return err
			}
			book = book || value.Symbol == symbol
		case wsmsg.TopicIndicator:
			var point wsmsg.IndicatorPoint
			if err := json.Unmarshal(frame.Payload, &point); err != nil {
				return err
			}
			vwap = point.Value
		}
	}
	bar := opening["10s"]
	wantClose := 100 + float64(perSymbol-1)/1000
	if bar.O != 100.001 || bar.L != bar.O || math.Abs(bar.C-wantClose) > 1e-9 || bar.H != bar.C {
		return fmt.Errorf("%s unexpected opening 10-second candle %+v", symbol, bar)
	}
	return nil
}
