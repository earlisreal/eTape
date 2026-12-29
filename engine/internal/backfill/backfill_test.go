package backfill

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"reflect"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/earlisreal/eTape/engine/internal/clock"
	"github.com/earlisreal/eTape/engine/internal/feed"
	"github.com/earlisreal/eTape/engine/internal/session"
	"github.com/earlisreal/eTape/engine/internal/store"
)

func TestIntradayFromUsesCalendarDays(t *testing.T) {
	now := time.Date(2026, 7, 8, 12, 0, 0, 0, session.Loc())
	if got, want := intradayFrom(now, 1), time.Date(2026, 7, 7, 0, 0, 0, 0, session.Loc()); !got.Equal(want) {
		t.Fatalf("intradayFrom(1) = %s, want %s", got, want)
	}
	if got, want := intradayFrom(now, 3), time.Date(2026, 7, 5, 0, 0, 0, 0, session.Loc()); !got.Equal(want) {
		t.Fatalf("intradayFrom(3) = %s, want %s", got, want)
	}
}

func TestPrepareChartRepairsCompletedOvernightGapsWithoutReplacingSavedBars(t *testing.T) {
	start := time.Date(2026, 12, 27, 20, 0, 0, 0, session.Loc())
	minute := func(offset int, price float64) feed.Bar {
		return feed.Bar{Symbol: "US.AAPL", BucketMs: start.Add(time.Duration(offset) * time.Minute).UnixMilli(), C: price}
	}
	archive := &fakeArchive{m1: []feed.Bar{minute(0, 100)}}
	cache := &fakeTail{bars: []feed.Bar{minute(2, 102)}}
	history := &fakeFetcher{m1: []feed.Bar{minute(-1, 999), minute(0, 999), minute(1, 101), minute(2, 999), minute(3, 999)}}
	seeder := &fakeSeeder{}
	o := New(nil, nil, cache, seeder, archive, clock.NewFake(start.Add(3*time.Minute)), Config{OvernightHistory: history})
	if _, err := o.PrepareChart(context.Background(), "US.AAPL"); err != nil {
		t.Fatal(err)
	}
	if want := []feed.Bar{minute(0, 100), minute(2, 102), minute(1, 101)}; !reflect.DeepEqual(seeder.hist, want) {
		t.Fatalf("chart seeds = %+v, want %+v", seeder.hist, want)
	}
}

func TestTenSecondFromUsesTradingCycleOrCalendarDays(t *testing.T) {
	now := time.Date(2026, 7, 8, 12, 0, 0, 0, session.Loc())
	if got, want := tenSecondFrom(now, 0), time.Date(2026, 7, 7, 16, 0, 0, 0, session.Loc()); !got.Equal(want) {
		t.Fatalf("tenSecondFrom(0) = %s, want %s", got, want)
	}
	if got, want := tenSecondFrom(now, 2), time.Date(2026, 7, 6, 0, 0, 0, 0, session.Loc()); !got.Equal(want) {
		t.Fatalf("tenSecondFrom(2) = %s, want %s", got, want)
	}
}

func TestDailyFromUsesCalendarYears(t *testing.T) {
	o := New(nil, nil, nil, &fakeSeeder{}, &fakeArchive{}, clock.NewFake(fixedNow()), Config{DailyYears: 2})
	now := time.Date(2026, 8, 5, 12, 0, 0, 0, session.Loc())
	if got, want := o.dailyFrom(now), time.Date(2024, 8, 5, 12, 0, 0, 0, session.Loc()); !got.Equal(want) {
		t.Fatalf("dailyFrom(2) = %s, want %s", got, want)
	}
}

func TestSeedUnlessCanceledCallsSeedOnce(t *testing.T) {
	bars := make([]feed.Bar, 1200)
	for i := range bars {
		bars[i] = feed.Bar{Symbol: "US.AAPL", BucketMs: int64(i)}
	}
	var calls [][]feed.Bar
	seedUnlessCanceled(context.Background(), bars, func(b []feed.Bar) {
		calls = append(calls, append([]feed.Bar(nil), b...))
	})
	if len(calls) != 1 || len(calls[0]) != 1200 {
		t.Fatalf("calls = %d, want exactly 1 call of 1200", len(calls))
	}
	calls = nil
	seedUnlessCanceled(context.Background(), nil, func(b []feed.Bar) { calls = append(calls, b) })
	if len(calls) != 0 {
		t.Fatalf("empty input produced %d calls", len(calls))
	}
}

func TestSeedUnlessCanceledSkipsOnCanceledContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	var calls int
	seedUnlessCanceled(ctx, []feed.Bar{{Symbol: "US.AAPL"}}, func(b []feed.Bar) { calls++ })
	if calls != 0 {
		t.Fatalf("seed calls with a pre-canceled ctx = %d, want 0", calls)
	}
}

func TestWarmUsesTieredSegmentsAndDoesNotSeedDeepSeries(t *testing.T) {
	watchFetch := &fakeFetcher{}
	watchSeed := &fakeSeeder{}
	watchTail := &fakeTail{}
	watch := New(chain(watchFetch), chain(watchFetch), watchTail, watchSeed, &fakeArchive{},
		clock.NewFake(fixedNow()), Config{IntradayDays: 2, Concurrency: 1})
	if err := watch.WarmArchive(context.Background(), "US.WATCH"); err != nil {
		t.Fatal(err)
	}
	if got := watchFetch.m1Calls.Load(); got != 1 {
		t.Fatalf("watch 1m calls=%d, want one 2-day segment", got)
	}
	if got := watchTail.calls.Load(); got != 0 {
		t.Fatalf("watch tail calls=%d, want 0 without K_1M", got)
	}
	if len(watchSeed.hist) != 0 || len(watchSeed.daily) != 0 {
		t.Fatalf("background warm seeded UI series: hist=%d daily=%d", len(watchSeed.hist), len(watchSeed.daily))
	}

	deepTail := &fakeTail{}
	deepSeed := &fakeSeeder{}
	deep := New(nil, nil, deepTail, deepSeed, &fakeArchive{},
		clock.NewFake(fixedNow()), Config{IntradayDays: 2, Concurrency: 1})
	if _, err := deep.PrepareChart(context.Background(), "US.DEEP"); err != nil {
		t.Fatal(err)
	}
	if got := deepTail.calls.Load(); got != 1 {
		t.Fatalf("deep tail calls=%d, want 1", got)
	}
	if !reflect.DeepEqual(deepSeed.calls, []string{"chart"}) {
		t.Fatalf("focused seed calls=%v, want one bundled chart seed", deepSeed.calls)
	}
}

func TestCompletedDailyTo(t *testing.T) {
	loc := session.Loc()
	day := time.Date(2026, 8, 3, 0, 0, 0, 0, loc)
	if got, want := completedDailyTo(day.Add(19*time.Hour)), time.Date(2026, 7, 31, 0, 0, 0, 0, loc); !got.Equal(want) {
		t.Fatalf("before close=%s", got)
	}
	if got := completedDailyTo(day.Add(20*time.Hour + 5*time.Minute)); !got.Equal(day) {
		t.Fatalf("after close=%s", got)
	}
}

func TestCompletedHorizonsRespectCalendar(t *testing.T) {
	loc := session.Loc()
	et := func(y int, m time.Month, d, h, min int) time.Time { return time.Date(y, m, d, h, min, 0, 0, loc) }
	if got, want := completedDailyTo(et(2026, 7, 4, 20, 5)), et(2026, 7, 2, 0, 0); !got.Equal(want) {
		t.Fatalf("holiday daily=%s want %s", got, want)
	}
	if got, want := completed1mTo(et(2026, 7, 6, 3, 0)), et(2026, 7, 2, 16, 59); !got.Equal(want) {
		t.Fatalf("premarket 1m=%s want %s", got, want)
	}
	if got, want := completed1mTo(et(2026, 11, 27, 18, 0)), et(2026, 11, 27, 16, 59); !got.Equal(want) {
		t.Fatalf("early-close 1m=%s want %s", got, want)
	}
}

func TestWalkChainDiscardsOutOfRangeBeforeFallback(t *testing.T) {
	loc := session.Loc()
	from := time.Date(2026, 7, 6, 0, 0, 0, 0, loc)
	to := from
	a := &fakeFetcher{daily: []feed.Bar{{Symbol: "US.AAPL", BucketMs: time.Date(2026, 7, 2, 0, 0, 0, 0, loc).UnixMilli()}}}
	b := &fakeFetcher{daily: []feed.Bar{{Symbol: "US.AAPL", BucketMs: from.UnixMilli()}}}
	bars, served, err := walkChain(context.Background(), "US.AAPL", from, to, chain(a, b), dailyBars, true)
	if err != nil || served != "f1" || len(bars) != 1 || a.dCalls.Load() != 1 || b.dCalls.Load() != 1 {
		t.Fatalf("served=%q bars=%v err=%v calls=%d/%d", served, bars, err, a.dCalls.Load(), b.dCalls.Load())
	}
}

func TestWarmStillLoadsDailyWhenIntradayFails(t *testing.T) {
	fetch := &fakeFetcher{mErr: errors.New("1m unavailable")}
	o := New(chain(fetch), chain(fetch), nil, &fakeSeeder{}, &fakeArchive{},
		clock.NewFake(fixedNow()), Config{IntradayDays: 70, Concurrency: 1})
	if err := o.WarmArchive(context.Background(), "US.WATCH"); err == nil {
		t.Fatal("Warm error=nil, want intraday failure")
	}
	if got := fetch.dCalls.Load(); got != 1 {
		t.Fatalf("daily calls=%d, want 1 despite intraday failure", got)
	}
}

func TestRefreshDailyRefetchesLatestCompletedBar(t *testing.T) {
	to := completedDailyTo(fixedNow().In(session.Loc()).Add(9 * time.Hour))
	fetch := &fakeFetcher{daily: []feed.Bar{{Symbol: "US.AAPL", BucketMs: to.UnixMilli()}}}
	archive := &fakeArchive{daily: []feed.Bar{
		{Symbol: "US.AAPL", BucketMs: dailyFloor.UnixMilli()},
		{Symbol: "US.AAPL", BucketMs: to.UnixMilli()},
	}}
	o := New(chain(fetch), nil, nil, &fakeSeeder{}, archive,
		clock.NewFake(fixedNow().In(session.Loc()).Add(9*time.Hour)), Config{Concurrency: 1})
	if err := o.RefreshDaily(context.Background(), "US.AAPL"); err != nil {
		t.Fatal(err)
	}
	if got := fetch.dCalls.Load(); got != 1 {
		t.Fatalf("daily calls=%d, want forced refresh of latest completed bar", got)
	}
}

// --- test doubles ---

type fakeFetcher struct {
	daily, m1  []feed.Bar
	dErr, mErr error
	m1Calls    atomic.Int32
	dCalls     atomic.Int32
}

func (f *fakeFetcher) DailyBars(_ context.Context, _ string, _, _ time.Time) ([]feed.Bar, error) {
	f.dCalls.Add(1)
	return f.daily, f.dErr
}
func (f *fakeFetcher) Intraday1m(_ context.Context, _ string, _, _ time.Time) ([]feed.Bar, error) {
	f.m1Calls.Add(1)
	return f.m1, f.mErr
}

type fakeTail struct {
	bars, daily         []feed.Bar
	err, dailyErr       error
	block1m, blockDaily bool
	calls, dailyCalls   atomic.Int32
}

func (t *fakeTail) Tail1m(ctx context.Context, _ string) ([]feed.Bar, error) {
	t.calls.Add(1)
	if t.block1m {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	return t.bars, t.err
}

func (t *fakeTail) CachedDaily(ctx context.Context, _ string) ([]feed.Bar, error) {
	t.dailyCalls.Add(1)
	if t.blockDaily {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	return t.daily, t.dailyErr
}

func TestBootstrapChartHistoryLoadsOfflineChart(t *testing.T) {
	now := fixedNow()
	archive, err := store.Open(store.Options{Path: filepath.Join(t.TempDir(), "bars.db")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = archive.Close() })
	daily := bar(completedDailyTo(now).UnixMilli())
	minute := bar(completed1mTo(now).UnixMilli())
	alpaca := &fakeFetcher{dErr: errors.New("Alpaca daily unavailable"), m1: []feed.Bar{minute}}
	yahoo := &fakeFetcher{daily: []feed.Bar{daily}}
	seed := &fakeSeeder{}
	offline := errors.New("OpenD unavailable")
	o := New(chain(alpaca, yahoo), chain(alpaca), &fakeTail{err: offline, dailyErr: offline}, seed, archive,
		clock.NewFake(now), Config{})
	if archive.HasArchivedSymbol(daily.Symbol) || !o.BootstrapChartHistory(t.Context(), daily.Symbol) {
		t.Fatal("provider bars should admit a previously unknown chart")
	}
	if !archive.HasArchivedSymbol(daily.Symbol) {
		t.Fatal("bootstrap should make the symbol known before chart demand")
	}
	needsProviderHistory, err := o.PrepareChart(t.Context(), daily.Symbol)
	if err != nil || !needsProviderHistory {
		t.Fatalf("offline preparation = %t, %v", needsProviderHistory, err)
	}
	if !reflect.DeepEqual(seed.daily, []feed.Bar{daily}) || !reflect.DeepEqual(seed.hist, []feed.Bar{minute}) {
		t.Fatalf("first chart seed = daily %v, minute %v", seed.daily, seed.hist)
	}
}

func TestFocusedCacheTimeoutReadsCachesConcurrently(t *testing.T) {
	oldTimeout := focusedCacheTimeout
	focusedCacheTimeout = time.Millisecond
	defer func() { focusedCacheTimeout = oldTimeout }()

	focusedCacheTimeout = 30 * time.Millisecond
	tail := &fakeTail{block1m: true, blockDaily: true}
	o := New(nil, nil, tail, &fakeSeeder{}, &fakeArchive{},
		clock.NewFake(fixedNow()), Config{IntradayDays: 70, Concurrency: 1})
	started := time.Now()
	if _, err := o.PrepareChart(context.Background(), "US.AAPL"); err != nil {
		t.Fatal(err)
	}
	if elapsed := time.Since(started); elapsed >= 55*time.Millisecond {
		t.Fatalf("parallel cache wait=%s, want one ~30ms timeout", elapsed)
	}
	if tail.calls.Load() != 1 || tail.dailyCalls.Load() != 1 {
		t.Fatalf("cache calls 1m/daily = %d/%d, want 1/1", tail.calls.Load(), tail.dailyCalls.Load())
	}
}

func TestPrepareChartClipsDailyArchiveBeforeCore(t *testing.T) {
	now := fixedNow()
	seed := &fakeSeeder{}
	o := New(nil, nil, nil, seed, &fakeArchive{daily: []feed.Bar{
		bar(now.AddDate(-3, 0, 0).UnixMilli()),
		bar(now.AddDate(0, -6, 0).UnixMilli()),
	}}, clock.NewFake(now), Config{DailyYears: 1})
	if _, err := o.PrepareChart(context.Background(), "US.AAPL"); err != nil {
		t.Fatal(err)
	}
	if len(seed.daily) != 1 || seed.daily[0].BucketMs != now.AddDate(0, -6, 0).UnixMilli() {
		t.Fatalf("seeded daily=%v, want only configured one-year window", seed.daily)
	}
}

type blockingFetcher struct {
	started chan struct{}
	release chan struct{}
}

func (f *blockingFetcher) Intraday1m(context.Context, string, time.Time, time.Time) ([]feed.Bar, error) {
	close(f.started)
	<-f.release
	return nil, nil
}

func (*blockingFetcher) DailyBars(context.Context, string, time.Time, time.Time) ([]feed.Bar, error) {
	return nil, nil
}

func TestPrepareChartPublishesSavedCandlesDuringProviderWait(t *testing.T) {
	now := fixedNow()
	bar := feed.Bar{Symbol: "US.FIX", BucketMs: now.Add(-time.Minute).UnixMilli(), C: 123}
	seeder := &fakeSeeder{chartSeeded: make(chan struct{}, 1)}
	tail := &fakeTail{block1m: true, blockDaily: true}
	o := New(nil, nil, tail, seeder, &fakeArchive{m1: []feed.Bar{bar}}, clock.NewFake(now), Config{IntradayDays: 2})
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan error, 1)
	go func() { _, err := o.PrepareChart(ctx, bar.Symbol); done <- err }()
	select {
	case <-seeder.chartSeeded:
	case <-time.After(time.Second):
		cancel()
		<-done
		t.Fatal("saved candles waited for blocked provider caches")
	}
	seeder.mu.Lock()
	if len(seeder.hist) != 1 || seeder.hist[0] != bar {
		t.Errorf("saved candles = %+v", seeder.hist)
	}
	seeder.mu.Unlock()
	cancel()
	<-done
}

func TestPrepareChartDoesNotWaitForArchiveSlot(t *testing.T) {
	fetch := &blockingFetcher{started: make(chan struct{}), release: make(chan struct{})}
	o := New(nil, chain(fetch), nil, &fakeSeeder{}, &fakeArchive{},
		clock.NewFake(fixedNow()), Config{IntradayDays: 2, Concurrency: 1})
	warmDone := make(chan error, 1)
	go func() { warmDone <- o.WarmArchive(context.Background(), "US.SCAN") }()
	<-fetch.started

	prepared := make(chan error, 1)
	go func() {
		_, err := o.PrepareChart(context.Background(), "US.AAPL")
		prepared <- err
	}()
	select {
	case err := <-prepared:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(100 * time.Millisecond):
		t.Fatal("focused preparation waited behind archive semaphore")
	}
	close(fetch.release)
	if err := <-warmDone; err != nil {
		t.Fatal(err)
	}
}

func TestFocusedIntradayFailureDoesNotAdvanceWatermark(t *testing.T) {
	fetch := &fakeFetcher{mErr: errors.New("1m unavailable")}
	o := New(chain(fetch), chain(fetch), nil, &fakeSeeder{}, &fakeArchive{},
		clock.NewFake(fixedNow()), Config{IntradayDays: 70, Concurrency: 1})
	if err := o.WarmArchive(context.Background(), "US.AAPL"); err == nil {
		t.Fatal("WarmArchive error=nil, want intraday failure")
	}
	o.mu.Lock()
	watermark := o.oldest1m["US.AAPL"]
	o.mu.Unlock()
	if watermark != 0 || fetch.dCalls.Load() != 1 {
		t.Fatalf("watermark=%d daily calls=%d, want 0/1", watermark, fetch.dCalls.Load())
	}
}

type fakeSeeder struct {
	mu                   sync.Mutex
	daily, hist, hist10s []feed.Bar
	older                []feed.Bar
	ticks                []feed.Tick
	calls                []string
	syncs                int
	chartSeeded          chan struct{}
}

func (s *fakeSeeder) SyncHistory(string) {
	s.mu.Lock()
	s.syncs++
	s.mu.Unlock()
}

func (s *fakeSeeder) SeedSessionTicks(_ string, t []feed.Tick) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ticks = append(s.ticks, t...)
	s.calls = append(s.calls, "ticks")
}
func (s *fakeSeeder) SeedDaily(_ string, b []feed.Bar) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.daily = append(s.daily, b...)
	s.calls = append(s.calls, "daily")
}
func (s *fakeSeeder) SeedHistory10s(_ string, b []feed.Bar) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.hist10s = append(s.hist10s, b...)
	s.calls = append(s.calls, "hist10s")
}
func (s *fakeSeeder) SeedHistory1m(_ string, b []feed.Bar) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.hist = append(s.hist, b...)
	s.calls = append(s.calls, "hist")
}
func (s *fakeSeeder) SeedChartHistory(_ string, daily, bars1m, bars10s []feed.Bar) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.daily = append(s.daily, daily...)
	s.hist = append(s.hist, bars1m...)
	s.hist10s = append(s.hist10s, bars10s...)
	s.calls = append(s.calls, "chart")
	s.syncs++
	if s.chartSeeded != nil {
		select {
		case s.chartSeeded <- struct{}{}:
		default:
		}
	}
}
func (s *fakeSeeder) SeedOlder1m(_ string, b []feed.Bar) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.older = append(s.older, b...)
	s.calls = append(s.calls, "older")
}

func (s *fakeSeeder) RefreshChartHistory(symbol string, daily, bars1m []feed.Bar) {
	s.SeedChartHistory(symbol, daily, bars1m, nil)
}

type fakeArchive struct {
	mu              sync.Mutex
	daily, m1, m10s []feed.Bar
	archivedDaily   []feed.Bar
	archived1m      []feed.Bar
	archived10s     []feed.Bar
}

func (a *fakeArchive) ReadDailyBars(_ string) ([]feed.Bar, error) { return a.daily, nil }

// ReadBars1m filters a.m1 by [fromMs, toMs], matching the real
// store.Store.ReadBars1m's ts >= fromMs AND ts <= toMs scan -- callers that
// stash a fixture with timestamps outside a query's actual window must not
// see it echoed back regardless of range.
func (a *fakeArchive) ReadBars10s(_ string, fromMs, toMs int64) ([]feed.Bar, error) {
	var out []feed.Bar
	for _, b := range a.m10s {
		if b.BucketMs >= fromMs && b.BucketMs <= toMs {
			out = append(out, b)
		}
	}
	return out, nil
}

func (a *fakeArchive) ReadBars1m(_ string, fromMs, toMs int64) ([]feed.Bar, error) {
	var out []feed.Bar
	for _, b := range a.m1 {
		if b.BucketMs >= fromMs && b.BucketMs <= toMs {
			out = append(out, b)
		}
	}
	return out, nil
}

func (a *fakeArchive) ReadRecentBars1m(_ string, limit int) ([]feed.Bar, error) {
	start := len(a.m1) - limit
	if start < 0 {
		start = 0
	}
	return append([]feed.Bar(nil), a.m1[start:]...), nil
}

func (a *fakeArchive) ReadRecentBars10s(_ string, limit int) ([]feed.Bar, error) {
	start := len(a.m10s) - limit
	if start < 0 {
		start = 0
	}
	return append([]feed.Bar(nil), a.m10s[start:]...), nil
}
func (a *fakeArchive) ArchiveBar10s(b feed.Bar) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.archived10s = append(a.archived10s, b)
}
func (a *fakeArchive) ArchiveBar1m(b feed.Bar) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.archived1m = append(a.archived1m, b)
}
func (a *fakeArchive) ArchiveDaily(b feed.Bar) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.archivedDaily = append(a.archivedDaily, b)
}

func bar(ms int64) feed.Bar { return feed.Bar{Symbol: "US.AAPL", BucketMs: ms, C: 1} }

// chain wraps fetchers as a named Source chain for New.
func chain(fs ...HistFetcher) []Source {
	out := make([]Source, len(fs))
	for i, f := range fs {
		out[i] = Source{Name: fmt.Sprintf("f%d", i), HistFetcher: f}
	}
	return out
}

func fixedNow() time.Time { return time.Date(2026, 7, 8, 12, 0, 0, 0, session.Loc()) }

// --- warm-start (unchanged behavior; new New() signature) ---

func TestWarmStartSeedsDailyAnd1m(t *testing.T) {
	seeder := &fakeSeeder{}
	archive := &fakeArchive{daily: []feed.Bar{bar(1)}, m1: []feed.Bar{bar(fixedNow().UnixMilli())}}
	o := New(nil, nil, nil, seeder, archive, clock.NewFake(fixedNow()), Config{IntradayDays: 20})
	o.warmStart(context.Background(), "US.AAPL", fixedNow().AddDate(0, 0, -20), fixedNow())
	if len(seeder.calls) < 2 || seeder.calls[0] != "daily" {
		t.Fatalf("call order = %v, want daily seed first", seeder.calls)
	}
}

// --- dailyFrom 2016 floor ---

func TestDailyFromFloorsAt2016(t *testing.T) {
	floor := time.Date(2016, 1, 1, 0, 0, 0, 0, time.UTC)
	o := New(nil, nil, nil, &fakeSeeder{}, &fakeArchive{}, clock.NewFake(fixedNow()), Config{DailyYears: 0})
	if got := o.dailyFrom(fixedNow()); !got.Equal(floor) {
		t.Fatalf("dailyFrom(DailyYears=0) = %s, want 2016 floor", got)
	}
	o = New(nil, nil, nil, &fakeSeeder{}, &fakeArchive{}, clock.NewFake(fixedNow()), Config{DailyYears: 100})
	if got := o.dailyFrom(fixedNow()); !got.Equal(floor) {
		t.Fatalf("dailyFrom(DailyYears=100) = %s, want clamp to 2016 floor", got)
	}
	o = New(nil, nil, nil, &fakeSeeder{}, &fakeArchive{}, clock.NewFake(fixedNow()), Config{DailyYears: 1})
	if got, want := o.dailyFrom(fixedNow()), fixedNow().AddDate(-1, 0, 0); !got.Equal(want) {
		t.Fatalf("dailyFrom(DailyYears=1) = %s, want %s (not clamped)", got, want)
	}
}

// --- tail + deep 1m ---

// TestTailSeedsFirstThenDeep proves progressive seeding order (tail before
// deep) and daily-after-1m using a cold archive so warm-start seeds nothing.
func TestTailSeedsFirstThenDeep(t *testing.T) {
	deep := &fakeFetcher{m1: []feed.Bar{bar(100)}, daily: []feed.Bar{bar(1)}}
	tail := &fakeTail{bars: []feed.Bar{bar(1000)}}
	seeder := &fakeSeeder{}
	o := New(chain(deep), chain(deep), tail, seeder, &fakeArchive{}, clock.NewFake(fixedNow()), Config{IntradayDays: 20})
	_ = o.Backfill(context.Background(), "US.AAPL")

	if want := []string{"hist", "hist", "daily"}; fmt.Sprint(seeder.calls) != fmt.Sprint(want) {
		t.Fatalf("seed order = %v, want %v (tail 1m, deep 1m, then daily)", seeder.calls, want)
	}
	// tail bar (1000) seeded before deep bar (100).
	if len(seeder.hist) != 2 || seeder.hist[0].BucketMs != 1000 || seeder.hist[1].BucketMs != 100 {
		t.Fatalf("hist bars = %+v, want tail(1000) then deep(100)", seeder.hist)
	}
}

// TestTailWinsTrimsDeepOverlap: deep bars at/after the tail's oldest bar are
// dropped before seeding/archiving.
func TestTailWinsTrimsDeepOverlap(t *testing.T) {
	deep := &fakeFetcher{m1: []feed.Bar{bar(940), bar(1000), bar(1060)}}
	tail := &fakeTail{bars: []feed.Bar{bar(1000), bar(1060)}}
	seeder := &fakeSeeder{}
	archive := &fakeArchive{}
	o := New(chain(deep), chain(deep), tail, seeder, archive, clock.NewFake(fixedNow()), Config{IntradayDays: 20})
	_ = o.Backfill(context.Background(), "US.AAPL")

	// hist = tail(2) + deep-trimmed(1: only 940).
	if len(seeder.hist) != 3 {
		t.Fatalf("hist seeded = %d, want 3 (tail 2 + trimmed deep 1)", len(seeder.hist))
	}
	if last := seeder.hist[2]; last.BucketMs != 940 {
		t.Fatalf("trimmed deep bar = %d, want only 940 (strictly older than tail oldest 1000)", last.BucketMs)
	}
	if len(archive.archived1m) != 3 {
		t.Fatalf("archived 1m = %d, want 3", len(archive.archived1m))
	}
}

// TestTailFailUsesDeepUntrimmed: a tail error ⇒ the deep set is seeded whole.
func TestTailFailUsesDeepUntrimmed(t *testing.T) {
	deep := &fakeFetcher{m1: []feed.Bar{bar(940), bar(1000)}}
	tail := &fakeTail{err: errors.New("not subscribed")}
	seeder := &fakeSeeder{}
	o := New(chain(deep), chain(deep), tail, seeder, &fakeArchive{}, clock.NewFake(fixedNow()), Config{IntradayDays: 20})
	_ = o.Backfill(context.Background(), "US.AAPL")

	if tail.calls.Load() != 1 {
		t.Fatalf("tail calls = %d, want 1", tail.calls.Load())
	}
	if len(seeder.hist) != 2 {
		t.Fatalf("hist seeded = %d, want 2 (deep untrimmed, no tail)", len(seeder.hist))
	}
}

// TestNilTailSkipsTailStep: demo (no OpenD) — tail nil, deep untrimmed.
func TestNilTailSkipsTailStep(t *testing.T) {
	deep := &fakeFetcher{m1: []feed.Bar{bar(940), bar(1000)}}
	seeder := &fakeSeeder{}
	o := New(chain(deep), chain(deep), nil, seeder, &fakeArchive{}, clock.NewFake(fixedNow()), Config{IntradayDays: 20})
	_ = o.Backfill(context.Background(), "US.AAPL")
	if len(seeder.hist) != 2 {
		t.Fatalf("hist seeded = %d, want 2 (nil tail skipped)", len(seeder.hist))
	}
}

// --- chain-walk ---

func TestChainWalkAdvancesOnErrorThenEmptyThenServes(t *testing.T) {
	errF := &fakeFetcher{dErr: context.DeadlineExceeded}
	emptyF := &fakeFetcher{} // (nil, nil)
	goodF := &fakeFetcher{daily: []feed.Bar{bar(1), bar(2)}}
	seeder := &fakeSeeder{}
	o := New([]Source{
		{Name: "err", HistFetcher: errF},
		{Name: "empty", HistFetcher: emptyF},
		{Name: "good", HistFetcher: goodF},
	}, nil, nil, seeder, &fakeArchive{}, clock.NewFake(fixedNow()), Config{IntradayDays: 20})
	if err := o.Backfill(context.Background(), "US.AAPL"); err != nil {
		t.Fatalf("Backfill err = %v, want nil (good served)", err)
	}
	if len(seeder.daily) != 2 {
		t.Fatalf("daily seeded = %d, want 2 (from the 3rd provider)", len(seeder.daily))
	}
	if errF.dCalls.Load() != 1 || emptyF.dCalls.Load() != 1 || goodF.dCalls.Load() != 1 {
		t.Fatalf("chain not walked in order: err=%d empty=%d good=%d", errF.dCalls.Load(), emptyF.dCalls.Load(), goodF.dCalls.Load())
	}
}

func TestWalkChainStopsQuietlyOnCallerCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	first := &cancelingFetcher{cancel: cancel}
	fallback := &fakeFetcher{daily: []feed.Bar{bar(1)}}
	var logs bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })
	_, _, err := walkChain(ctx, "US.AAPL", fixedNow(), fixedNow(), chain(first, fallback), dailyBars, true)
	if !errors.Is(err, context.Canceled) || fallback.dCalls.Load() != 0 || logs.Len() != 0 {
		t.Fatalf("cancellation: err=%v fallback calls=%d logs=%s", err, fallback.dCalls.Load(), &logs)
	}
}

type cancelingFetcher struct {
	fakeFetcher
	cancel context.CancelFunc
}

func (f *cancelingFetcher) DailyBars(ctx context.Context, _ string, _, _ time.Time) ([]feed.Bar, error) {
	f.cancel()
	return nil, ctx.Err()
}

// TestDailyChainAllErrorReturnsError pins the uihub re-arm signal: a daily
// error from every provider (e.g. moomoo ErrHistoryQuotaExhausted last resort)
// surfaces so the hub retries on reconnect.
func TestDailyChainAllErrorReturnsError(t *testing.T) {
	a := &fakeFetcher{dErr: context.DeadlineExceeded}
	b := &fakeFetcher{dErr: errors.New("quota exhausted")}
	o := New(chain(a, b), nil, nil, &fakeSeeder{}, &fakeArchive{}, clock.NewFake(fixedNow()), Config{IntradayDays: 20})
	if err := o.Backfill(context.Background(), "US.AAPL"); err == nil {
		t.Fatal("Backfill err = nil, want the last daily error")
	}
}

func TestDailyAllEmptyReturnsNil(t *testing.T) {
	o := New(chain(&fakeFetcher{}, &fakeFetcher{}), nil, nil, &fakeSeeder{}, &fakeArchive{}, clock.NewFake(fixedNow()), Config{IntradayDays: 20})
	if err := o.Backfill(context.Background(), "US.AAPL"); err != nil {
		t.Fatalf("Backfill err = %v, want nil (no data is not a failure)", err)
	}
}

func TestBackfillArchivesFreshFetch(t *testing.T) {
	deep := &fakeFetcher{m1: []feed.Bar{bar(10), bar(11)}}
	daily := &fakeFetcher{daily: []feed.Bar{bar(1), bar(2)}}
	archive := &fakeArchive{}
	o := New(chain(daily), chain(deep), nil, &fakeSeeder{}, archive, clock.NewFake(fixedNow()), Config{IntradayDays: 20})
	_ = o.Backfill(context.Background(), "US.AAPL")
	if len(archive.archivedDaily) != 2 || len(archive.archived1m) != 2 {
		t.Fatalf("archived daily=%d 1m=%d, want 2 and 2", len(archive.archivedDaily), len(archive.archived1m))
	}
}

func TestRunBoundedPoolCoversEverySymbol(t *testing.T) {
	deep := &fakeFetcher{m1: []feed.Bar{bar(10)}}
	o := New(nil, chain(deep), nil, &fakeSeeder{}, &fakeArchive{}, clock.NewFake(fixedNow()), Config{Concurrency: 2, IntradayDays: 20})
	o.Run(context.Background(), []string{"US.AAPL", "US.TSLA", "US.MSFT"})
	if got := deep.m1Calls.Load(); got != 3 {
		t.Fatalf("Intraday1m called %d times, want 3", got)
	}
}
