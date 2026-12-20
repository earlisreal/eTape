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

func TestStockPaperBookOnlySharesDepthAndArchivesForcedReset(t *testing.T) {
	ctx := t.Context()
	clk := clock.NewFake(time.Date(2026, 12, 18, 15, 0, 0, 0, time.UTC))
	db, err := store.Open(store.Options{Path: filepath.Join(t.TempDir(), "paper.db")})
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
	trades, _, _, err := db.PaperHistory(ctx, "paper", period, "", 0, false)
	if err != nil || len(trades) != 1 || !trades[0].ForcedReset {
		t.Fatalf("archived trades=%+v err=%v", trades, err)
	}
	_, archived, _, err := db.PaperHistory(ctx, "paper", period, trades[0].PaperCycle, 0, true)
	if err != nil || len(archived) != 4 || archived[0].Paper.Reason != "forced-reset" || archived[0].Qty != 50 {
		t.Fatalf("archived fills=%+v err=%v", archived, err)
	}
	markers, err := db.QueryFills(symbol, 0, clk.Now().UnixMilli()+1)
	if err != nil || len(markers) != 0 {
		t.Fatalf("active chart fills=%+v err=%v", markers, err)
	}
}

func TestStockPaperStopObservesCrossingBeforeDepthAndLatency(t *testing.T) {
	clk := clock.NewFake(time.Date(2026, 12, 18, 15, 0, 0, 0, time.UTC))
	db, err := store.Open(store.Options{Path: filepath.Join(t.TempDir(), "paper.db")})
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
	db, err := store.Open(store.Options{Path: filepath.Join(t.TempDir(), "paper.db")})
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
