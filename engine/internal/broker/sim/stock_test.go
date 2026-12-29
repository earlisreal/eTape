package sim_test

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/earlisreal/eTape/engine/internal/broker/sim"
	"github.com/earlisreal/eTape/engine/internal/clock"
	"github.com/earlisreal/eTape/engine/internal/exec"
	"github.com/earlisreal/eTape/engine/internal/feed"
	"github.com/earlisreal/eTape/engine/internal/store"
)

func TestStockPaperRestingFillSurvivesRestart(t *testing.T) {
	ctx := context.Background()
	clk := clock.NewFake(time.Date(2026, 12, 18, 15, 0, 0, 0, time.UTC))
	path := filepath.ToSlash(filepath.Join(t.TempDir(), "paper.db"))
	db, err := store.Open(store.Options{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	b, err := sim.OpenStock("paper", clk, 10_000, sim.Options{}, true, db)
	if err != nil {
		t.Fatal(err)
	}
	const symbol = "US.TEST"
	b.LiveBook(feed.Book{Symbol: symbol, Source: feed.SourceRef{ReceiptMs: clk.Now().UnixMilli()},
		Bids: []feed.BookLevel{{Price: 5, Volume: 500}}, Asks: []feed.BookLevel{{Price: 5.01, Volume: 500}}})
	_, err = b.SubmitOrder(ctx, exec.OrderRequest{Venue: "paper", ClientOrderID: "ET-test", Symbol: symbol,
		Side: exec.SideBuy, Type: exec.TypeLimit, Qty: 200, LimitPrice: 5})
	if err != nil {
		t.Fatal(err)
	}
	clk.Advance(time.Millisecond)
	b.LivePrint(feed.Tick{Symbol: symbol, Seq: 1, TsMs: clk.Now().UnixMilli(), RecvTsMs: clk.Now().UnixMilli(),
		Price: 5, Volume: 650, Dir: feed.Sell, Delivery: feed.DeliveryRealtime,
		Condition: feed.TradeConditionAutomaticMatch, LastEligible: true, VolumeEligible: true})
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = store.Open(store.Options{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	reopened, err := sim.OpenStock("paper", clk, 50_000, sim.Options{}, false, db)
	if err != nil {
		t.Fatal(err)
	}
	account, positions, working, err := reopened.Snapshot(ctx)
	if err != nil || account.AvailableCash != 9250 || len(positions) != 1 ||
		positions[0].Qty != 150 || positions[0].AvgPrice != 5 || len(working) != 0 {
		t.Fatalf("restored cash=%v, positions=%+v, working=%+v, err=%v", account.AvailableCash, positions, working, err)
	}
	fills, err := db.ExportFills(ctx, "paper", 0, clk.Now().UnixMilli()+1)
	if err != nil || len(fills) != 1 || fills[0].Qty != 150 {
		t.Fatalf("restored fills=%+v, err=%v", fills, err)
	}
}

func TestStockPaperCycleRealizedAcrossCloseAndRestart(t *testing.T) {
	for _, scenario := range []struct {
		name        string
		close       time.Time
		missedClose bool
		legacy      bool
		feedGap     bool
	}{
		{name: "regular close", close: time.Date(2026, 12, 18, 21, 0, 0, 0, time.UTC)},
		{name: "early close", close: time.Date(2026, 11, 27, 18, 0, 0, 0, time.UTC)},
		{name: "offline close", close: time.Date(2026, 12, 18, 21, 0, 0, 0, time.UTC), missedClose: true},
		{name: "feed gap at close", close: time.Date(2026, 12, 18, 21, 0, 0, 0, time.UTC), feedGap: true},
		{name: "legacy boundary print", close: time.Date(2026, 12, 18, 21, 0, 0, 0, time.UTC), legacy: true},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			clk := clock.NewFake(scenario.close.Add(-time.Minute))
			db, err := store.Open(store.Options{Path: filepath.ToSlash(filepath.Join(t.TempDir(), "paper.db"))})
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			const venue, symbol = "paper", "US.TEST"
			open := func() *sim.Stock {
				t.Helper()
				paper, err := sim.OpenStock(venue, clk, 10_000, sim.Options{}, false, db)
				if err != nil {
					t.Fatal(err)
				}
				return paper
			}
			paper := open()
			book := func(bid, ask float64, size int64) {
				paper.LiveBook(feed.Book{Symbol: symbol, Source: feed.SourceRef{ReceiptMs: clk.Now().UnixMilli()},
					Bids: []feed.BookLevel{{Price: bid, Volume: size}}, Asks: []feed.BookLevel{{Price: ask, Volume: 100}}})
			}
			mark := func(seq int64, price float64) {
				paper.LivePrint(feed.Tick{Symbol: symbol, Seq: seq, TsMs: clk.Now().UnixMilli(), RecvTsMs: clk.Now().UnixMilli(),
					Price: price, Delivery: feed.DeliveryRealtime, LastEligible: true})
			}
			account := func() exec.AccountSnapshot {
				t.Helper()
				acct, _, _, err := paper.Snapshot(t.Context())
				if err != nil {
					t.Fatal(err)
				}
				return acct
			}
			book(9.99, 10, 100)
			_, err = paper.SubmitOrder(t.Context(), exec.OrderRequest{Venue: venue, ClientOrderID: "buy", Symbol: symbol,
				Side: exec.SideBuy, Type: exec.TypeLimit, LimitPrice: 10, Qty: 100})
			if err != nil {
				t.Fatal(err)
			}
			mark(1, 12)
			if scenario.feedGap {
				paper.LiveGap()
			}
			clk.Advance(time.Minute)
			if scenario.missedClose {
				paper = open()
			}
			mark(2, 13)
			acct := account()
			unknownClose := scenario.missedClose || scenario.feedGap
			if acct.Paper.CycleStartMs != scenario.close.UnixMilli() || acct.Paper.CycleRealized != 0 || acct.Paper.RealizedUnknown ||
				acct.Paper.Unrealized != 300 || acct.DayPnLProvisional != unknownClose || (!unknownClose && acct.DayPnL != 100) {
				t.Fatalf("account after close: %+v, paper: %+v", acct, acct.Paper)
			}
			book(13, 13.01, 60)
			if err := paper.Flatten(t.Context()); !errors.Is(err, exec.ErrFlattenRejected) {
				t.Fatalf("partial flatten: %v", err)
			}
			if scenario.legacy {
				cp, err := db.LoadPaper(venue)
				if err != nil {
					t.Fatal(err)
				}
				cp.DayCycle = nil
				if _, err := db.CommitPaper(cp, nil); err != nil {
					t.Fatal(err)
				}
			}
			paper = open()
			acct = account()
			unknownRealized := unknownClose || scenario.legacy
			if acct.Paper.RealizedUnknown != unknownRealized || (!unknownRealized && acct.Paper.CycleRealized != 60) || acct.Paper.Realized != 180 {
				t.Fatalf("account after restart: %+v", acct.Paper)
			}
			book(13, 13.01, 100)
			if err := paper.Flatten(t.Context()); err != nil {
				t.Fatal(err)
			}
			acct = account()
			if acct.Paper.RealizedUnknown != unknownRealized || (!unknownRealized && acct.Paper.CycleRealized != 100) ||
				acct.Paper.Realized != 300 || acct.Paper.Unrealized != 0 {
				t.Fatalf("flat account: %+v", acct.Paper)
			}
			if err := paper.ResetBalance(t.Context(), 20_000); err != nil {
				t.Fatal(err)
			}
			paper = open()
			acct = account()
			if acct.Paper.CycleRealized != 0 || acct.Paper.RealizedUnknown || acct.DayPnL != 0 || acct.DayPnLProvisional {
				t.Fatalf("funded account: %+v, paper: %+v", acct, acct.Paper)
			}
		})
	}
}

func TestStockPaperBookOnlySharesDepthAndResetClearsHistory(t *testing.T) {
	ctx := t.Context()
	clk := clock.NewFake(time.Date(2026, 12, 18, 15, 0, 0, 0, time.UTC))
	db, err := store.Open(store.Options{Path: filepath.ToSlash(filepath.Join(t.TempDir(), "paper.db"))})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	paper, err := sim.OpenStock("paper", clk, 10_000, sim.Options{}, false, db)
	if err != nil {
		t.Fatal(err)
	}
	period := paper.PaperPeriodID()
	const symbol = "US.TEST"
	book := feed.Book{Symbol: symbol, Source: feed.SourceRef{ReceiptMs: clk.Now().UnixMilli()},
		Bids: []feed.BookLevel{{Price: 4.99, Volume: 50}},
		Asks: []feed.BookLevel{{Price: 5, Volume: 60}, {Price: 5.01, Volume: 40}}}
	paper.LiveBook(book)
	order := func(id string, qty, price float64) {
		t.Helper()
		_, err := paper.SubmitOrder(ctx, exec.OrderRequest{Venue: "paper", ClientOrderID: id, Symbol: symbol,
			Side: exec.SideBuy, Type: exec.TypeLimit, LimitPrice: price, Qty: qty})
		if err != nil {
			t.Fatal(err)
		}
	}
	order("ET-first", 100, 5.01)
	order("ET-second", 100, 5.01)
	order("ET-resting", 100, 4.99)
	clk.Advance(time.Millisecond)
	book.Source.ReceiptMs = clk.Now().UnixMilli()
	paper.LiveBook(book)
	paper.LivePrint(feed.Tick{Symbol: symbol, Seq: 1, TsMs: clk.Now().UnixMilli(), RecvTsMs: clk.Now().UnixMilli(),
		Price: 4.99, Volume: 500, Dir: feed.Sell, Delivery: feed.DeliveryRealtime,
		Condition: feed.TradeConditionAutomaticMatch, LastEligible: true, VolumeEligible: true})
	_, positions, orders, _ := paper.Snapshot(ctx)
	if len(positions) != 1 || positions[0].Qty != 100 || len(orders) != 2 {
		t.Fatalf("positions=%+v orders=%+v", positions, orders)
	}
	fills, err := db.ExportPaperFills(ctx, "paper", period, 0, clk.Now().UnixMilli()+1)
	if err != nil || len(fills) != 2 || fills[0].Qty != 60 || fills[1].Qty != 40 || fills[0].Paper.ID == fills[1].Paper.ID {
		t.Fatalf("opening executions=%+v err=%v", fills, err)
	}
	if err := paper.CancelAll(ctx, ""); err != nil {
		t.Fatal(err)
	}
	if err := paper.Flatten(ctx); !errors.Is(err, exec.ErrFlattenRejected) {
		t.Fatalf("flatten: %v", err)
	}
	_, positions, _, _ = paper.Snapshot(ctx)
	if len(positions) != 1 || positions[0].Qty != 50 {
		t.Fatalf("residual position=%+v", positions)
	}
	paper.LiveGap()
	if err := paper.ResetBalance(ctx, 20_000); err != nil {
		t.Fatal(err)
	}
	acct, positions, orders, _ := paper.Snapshot(ctx)
	if acct.Equity != 20_000 || acct.Paper.Total != 0 || acct.Paper.Period == period || len(positions) != 0 || len(orders) != 0 {
		t.Fatalf("reset account=%+v positions=%+v orders=%+v", acct, positions, orders)
	}
	trades, _, _, err := db.PaperHistory(ctx, "paper", period, 0, false)
	if err != nil || len(trades) != 0 {
		t.Fatalf("old trades=%+v err=%v", trades, err)
	}
	fills, err = db.ExportFills(ctx, "paper", 0, clk.Now().UnixMilli()+1)
	if err != nil || len(fills) != 0 {
		t.Fatalf("old fills=%+v err=%v", fills, err)
	}
	markers, err := db.QueryFills(symbol, 0, clk.Now().UnixMilli()+1)
	if err != nil || len(markers) != 0 {
		t.Fatalf("active chart fills=%+v err=%v", markers, err)
	}
}

func TestStockPaperResetRejectsStaleConfirmationAndQueuedExecution(t *testing.T) {
	clk := clock.NewFake(time.Date(2026, 12, 18, 15, 0, 0, 0, time.UTC))
	db, err := store.Open(store.Options{Path: filepath.ToSlash(filepath.Join(t.TempDir(), "paper.db"))})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	const venue = exec.VenueID("sim")
	paper, err := sim.OpenStock(venue, clk, 10000, sim.Options{}, false, db)
	if err != nil {
		t.Fatal(err)
	}
	core := exec.NewCore(exec.CoreConfig{
		Venues: []exec.VenueID{venue}, Brokers: map[exec.VenueID]exec.Broker{venue: paper},
		Store: db, Clock: clk, StartingBalance: map[exec.VenueID]float64{venue: 20000},
	})
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if err := core.Recover(ctx); err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = core.Run(ctx)
	}()
	defer func() { cancel(); <-done }()

	before := paper.PaperPeriodID()
	command := exec.ResetBalance{Venue: venue, Period: before}
	if ack := core.DoContext(ctx, command); !ack.Accepted {
		t.Fatalf("reset failed: %+v", ack)
	}
	if ack := core.DoContext(ctx, command); ack.Accepted {
		t.Fatalf("stale confirmation reset the new account: %+v", ack)
	}
	if ack := core.DoContext(ctx, exec.SubmitOrder{Venue: venue, PaperPeriod: before}); ack.Reason != "Simulator account changed. Review the order and retry." {
		t.Fatalf("stale order reached admission: %+v", ack)
	}
	core.PublishBrokerEvent(exec.PaperCommit{Venue: venue, Period: before, Events: []exec.BrokerEvent{
		exec.OrderRejected{V: venue, OID: "old-request", Ts: clk.Now().UnixMilli()},
	}})
	current, _, _, err := paper.Snapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	current.TsMs++
	core.PublishBrokerEvent(exec.BrokerAccount{Account: current})
	for {
		select {
		case update := <-core.Updates():
			if a, ok := update.(exec.AccountUpdate); ok && a.Account.TsMs == current.TsMs {
				events, err := db.ReadExecEventsSince(0)
				if err != nil || len(events) != 0 {
					t.Fatalf("late outcome restored journal rows: %+v, err=%v", events, err)
				}
				return
			}
		case <-ctx.Done():
			t.Fatal("core did not process the post-reset account update")
		}
	}
}

func TestStockPaperStopObservesCrossingBeforeDepthAndLatency(t *testing.T) {
	clk := clock.NewFake(time.Date(2026, 12, 18, 15, 0, 0, 0, time.UTC))
	db, err := store.Open(store.Options{Path: filepath.ToSlash(filepath.Join(t.TempDir(), "paper.db"))})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	paper, err := sim.OpenStock("paper", clk, 10_000, sim.Options{FillLatencyMs: 200}, true, db)
	if err != nil {
		t.Fatal(err)
	}
	const symbol = "US.TEST"
	submit := func(id string, deadline int64) {
		t.Helper()
		_, err := paper.SubmitOrder(t.Context(), exec.OrderRequest{Venue: "paper", ClientOrderID: id, Symbol: symbol,
			Side: exec.SideBuy, Type: exec.TypeStopLimit, StopPrice: 5, LimitPrice: 5.02, Qty: 10, PaperDeadline: deadline})
		if err != nil {
			t.Fatal(err)
		}
	}
	submit("ET-opener", 0)
	submit("ET-expired-child", clk.Now().UnixMilli()+150)
	clk.Advance(100 * time.Millisecond)
	paper.LivePrint(feed.Tick{Symbol: symbol, Price: 5.01, Seq: 1, TsMs: clk.Now().UnixMilli(), RecvTsMs: clk.Now().UnixMilli(),
		Delivery: feed.DeliveryRealtime, LastEligible: true})
	clk.Advance(150 * time.Millisecond)
	paper.LiveBook(feed.Book{Symbol: symbol, Source: feed.SourceRef{ReceiptMs: clk.Now().UnixMilli()},
		Bids: []feed.BookLevel{{Price: 4.99, Volume: 200}}, Asks: []feed.BookLevel{{Price: 5.01, Volume: 200}}})
	fills, err := db.ExportFills(t.Context(), "paper", 0, clk.Now().UnixMilli()+1)
	if err != nil || len(fills) != 1 || fills[0].Qty != 10 || fills[0].Price != 5.01 {
		t.Fatalf("fills=%+v err=%v", fills, err)
	}
}

func TestStockPaperDoesNotReuseDepthDisplacedByABetterPrice(t *testing.T) {
	clk := clock.NewFake(time.Date(2026, 12, 18, 15, 0, 0, 0, time.UTC))
	db, err := store.Open(store.Options{Path: filepath.ToSlash(filepath.Join(t.TempDir(), "paper.db"))})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	paper, err := sim.OpenStock("paper", clk, 10_000, sim.Options{}, false, db)
	if err != nil {
		t.Fatal(err)
	}
	const symbol = "US.TEST"
	book := func(price float64, size int64) {
		clk.Advance(time.Millisecond)
		paper.LiveBook(feed.Book{Symbol: symbol, Source: feed.SourceRef{ReceiptMs: clk.Now().UnixMilli()},
			Bids: []feed.BookLevel{{Price: 4.99, Volume: 200}}, Asks: []feed.BookLevel{{Price: price, Volume: size}}})
	}
	book(5.01, 20)
	_, err = paper.SubmitOrder(t.Context(), exec.OrderRequest{Venue: "paper", ClientOrderID: "ET-depth", Symbol: symbol,
		Side: exec.SideBuy, Type: exec.TypeLimit, LimitPrice: 5.01, Qty: 100})
	if err != nil {
		t.Fatal(err)
	}
	book(5.00, 10)
	book(5.01, 20)
	_, positions, orders, _ := paper.Snapshot(t.Context())
	if len(positions) != 1 || positions[0].Qty != 30 || len(orders) != 1 || orders[0].LeavesQty != 70 {
		t.Fatalf("positions=%+v orders=%+v", positions, orders)
	}
	book(5.01, 40)
	_, positions, _, _ = paper.Snapshot(t.Context())
	if len(positions) != 1 || positions[0].Qty != 50 {
		t.Fatalf("positions after replenishment=%+v", positions)
	}
}
