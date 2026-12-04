package opend

import (
	"context"
	"errors"
	"fmt"
	"net"
	"sync"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/earlisreal/eTape/engine/internal/clock"
	"github.com/earlisreal/eTape/engine/internal/feed"
	"github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotcommon"
	"github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotgetkl"
	"github.com/earlisreal/eTape/engine/internal/feed/opend/pb/qotupdateticker"
)

// nextEvent pulls one event or fails the test on timeout.
func nextEvent(t *testing.T, ch <-chan feed.Event) feed.Event {
	t.Helper()
	select {
	case ev := <-ch:
		return ev
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for feed event")
		return nil
	}
}

func TestTradeRateCoverageSkipsBusyFeed(t *testing.T) {
	f := NewOpenDFeed(nil, FeedOptions{})
	f.mu.Lock()
	defer f.mu.Unlock()
	if coverage := f.TradeRateCoverage(); coverage != nil {
		t.Fatalf("busy feed returned a coverage snapshot: %v", coverage)
	}
}

func TestHistoryQuotaRefreshBlocksNewHistorySpending(t *testing.T) {
	f := NewOpenDFeed(nil, FeedOptions{})
	if err := f.BeginHistoryQuotaRefresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	_, err := f.HistoryBars(ctx, "US.AAPL", feed.Res1m, time.Unix(0, 0), time.Unix(1, 0))
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("HistoryBars while quota refresh held = %v, want deadline", err)
	}
	f.SetHistoryQuota(10, time.Now()) // observer is safe while the refresh owns the gate
	f.EndHistoryQuotaRefresh()
	if f.historyRemain != 10 || f.historySpent != 0 {
		t.Fatalf("history quota after refresh = remain %d spent %d", f.historyRemain, f.historySpent)
	}
}

func TestEnsureSubscribesAndSeeds(t *testing.T) {
	m := newMockOpenD(t)
	m.setData("US.AAPL", &qotData{
		bars1m: []*qotcommon.KLine{kl(1782146460, 309.1, 1000)},
		ticks: []*qotcommon.Ticker{{
			Time:     proto.String("2026-07-05 09:30:00"),
			Sequence: proto.Int64(1), Timestamp: proto.Float64(1782146400.5),
			Price: proto.Float64(309), Volume: proto.Int64(100), Turnover: proto.Float64(30900),
			Dir: proto.Int32(int32(qotcommon.TickerDirection_TickerDirection_Bid)),
		}},
	})
	cli := liveClient(t, m)
	f := NewOpenDFeed(cli, FeedOptions{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = f.Run(ctx) }()

	f.Ensure(testBarDemand("w", "US.AAPL"))

	// Independent caches may finish in either order.
	var barsSeeded, ticksSeeded bool
	for range 2 {
		switch ev := nextEvent(t, f.Events()).(type) {
		case feed.Bars1mEvent:
			barsSeeded = ev.Seed && len(ev.Bars) == 1
		case feed.TicksEvent:
			ticksSeeded = ev.Seed && len(ev.Ticks) == 1 && ev.Ticks[0].Seq == 1
		default:
			t.Fatalf("unexpected seed event: %#v", ev)
		}
	}
	if !barsSeeded || !ticksSeeded {
		t.Fatalf("missing cache seed: bars=%v ticks=%v", barsSeeded, ticksSeeded)
	}

	// A live push now flows through as a non-seed event.
	m.pushToAll(ProtoQotUpdateTicker, 1517, &qotupdateticker.Response{
		RetType: proto.Int32(0),
		S2C: &qotupdateticker.S2C{
			Security: sec(11, "AAPL"),
			TickerList: []*qotcommon.Ticker{{
				Time:     proto.String("2026-07-05 09:30:01"),
				Sequence: proto.Int64(2), Timestamp: proto.Float64(1782146401.0),
				Price: proto.Float64(309.05), Volume: proto.Int64(50), Turnover: proto.Float64(15452.5),
				Dir: proto.Int32(int32(qotcommon.TickerDirection_TickerDirection_Ask)),
			}},
		},
	})
	if ev, ok := nextEvent(t, f.Events()).(feed.TicksEvent); !ok || ev.Seed || ev.Ticks[0].Seq != 2 {
		t.Fatalf("push event = %#v, want live TicksEvent seq=2", ev)
	}
}

func TestEnsureSeedsOnlyAfterSubscriptionAck(t *testing.T) {
	for _, background := range []bool{false, true} {
		t.Run(fmt.Sprint(background), func(t *testing.T) {
			m := newMockOpenD(t)
			m.setData("US.AAPL", &qotData{
				bars1m: []*qotcommon.KLine{kl(1782146460, 309.1, 1000)},
				ticks: []*qotcommon.Ticker{{Time: proto.String("2026-07-05 09:30:00"), Sequence: proto.Int64(1),
					Timestamp: proto.Float64(1782146400), Price: proto.Float64(309), Volume: proto.Int64(100),
					Turnover: proto.Float64(30900), Dir: proto.Int32(1)}},
			})
			reads := make(chan uint32, 10)
			m.handler = func(mm *mockOpenD, conn net.Conn, frame Frame) {
				if frame.ProtoID == ProtoQotGetKL || frame.ProtoID == ProtoQotGetTicker {
					reads <- frame.ProtoID
				}
				mm.defaultHandler(mm, conn, frame)
			}
			f := NewOpenDFeed(liveClient(t, m), FeedOptions{})
			release := make(chan struct{})
			var once sync.Once
			unblock := func() { once.Do(func() { close(release) }) }
			f.sub.rpc = &fakeRPC{entered: make(chan struct{}, 1), release: release}
			ctx, cancel := context.WithCancel(context.Background())
			workerDone, passDone := make(chan struct{}), make(chan struct{})
			queue := f.foregroundSeedq
			if background {
				queue = f.backgroundSeedq
			}
			go func() { f.seedWorker(ctx, queue); close(workerDone) }()
			f.Ensure(feed.Demand{ID: "chart", Symbol: "US.AAPL", Subs: []feed.SubType{feed.SubKL1m, feed.SubTicker}, BackgroundSeed: background})
			go func() { f.sub.pass(ctx); close(passDone) }()
			t.Cleanup(func() { unblock(); cancel(); <-passDone; <-workerDone })
			<-f.sub.rpc.(*fakeRPC).entered
			select {
			case protoID := <-reads:
				t.Fatalf("cache read %d preceded subscription acknowledgement", protoID)
			case <-time.After(1500 * time.Millisecond):
			}
			unblock()
			<-passDone
			for range 2 {
				switch ev := nextEvent(t, f.Events()).(type) {
				case feed.Bars1mEvent:
					if !ev.Seed || len(ev.Bars) != 1 {
						t.Fatalf("candle seed = %#v", ev)
					}
				case feed.TicksEvent:
					if !ev.Seed || len(ev.Ticks) != 1 {
						t.Fatalf("ticker seed = %#v", ev)
					}
				default:
					t.Fatalf("unexpected seed = %#v", ev)
				}
			}
		})
	}
}

func TestTickerSeedPrecedesPushArrivingDuringGetTicker(t *testing.T) {
	m := newMockOpenD(t)
	m.setData("US.AAPL", &qotData{ticks: []*qotcommon.Ticker{{
		Time: proto.String("2026-07-05 09:30:00"), Sequence: proto.Int64(1),
		Timestamp: proto.Float64(1782146400), Price: proto.Float64(309), Volume: proto.Int64(100),
		Turnover: proto.Float64(30900), Dir: proto.Int32(int32(qotcommon.TickerDirection_TickerDirection_Bid)),
	}}})
	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	m.handler = func(mm *mockOpenD, conn net.Conn, frame Frame) {
		if frame.ProtoID == ProtoQotGetTicker {
			once.Do(func() { close(started) })
			<-release
		}
		mm.defaultHandler(mm, conn, frame)
	}
	f := NewOpenDFeed(liveClient(t, m), FeedOptions{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = f.Run(ctx) }()
	f.Ensure(feed.Demand{ID: "d", Symbol: "US.AAPL", Subs: []feed.SubType{feed.SubTicker}})
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("Qot_GetTicker did not start")
	}
	m.pushToAll(ProtoQotUpdateTicker, 1517, &qotupdateticker.Response{
		RetType: proto.Int32(0), S2C: &qotupdateticker.S2C{Security: sec(11, "AAPL"),
			TickerList: []*qotcommon.Ticker{{
				Time: proto.String("2026-07-05 09:30:01"), Sequence: proto.Int64(2),
				Timestamp: proto.Float64(1782146401), Price: proto.Float64(310), Volume: proto.Int64(1),
				Turnover: proto.Float64(310), Dir: proto.Int32(int32(qotcommon.TickerDirection_TickerDirection_Ask)),
			}}},
	})
	select {
	case ev := <-f.Events():
		t.Fatalf("live push overtook blocked seed: %#v", ev)
	case <-time.After(20 * time.Millisecond):
	}
	close(release)
	seed, ok := nextEvent(t, f.Events()).(feed.TicksEvent)
	if !ok || !seed.Seed || seed.Ticks[0].Seq != 1 {
		t.Fatalf("first event = %#v, want seed seq=1", seed)
	}
	live, ok := nextEvent(t, f.Events()).(feed.TicksEvent)
	if !ok || live.Seed || live.Ticks[0].Seq != 2 {
		t.Fatalf("second event = %#v, want live seq=2", live)
	}
}

func TestSlowCandleSeedDoesNotDelayBookOrTape(t *testing.T) {
	m := newMockOpenD(t)
	m.setData("US.AAPL", &qotData{
		bids: []*qotcommon.OrderBook{{Price: proto.Float64(100), Volume: proto.Int64(10), OrederCount: proto.Int32(1)}},
		ticks: []*qotcommon.Ticker{{Time: proto.String("2026-07-05 09:30:00"), Sequence: proto.Int64(1),
			Timestamp: proto.Float64(1782146400), Price: proto.Float64(100), Volume: proto.Int64(1), Turnover: proto.Float64(100), Dir: proto.Int32(1)}},
	})
	m.handler = func(mm *mockOpenD, conn net.Conn, frame Frame) {
		if frame.ProtoID != ProtoQotGetKL { // Leave the candle reply pending, while serving other caches.
			mm.defaultHandler(mm, conn, frame)
		}
	}
	f := NewOpenDFeed(liveClient(t, m), FeedOptions{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() {
		defer close(done)
		f.seed(ctx, seedJob{symbol: "US.AAPL", subs: []feed.SubType{feed.SubKL1m, feed.SubBook, feed.SubTicker}})
	}()
	defer func() { cancel(); <-done }()
	book, tape := false, false
	timer := time.NewTimer(500 * time.Millisecond)
	defer timer.Stop()
	for !book || !tape {
		select {
		case ev := <-f.Events():
			switch ev.(type) {
			case feed.BookEvent:
				book = true
			case feed.TicksEvent:
				tape = true
			}
		case <-timer.C:
			m.mu.Lock()
			var requests []uint32
			for _, request := range m.requests {
				requests = append(requests, request.ProtoID)
			}
			m.mu.Unlock()
			t.Logf("provider requests: %v", requests)
			t.Fatalf("pending candles blocked independent caches: book=%v tape=%v", book, tape)
		}
	}
}

// TestSeedRetriesTransientGetKLFailure covers cache propagation after the
// subscription ack. The mock fails the first Qot_GetKL, then succeeds; seed
// must retry and still emit the seeded Bars1mEvent.
//
// The retry sleeps via clk.After, and that call happens inside the
// seedWorker goroutine at some point after Ensure returns — the test
// goroutine cannot know exactly when. A single upfront clk.Advance races
// that registration (mirrors internal/broker/netx/ratelimit_test.go's
// TestTokenBucket_TakeBlocksThenSucceeds), so instead this polls: a tiny real
// sleep to give the retry goroutine a scheduling point, then a small fake
// advance, repeated until the seeded event lands.
func TestSeedRetriesTransientGetKLFailure(t *testing.T) {
	m := newMockOpenD(t)
	m.setData("US.AAPL", &qotData{bars1m: []*qotcommon.KLine{kl(1782146460, 309.1, 1000)}})

	var mu sync.Mutex
	klCalls := 0
	m.handler = func(mm *mockOpenD, conn net.Conn, f Frame) {
		if f.ProtoID == ProtoQotGetKL {
			mu.Lock()
			klCalls++
			first := klCalls == 1
			mu.Unlock()
			if first {
				mm.reply(conn, f, &qotgetkl.Response{
					RetType: proto.Int32(-1),
					RetMsg:  proto.String("Before calling the Get Real-time Candlestick interface, please subscribe to KL_1Min data first."),
				})
				return
			}
		}
		mm.defaultHandler(mm, conn, f)
	}

	cli := liveClient(t, m)
	clk := clock.NewFake(time.Unix(1_782_000_000, 0))
	f := NewOpenDFeed(cli, FeedOptions{Clock: clk})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = f.Run(ctx) }()

	f.Ensure(feed.Demand{ID: "d", Symbol: "US.AAPL", Subs: []feed.SubType{feed.SubKL1m}})

	const (
		maxIterations = 500
		stepAdvance   = 10 * time.Millisecond
	)
	var ev feed.Event
	for i := 0; i < maxIterations; i++ {
		time.Sleep(time.Millisecond) // real preemption point for the seedWorker goroutine
		clk.Advance(stepAdvance)
		select {
		case ev = <-f.Events():
		default:
			continue
		}
		break
	}
	if ev == nil {
		t.Fatalf("no seed event after %d poll iterations (%v of virtual time advanced)", maxIterations, maxIterations*stepAdvance)
	}
	bars, ok := ev.(feed.Bars1mEvent)
	if !ok || !bars.Seed || len(bars.Bars) != 1 {
		t.Fatalf("event = %#v, want seed Bars1mEvent after retry", ev)
	}
	mu.Lock()
	n := klCalls
	mu.Unlock()
	if n < 2 {
		t.Fatalf("Qot_GetKL calls = %d, want >= 2 (must retry after the first failure)", n)
	}
}

func TestReconnectResubscribesReseedsAndEmitsResynced(t *testing.T) {
	m := newMockOpenD(t)
	m.setData("US.AAPL", &qotData{bars1m: []*qotcommon.KLine{kl(1782146460, 309.1, 1000)}})
	cli := liveClient(t, m)
	f := NewOpenDFeed(cli, FeedOptions{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = f.Run(ctx) }()

	f.Ensure(feed.Demand{ID: "d", Symbol: "US.AAPL", Subs: []feed.SubType{feed.SubKL1m}})
	nextEvent(t, f.Events()) // initial seed
	waitForQotSubs(t, m, 1)

	subsBefore := countQotSubs(m)
	m.dropAllConns() // sever: client reconnects via backoff

	// Expect, in order: ConnDown, ConnUp, seed Bars1m (reseed), Resynced.
	var seen []string
	for len(seen) < 4 {
		switch ev := nextEvent(t, f.Events()).(type) {
		case feed.ConnDownEvent:
			seen = append(seen, "down")
		case feed.ConnUpEvent:
			seen = append(seen, "up")
		case feed.Bars1mEvent:
			if !ev.Seed {
				continue
			}
			seen = append(seen, "seed")
		case feed.ResyncedEvent:
			seen = append(seen, "resynced")
		}
	}
	want := []string{"down", "up", "seed", "resynced"}
	for i := range want {
		if seen[i] != want[i] {
			t.Fatalf("event order = %v, want %v", seen, want)
		}
	}
	if countQotSubs(m) <= subsBefore {
		t.Fatal("no re-subscribe Qot_Sub after reconnect")
	}
}

func TestInitialConnectionFailureEmitsDownOnce(t *testing.T) {
	cli := New(Options{
		Addr: "127.0.0.1:0", Clock: clock.System{},
		DialTimeout: 50 * time.Millisecond, ReconnectMin: time.Millisecond, ReconnectMax: time.Millisecond,
	})
	f := NewOpenDFeed(cli, FeedOptions{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = cli.Run(ctx) }()
	go func() { _ = f.Run(ctx) }()

	select {
	case ev := <-f.Events():
		if _, ok := ev.(feed.ConnDownEvent); !ok {
			t.Fatalf("first event = %#v, want ConnDownEvent", ev)
		}
	case <-time.After(time.Second):
		t.Fatal("no ConnDownEvent after initial OpenD connection failure")
	}

	select {
	case ev := <-f.Events():
		t.Fatalf("duplicate event during the same outage: %#v", ev)
	case <-time.After(100 * time.Millisecond):
	}
}

func countQotSubs(m *mockOpenD) int {
	n := 0
	for _, f := range m.snapshotRequests() {
		if f.ProtoID == ProtoQotSub {
			n++
		}
	}
	return n
}

func waitForQotSubs(t *testing.T, m *mockOpenD, want int) {
	t.Helper()
	deadline := time.After(time.Second)
	for countQotSubs(m) < want {
		select {
		case <-deadline:
			t.Fatalf("timed out waiting for %d Qot_Sub requests", want)
		case <-time.After(time.Millisecond):
		}
	}
}

func TestHistoryBarsQuotaGuard(t *testing.T) {
	m := newMockOpenD(t)
	m.setData("US.NEW", &qotData{bars1m: []*qotcommon.KLine{kl(1782146460, 1, 1)}})
	m.quotaRemain = 0 // make the mock report an exhausted quota
	cli := liveClient(t, m)
	f := NewOpenDFeed(cli, FeedOptions{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = f.Run(ctx) }()

	_, err := f.HistoryBars(ctx, "US.NEW", feed.Res1m, time.UnixMilli(0), time.UnixMilli(1))
	if !errors.Is(err, ErrHistoryQuotaExhausted) {
		t.Fatalf("err = %v, want ErrHistoryQuotaExhausted", err)
	}
}

// TestHistoryBarsCoalescesConcurrentSameSymbol guards against a real
// double-quota-spend bug: deep backfill can now be triggered by two
// independent producers racing on the same symbol (scanner-pool admission
// and a UI chart-open demand, see uihub.Hub.handleEnsureDemand). Since the
// fetched-dedup map is only updated *after* a fetch completes, two calls
// that both arrive before either finishes would, without coalescing, each
// pass the quota-exhaustion guard and each spend a real history-quota slot
// for what should be one fetch.
func TestHistoryBarsCoalescesConcurrentSameSymbol(t *testing.T) {
	m := newMockOpenD(t)
	m.setData("US.AAPL", &qotData{bars1m: []*qotcommon.KLine{kl(1782146460, 309.1, 1000)}})
	var delayFirstHistory sync.Once
	m.handler = func(mm *mockOpenD, conn net.Conn, frame Frame) {
		if frame.ProtoID == ProtoQotRequestHistoryKL {
			delayFirstHistory.Do(func() { time.Sleep(20 * time.Millisecond) })
		}
		mm.defaultHandler(mm, conn, frame)
	}
	cli := liveClient(t, m)
	f := NewOpenDFeed(cli, FeedOptions{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = f.Run(ctx) }()

	const n = 5
	var wg sync.WaitGroup
	errs := make([]error, n)
	bars := make([][]feed.Bar, n)
	wg.Add(n)
	for i := 0; i < n; i++ {
		go func(i int) {
			defer wg.Done()
			bars[i], errs[i] = f.HistoryBars(ctx, "US.AAPL", feed.ResDay, time.UnixMilli(0), time.UnixMilli(1))
		}(i)
	}
	wg.Wait()

	for i, err := range errs {
		if err != nil {
			t.Fatalf("call %d: %v", i, err)
		}
		if len(bars[i]) != 1 {
			t.Fatalf("call %d: got %d bars, want 1", i, len(bars[i]))
		}
	}
	var histReqs int
	for _, fr := range m.snapshotRequests() {
		if fr.ProtoID == ProtoQotRequestHistoryKL {
			histReqs++
		}
	}
	if histReqs != 1 {
		t.Fatalf("history requests sent = %d, want 1 (concurrent same-symbol calls must coalesce)", histReqs)
	}
}

// TestEnsureDoesNotBlockWhenSeedQueueFull covers the seed-queue backpressure
// path in Ensure: the enqueue is a non-blocking select, so a full queue must
// never make Ensure (and therefore the caller) block on I/O — it logs and
// drops instead, trusting the next resync to catch the symbol up.
func TestEnsureDoesNotBlockWhenSeedQueueFull(t *testing.T) {
	m := newMockOpenD(t)
	cli := liveClient(t, m)
	f := NewOpenDFeed(cli, FeedOptions{})
	f.sub.Ensure(testBarDemand("w", "US.AAPL"))
	f.sub.pass(context.Background())
	<-f.foregroundSeedq
	// Fill the seed queue to capacity without a seed worker draining it
	// (Run is deliberately not started), then confirm Ensure still returns.
	for i := 0; i < cap(f.foregroundSeedq); i++ {
		f.foregroundSeedq <- seedJob{symbol: "US.FILL"}
	}

	done := make(chan struct{})
	go func() {
		f.Ensure(testBarDemand("w", "US.AAPL"))
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(1 * time.Second):
		t.Fatal("Ensure blocked when the seed queue was full")
	}
}

func TestEnsureDoesNotBlockWhenBackgroundSeedQueueFull(t *testing.T) {
	m := newMockOpenD(t)
	f := NewOpenDFeed(liveClient(t, m), FeedOptions{})
	d := testBarDemand("scan:AAPL", "US.AAPL")
	d.BackgroundSeed = true
	f.sub.Ensure(d)
	f.sub.pass(context.Background())
	<-f.backgroundSeedq
	for i := 0; i < cap(f.backgroundSeedq); i++ {
		f.backgroundSeedq <- seedJob{symbol: "US.FILL", background: true}
	}
	done := make(chan struct{})
	go func() {
		f.Ensure(d)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("Ensure blocked when the background seed queue was full")
	}
}

func TestEnsureSkipsEmptyInterestSeed(t *testing.T) {
	m := newMockOpenD(t)
	f := NewOpenDFeed(liveClient(t, m), FeedOptions{})
	f.Ensure(feed.Demand{ID: "interest", Symbol: "US.AAPL"})
	if len(f.foregroundSeedq) != 0 || len(f.backgroundSeedq) != 0 {
		t.Fatal("interest-only demand enqueued an empty seed job")
	}
}

func TestEnsureSeedsWhenQuotaAdmitsPendingDemand(t *testing.T) {
	f := NewOpenDFeed(nil, FeedOptions{RequireQuota: true})
	f.sub.rpc = &fakeRPC{}
	d := testBarDemand("chart", "US.AAPL")
	f.Ensure(d)
	f.sub.pass(context.Background())
	if len(f.foregroundSeedq) != 0 {
		t.Fatal("quota-starved demand occupied the seed queue")
	}
	f.SetSubscriptionQuota(10, f.clk.Now())
	f.sub.pass(context.Background())
	select {
	case job := <-f.foregroundSeedq:
		if job.symbol != d.Symbol || len(job.subs) != len(d.Subs) || job.background {
			t.Fatalf("admitted seed = %#v", job)
		}
	default:
		t.Fatal("admitted demand never queued its seed")
	}
}

func TestAdmittedSeedWaitsForQueueSpace(t *testing.T) {
	f := NewOpenDFeed(nil, FeedOptions{})
	f.sub.rpc = &fakeRPC{}
	for range cap(f.foregroundSeedq) {
		f.foregroundSeedq <- seedJob{symbol: "US.FILL"}
	}
	f.Ensure(testBarDemand("chart", "US.AAPL"))
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	done := make(chan struct{})
	go func() { f.sub.pass(ctx); close(done) }()
	if err := f.sub.WaitActive(ctx, subKey{Symbol: "US.AAPL", Sub: feed.SubTicker}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
		t.Fatal("admitted seed was dropped instead of waiting for queue space")
	case <-time.After(20 * time.Millisecond):
	}
	<-f.foregroundSeedq
	<-done
	found := false
	for range len(f.foregroundSeedq) {
		found = (<-f.foregroundSeedq).symbol == "US.AAPL" || found
	}
	if !found {
		t.Fatal("admitted seed was dropped after queue space became available")
	}
}

func TestSeedClaimsDeduplicateBurstBySubtype(t *testing.T) {
	m := newMockOpenD(t)
	f := NewOpenDFeed(liveClient(t, m), FeedOptions{})
	if !f.claimSeed("US.AAPL", feed.SubKL1m, false) {
		t.Fatal("first seed claim rejected")
	}
	if f.claimSeed("US.AAPL", feed.SubKL1m, false) {
		t.Fatal("concurrent duplicate seed claim accepted")
	}
	if !f.claimSeed("US.AAPL", feed.SubBook, false) {
		t.Fatal("different subtype claim rejected")
	}
	f.finishSeed("US.AAPL", feed.SubKL1m, true)
	if f.claimSeed("US.AAPL", feed.SubKL1m, false) {
		t.Fatal("recent duplicate seed claim accepted")
	}
	if !f.claimSeed("US.AAPL", feed.SubKL1m, true) {
		t.Fatal("forced reconnect seed claim rejected")
	}
}

func TestForegroundSeedDoesNotWaitBehindBlockedBackgroundSeed(t *testing.T) {
	testSecondSeedStartsWhileFirstBlocked(t, true)
}

func TestTwoForegroundSeedsRunConcurrently(t *testing.T) {
	testSecondSeedStartsWhileFirstBlocked(t, false)
}

func testSecondSeedStartsWhileFirstBlocked(t *testing.T, firstBackground bool) {
	t.Helper()
	m := newMockOpenD(t)
	m.setData("US.FIRST", &qotData{bars1m: []*qotcommon.KLine{kl(1782146460, 1, 1)}})
	m.setData("US.SECOND", &qotData{bars1m: []*qotcommon.KLine{kl(1782146460, 2, 1)}})
	firstStarted := make(chan struct{})
	var once sync.Once
	m.handler = func(mm *mockOpenD, conn net.Conn, frame Frame) {
		if frame.ProtoID == ProtoQotGetKL {
			blocked := false
			once.Do(func() {
				blocked = true
				close(firstStarted)
			})
			if blocked {
				return // leave first RPC pending until test cancellation
			}
		}
		mm.defaultHandler(mm, conn, frame)
	}

	f := NewOpenDFeed(liveClient(t, m), FeedOptions{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = f.Run(ctx) }()
	first := feed.Demand{ID: "first", Symbol: "US.FIRST", Subs: []feed.SubType{feed.SubKL1m}, BackgroundSeed: firstBackground}
	f.Ensure(first)
	select {
	case <-firstStarted:
	case <-time.After(time.Second):
		t.Fatal("first seed did not start")
	}
	f.Ensure(feed.Demand{ID: "second", Symbol: "US.SECOND", Subs: []feed.SubType{feed.SubKL1m}})
	select {
	case ev := <-f.Events():
		bars, ok := ev.(feed.Bars1mEvent)
		if !ok || len(bars.Bars) != 1 || bars.Bars[0].Symbol != "US.SECOND" {
			t.Fatalf("event = %#v, want second symbol seed", ev)
		}
	case <-time.After(time.Second):
		t.Fatal("second seed waited behind blocked first seed")
	}
}

// TestReconnectSeedFailureLogsAndContinues covers rule 2's "seed failures log
// and continue": one subtype's seed read fails (no quote data preloaded, so
// quoteSnapshot errors on the empty BasicQotList) while another succeeds
// (bars). The reconnect must still reach ResyncedEvent instead of wedging on
// the failed subtype.
func TestReconnectSeedFailureLogsAndContinues(t *testing.T) {
	m := newMockOpenD(t)
	// No `basic` set: quoteSnapshot will fail every time it's read.
	m.setData("US.AAPL", &qotData{bars1m: []*qotcommon.KLine{kl(1782146460, 309.1, 1000)}})
	cli := liveClient(t, m)
	f := NewOpenDFeed(cli, FeedOptions{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = f.Run(ctx) }()

	f.Ensure(feed.Demand{ID: "d", Symbol: "US.AAPL", Subs: []feed.SubType{feed.SubKL1m, feed.SubQuote}})
	if ev, ok := nextEvent(t, f.Events()).(feed.Bars1mEvent); !ok || !ev.Seed {
		t.Fatalf("initial seed = %#v, want seed Bars1mEvent (quote seed fails and emits nothing)", ev)
	}
	waitForQotSubs(t, m, 1)

	m.dropAllConns() // sever: client reconnects via backoff

	// Expect, in order: ConnDown, ConnUp, seed Bars1m (reseed), Resynced —
	// the failed quote seed must not block ResyncedEvent from firing.
	var seen []string
	for len(seen) < 4 {
		switch ev := nextEvent(t, f.Events()).(type) {
		case feed.ConnDownEvent:
			seen = append(seen, "down")
		case feed.ConnUpEvent:
			seen = append(seen, "up")
		case feed.Bars1mEvent:
			if !ev.Seed {
				continue
			}
			seen = append(seen, "seed")
		case feed.QuoteEvent:
			t.Fatalf("unexpected QuoteEvent %#v: quoteSnapshot should have failed and logged instead", ev)
		case feed.ResyncedEvent:
			seen = append(seen, "resynced")
		}
	}
	want := []string{"down", "up", "seed", "resynced"}
	for i := range want {
		if seen[i] != want[i] {
			t.Fatalf("event order = %v, want %v", seen, want)
		}
	}
}

func TestValidate_CachesPositive(t *testing.T) {
	r := &snapRPC{resp: snapshotResp(0, "", 1)}
	f := &OpenDFeed{bf: newBackfill(r), validated: map[string]struct{}{}}
	if err := f.Validate(context.Background(), "US.AAPL"); err != nil {
		t.Fatalf("first call: want nil, got %v", err)
	}
	r.err = ErrNotConnected // any later RPC would now fail…
	if err := f.Validate(context.Background(), "US.AAPL"); err != nil {
		t.Fatalf("cached call must not RPC: want nil, got %v", err)
	}
}

func TestValidate_UnknownNotCached(t *testing.T) {
	r := &snapRPC{resp: snapshotResp(-1, "Unknown stock. X", 0)}
	f := &OpenDFeed{bf: newBackfill(r), validated: map[string]struct{}{}}
	if err := f.Validate(context.Background(), "US.X"); !errors.Is(err, feed.ErrUnknownSymbol) {
		t.Fatalf("want ErrUnknownSymbol, got %v", err)
	}
	// negative must not be cached — a now-valid symbol resolves.
	r.resp = snapshotResp(0, "", 1)
	if err := f.Validate(context.Background(), "US.X"); err != nil {
		t.Fatalf("second call after listing: want nil, got %v", err)
	}
}

func TestTail1mReturnsCachedBars(t *testing.T) {
	m := newMockOpenD(t)
	m.setData("US.AAPL", &qotData{bars1m: []*qotcommon.KLine{
		kl(1782146460, 309.1, 1000), // end-labeled: bucket = timestamp − 60 s
		kl(1782146520, 309.2, 1100),
	}})
	fd := NewOpenDFeed(liveClient(t, m), FeedOptions{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = fd.Run(ctx) }()
	fd.Ensure(feed.Demand{ID: "tail", Symbol: "US.AAPL", Subs: []feed.SubType{feed.SubKL1m}})
	bars, err := fd.Tail1m(ctx, "US.AAPL")
	if err != nil {
		t.Fatal(err)
	}
	if len(bars) != 2 || bars[0].BucketMs != 1782146460_000-60_000 {
		t.Fatalf("Tail1m bars = %+v", bars)
	}
}
