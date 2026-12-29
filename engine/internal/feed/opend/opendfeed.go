package opend

import (
	"context"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/earlisreal/eTape/engine/internal/clock"
	"github.com/earlisreal/eTape/engine/internal/feed"
	"golang.org/x/sync/singleflight"
)

// FeedOptions configures the OpenD feed adapter. Zero values get defaults —
// note DisableExtendedTime is inverted so the zero value means extended
// hours ON (eTape is a pre-market-first product).
type FeedOptions struct {
	Budget               int
	QuotaHeadroom        int
	RequireQuota         bool
	HistoryQuotaHeadroom int
	Hysteresis           time.Duration
	DisableExtendedTime  bool
	OvernightData        bool
	EventBuf             int
	Clock                clock.Clock
}

// OpenDFeed implements feed.Feed over the low-level Client: pushes are decoded
// into events, Ensure auto-seeds from OpenD's quota-free caches, and
// reconnects re-subscribe, re-seed, and emit Resynced.
type OpenDFeed struct {
	cli *Client
	sub *subManager
	bf  *backfill
	clk clock.Clock

	events            chan feed.Event
	foregroundSeedq   chan seedJob
	backgroundSeedq   chan seedJob
	optionalBookSeedq chan string

	mu                  sync.Mutex
	fetched             map[string]time.Time // history-quota dedup window (seven days)
	validated           map[string]struct{}  // process-lifetime positive existence cache
	seedStates          map[seedKey]seedState
	tickerGated         map[string]bool
	tickerLive          map[string][]feed.TicksEvent
	decodeFails         uint64
	quotaRefreshRequest func()

	// hbGroup coalesces concurrent HistoryBars calls for the same
	// symbol+resolution into a single fetch. Deep-backfill can now be
	// triggered from two independent producers (scanner-pool admission and
	// UI chart-open demand, see uihub.Hub.handleEnsureDemand) that share no
	// synchronization with each other; without this, both could race past
	// the fetched-map check below before either updates it, each spending a
	// real history-quota slot for what should be one fetch.
	hbGroup         singleflight.Group
	historyMu       sync.Mutex
	historyGate     chan struct{} // serializes quota snapshots with slot-spending history fetches
	historyHeadroom int
	historyRemain   int
	historyObserved time.Time
	historySpent    int
	validateGroup   singleflight.Group
	dailyCacheGroup singleflight.Group
}

type seedJob struct {
	symbol     string
	subs       []feed.SubType
	enqueuedAt time.Time
	background bool
	force      bool
}

type seedKey struct {
	symbol string
	sub    feed.SubType
}

type seedState struct {
	inFlight       bool
	completedAt    time.Time
	tickerRevision uint64
}

// fetchDedupWindow mirrors the provider's seven-day unique-symbol history
// quota window.
const fetchDedupWindow = 7 * 24 * time.Hour

// seedDedupWindow collapses the burst of overlapping chart/ladder/tape
// demands emitted when a linked symbol changes. Live pushes keep the stores
// current after the first cache replay, so another replay seconds later only
// adds OpenD latency and occupies an interactive worker.
const seedDedupWindow = 2 * time.Second

// NewOpenDFeed wires the adapter. Call Run to start it.
func NewOpenDFeed(cli *Client, opt FeedOptions) *OpenDFeed {
	if opt.EventBuf == 0 {
		opt.EventBuf = 4096
	}
	if opt.Clock == nil {
		opt.Clock = clock.System{}
	}
	if opt.HistoryQuotaHeadroom < 0 {
		opt.HistoryQuotaHeadroom = 0
	}
	historyGate := make(chan struct{}, 1)
	historyGate <- struct{}{}
	f := &OpenDFeed{
		cli: cli,
		sub: newSubManager(cli, opt.Clock, subOptions{
			Budget: opt.Budget, QuotaHeadroom: opt.QuotaHeadroom, RequireQuota: opt.RequireQuota,
			Hysteresis:    opt.Hysteresis,
			ExtendedTime:  !opt.DisableExtendedTime,
			OvernightData: opt.OvernightData && !opt.DisableExtendedTime,
		}),
		bf:                newBackfill(cli),
		clk:               opt.Clock,
		historyGate:       historyGate,
		historyHeadroom:   opt.HistoryQuotaHeadroom,
		events:            make(chan feed.Event, opt.EventBuf),
		foregroundSeedq:   make(chan seedJob, 64),
		backgroundSeedq:   make(chan seedJob, 64),
		optionalBookSeedq: make(chan string, 16),
		fetched:           make(map[string]time.Time),
		validated:         make(map[string]struct{}),
		seedStates:        make(map[seedKey]seedState),
		tickerGated:       make(map[string]bool),
		tickerLive:        make(map[string][]feed.TicksEvent),
	}
	f.bf.overnightData = opt.OvernightData && !opt.DisableExtendedTime
	f.sub.activated = f.enqueueAdmittedSeed
	if cli != nil {
		f.sub.opt.OptionalBook = cli.opt.Recorder != nil
		f.sub.opt.Recorder = cli.opt.Recorder
	}
	f.sub.optionalActivated = f.enqueueOptionalBook
	f.sub.quotaRefresh = f.requestQuotaRefresh
	return f
}

func (f *OpenDFeed) enqueueOptionalBook(symbol string) {
	select {
	case f.optionalBookSeedq <- symbol:
	default:
		if f.cli != nil && f.cli.opt.Recorder != nil {
			f.cli.opt.Recorder.Record(feed.Recording{Kind: "book_seed_gap", Symbol: symbol, Data: struct{ Reason string }{"optional cache queue full"}})
		}
	}
}

func (f *OpenDFeed) Events() <-chan feed.Event { return f.events }

func (f *OpenDFeed) SetSubscriptionQuota(remain int, observedAt time.Time) {
	f.sub.SetSubscriptionQuota(remain, observedAt)
}

func (f *OpenDFeed) SetHistoryQuota(remain int, observedAt time.Time) {
	if remain < 0 || observedAt.IsZero() {
		return
	}
	f.historyMu.Lock()
	if f.historyObserved.IsZero() || !observedAt.Before(f.historyObserved) {
		f.historyRemain, f.historyObserved, f.historySpent = remain, observedAt, 0
	}
	f.historyMu.Unlock()
}

// BeginHistoryQuotaRefresh waits for in-flight history work to settle, then
// blocks new quota-spending history calls until an account-wide counter has
// been read and published.
func (f *OpenDFeed) BeginHistoryQuotaRefresh(ctx context.Context) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-f.historyGate:
		return nil
	}
}

func (f *OpenDFeed) EndHistoryQuotaRefresh() { f.historyGate <- struct{}{} }

func (f *OpenDFeed) SetQuotaRefreshRequest(refresh func()) {
	f.mu.Lock()
	f.quotaRefreshRequest = refresh
	f.mu.Unlock()
}

func (f *OpenDFeed) requestQuotaRefresh() {
	f.mu.Lock()
	refresh := f.quotaRefreshRequest
	f.mu.Unlock()
	if refresh != nil {
		refresh()
	}
}

func (f *OpenDFeed) Ensure(d feed.Demand) {
	// Register and gate under the feed lock so an acknowledgement cannot
	// finish its ticker seed before this demand establishes the live gate.
	f.mu.Lock()
	active := f.sub.Ensure(d)
	if containsSub(d.Subs, feed.SubTicker) && !containsSub(active, feed.SubTicker) {
		f.tickerGated[d.Symbol] = true
	}
	f.mu.Unlock()
	seed := d
	seed.Subs = active
	f.enqueueSeed(seed)
}

// New admissions wait for queue space outside the locks. Active-demand refresh
// stays nonblocking in enqueueSeed so UI callers never wait for cache I/O.
func (f *OpenDFeed) enqueueAdmittedSeed(ctx context.Context, d feed.Demand) {
	queue := f.foregroundSeedq
	if d.BackgroundSeed {
		queue = f.backgroundSeedq
	}
	if containsSub(d.Subs, feed.SubTicker) {
		f.mu.Lock()
		f.tickerGated[d.Symbol] = true
		f.mu.Unlock()
	}
	select {
	case queue <- seedJob{symbol: d.Symbol, subs: d.Subs, enqueuedAt: f.clk.Now(), background: d.BackgroundSeed}:
	case <-ctx.Done():
	}
}

// enqueueSeed receives only acknowledged subscription subtypes.
func (f *OpenDFeed) enqueueSeed(d feed.Demand) {
	if len(d.Subs) == 0 {
		return
	}
	lane := "foreground"
	queue := f.foregroundSeedq
	if d.BackgroundSeed {
		lane = "background"
		queue = f.backgroundSeedq
	}
	job := seedJob{symbol: d.Symbol, subs: d.Subs, enqueuedAt: f.clk.Now(), background: d.BackgroundSeed}
	ticker := false
	for _, sub := range d.Subs {
		ticker = ticker || sub == feed.SubTicker
	}
	f.mu.Lock()
	select {
	case queue <- job:
		if ticker {
			f.tickerGated[d.Symbol] = true
		}
	default:
		slog.Warn("seed queue full; symbol will seed on next resync", "symbol", d.Symbol, "lane", lane)
	}
	f.mu.Unlock()
}

func (f *OpenDFeed) claimSeed(symbol string, sub feed.SubType, force bool) bool {
	key := seedKey{symbol: symbol, sub: sub}
	now := f.clk.Now()
	f.mu.Lock()
	defer f.mu.Unlock()
	state := f.seedStates[key]
	if state.inFlight || (!force && !state.completedAt.IsZero() && now.Sub(state.completedAt) < seedDedupWindow) {
		return false
	}
	state.inFlight = true
	f.seedStates[key] = state
	return true
}

func (f *OpenDFeed) finishSeed(symbol string, sub feed.SubType, success bool) {
	key := seedKey{symbol: symbol, sub: sub}
	f.mu.Lock()
	state := f.seedStates[key]
	state.inFlight = false
	if success {
		state.completedAt = f.clk.Now()
	} else {
		state.completedAt = time.Time{}
	}
	f.seedStates[key] = state
	f.mu.Unlock()
}

// finishTickerSeed emits the cache tail before any live pushes buffered while
// Qot_GetTicker was in flight, then opens the symbol's live gate.
func (f *OpenDFeed) finishTickerSeed(ctx context.Context, symbol string, ticks []feed.Tick, success bool) {
	f.mu.Lock()
	if success && len(ticks) > 0 {
		f.emit(ctx, feed.TicksEvent{Ticks: ticks, Seed: true})
	}
	for _, ev := range f.tickerLive[symbol] {
		f.emit(ctx, ev)
	}
	delete(f.tickerLive, symbol)
	delete(f.tickerGated, symbol)
	state := f.seedStates[seedKey{symbol: symbol, sub: feed.SubTicker}]
	state.inFlight = false
	state.tickerRevision = f.sub.ExecutionCoverage(symbol, feed.SubTicker).Revision
	if success {
		state.completedAt = f.clk.Now()
	} else {
		state.completedAt = time.Time{}
	}
	f.seedStates[seedKey{symbol: symbol, sub: feed.SubTicker}] = state
	f.mu.Unlock()
}

func (f *OpenDFeed) emitPush(ctx context.Context, ev feed.Event) {
	ticks, ok := ev.(feed.TicksEvent)
	if !ok || ticks.Seed || len(ticks.Ticks) == 0 {
		f.emit(ctx, ev)
		return
	}
	symbol := ticks.Ticks[0].Symbol
	f.mu.Lock()
	if f.tickerGated[symbol] {
		f.tickerLive[symbol] = append(f.tickerLive[symbol], ticks)
		f.recordRoute(ev, "held_for_cache_seed")
		f.mu.Unlock()
		return
	}
	f.emit(ctx, ev)
	f.mu.Unlock()
}

func (f *OpenDFeed) Release(id string) { f.sub.Release(id) }

// WaitTickerActive waits for OpenD to acknowledge this symbol's ticker
// subscription. Callers must Ensure a focused ticker demand first.
func (f *OpenDFeed) WaitTickerActive(ctx context.Context, symbol string) error {
	return f.sub.WaitActive(ctx, subKey{Symbol: symbol, Sub: feed.SubTicker})
}

func (f *OpenDFeed) WaitExecutionActive(ctx context.Context, symbol string, subs []feed.SubType) error {
	for _, sub := range subs {
		if err := f.sub.WaitActive(ctx, subKey{Symbol: symbol, Sub: sub}); err != nil {
			return err
		}
	}
	return nil
}

// Run blocks until ctx is done, supervising the pump, state, seed, and
// subscription-manager goroutines. The caller runs Client.Run separately.
func (f *OpenDFeed) Run(ctx context.Context) error {
	var wg sync.WaitGroup
	wg.Add(6)
	go func() { defer wg.Done(); f.sub.Run(ctx) }()
	go func() { defer wg.Done(); f.pump(ctx) }()
	for range 2 {
		go func() { defer wg.Done(); f.seedWorker(ctx, f.foregroundSeedq) }()
	}
	go func() { defer wg.Done(); f.seedWorker(ctx, f.backgroundSeedq) }()
	go func() { defer wg.Done(); f.optionalBookSeedWorker(ctx) }()
	f.stateLoop(ctx)
	wg.Wait()
	return ctx.Err()
}

func (f *OpenDFeed) emit(ctx context.Context, ev feed.Event) {
	if ticks, ok := ev.(feed.TicksEvent); ok && len(ticks.Ticks) > 0 {
		ticks.Execution = f.sub.ExecutionCoverage(ticks.Ticks[0].Symbol, feed.SubTicker)
		ticks.Execution.Verified = ticks.Execution.Verified && ticks.Ticks[0].SourceRef().Connection == f.cli.captureGeneration.Load()
		ev = ticks
	}
	if bars, ok := ev.(feed.Bars1mEvent); ok && len(bars.Bars) > 0 {
		bars.Execution = f.sub.ExecutionCoverage(bars.Bars[0].Symbol, feed.SubKL1m)
		bars.Execution.Verified = bars.Execution.Verified && bars.Bars[0].Source.Connection == f.cli.captureGeneration.Load()
		ev = bars
	}
	if book, ok := ev.(feed.BookEvent); ok {
		coverage := f.sub.ExecutionCoverage(book.Book.Symbol, feed.SubBook)
		book.ExecutionVerified = coverage.Verified && (!book.Seed || book.ExecutionRevision == coverage.Revision) && f.cli != nil && book.Book.Source.Connection == f.cli.captureGeneration.Load() &&
			book.Book.Source.ReceiptMs >= coverage.SinceMs
		book.ExecutionRevision = coverage.Revision
		ev = book
	}
	select {
	case f.events <- ev:
		f.recordRoute(ev, "delivered_to_feed")
	case <-ctx.Done():
		f.recordRoute(ev, "canceled_before_feed_delivery")
	}
}

func (f *OpenDFeed) BookLoss() uint64 { return f.cli.pushDrops.Load() }

func (f *OpenDFeed) TrailBookCoverage(symbol string) uint64 {
	coverage := f.sub.ExecutionCoverage(symbol, feed.SubBook)
	if !coverage.Verified {
		return 0
	}
	return coverage.Revision
}

func (f *OpenDFeed) recordRoute(ev feed.Event, disposition string) {
	if f.cli == nil || f.cli.opt.Recorder == nil {
		return
	}
	ref := feed.EventSource(ev)
	if ref.Run == "" {
		return
	}
	count := 1
	seed := false
	if ticks, ok := ev.(feed.TicksEvent); ok {
		count = len(ticks.Ticks)
		seed = ticks.Seed
	}
	f.cli.opt.Recorder.Record(feed.Recording{Kind: "routing", Source: ref, Data: struct {
		Disposition string
		Count       int
		Seed        bool
	}{disposition, count, seed}})
}

func (f *OpenDFeed) pump(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case frame := <-f.cli.Pushes():
			if frame.Source.Connection != 0 && frame.Source.Connection != f.cli.captureGeneration.Load() {
				continue
			}
			evs, err := DecodePush(frame)
			if err != nil {
				if f.cli.opt.Recorder != nil {
					f.cli.opt.Recorder.Record(feed.Recording{Kind: "routing", Source: frame.Source, Data: struct{ Disposition string }{"push_decode_failed"}})
				}
				f.mu.Lock()
				f.decodeFails++
				n := f.decodeFails
				f.mu.Unlock()
				if n%100 == 1 { // log the 1st, 101st, ... — visible, never spammy
					slog.Warn("push decode failure", "protoID", frame.ProtoID, "total", n, "err", err)
				}
				f.emit(ctx, feed.DataGapEvent{})
				continue
			}
			for _, ev := range evs {
				f.emitPush(ctx, ev)
			}
		}
	}
}

func (f *OpenDFeed) stateLoop(ctx context.Context) {
	hadConnection := false
	var resyncWG sync.WaitGroup
	var resyncCancel context.CancelFunc
	defer func() {
		if resyncCancel != nil {
			resyncCancel()
		}
		resyncWG.Wait()
	}()
	for {
		select {
		case <-ctx.Done():
			return
		case st := <-f.cli.State():
			switch st {
			case ConnDown:
				if resyncCancel != nil {
					resyncCancel()
					resyncCancel = nil
				}
				f.sub.ConnectionDown()
				f.emit(ctx, feed.ConnDownEvent{})
			case ConnUp:
				if f.sub.opt.OvernightData && !supportsAllQuoteSessions(f.cli) {
					slog.Warn("OpenD version does not support overnight stock data; using pre/post", "serverVersion", f.cli.ServerVer())
				}
				reconnect := hadConnection
				hadConnection = true
				started := f.clk.Now()
				if resyncCancel != nil {
					resyncCancel()
				}
				resyncCtx, cancel := context.WithCancel(ctx)
				resyncCancel = cancel
				f.emit(ctx, feed.ConnUpEvent{})
				resyncWG.Go(func() { f.resyncConnection(resyncCtx, started, reconnect) })
			}
		}
	}
}

func (f *OpenDFeed) resyncConnection(ctx context.Context, started time.Time, reconnect bool) {
	desired := f.sub.DesiredSymbols()
	f.mu.Lock()
	for symbol, subs := range desired {
		if containsSub(subs, feed.SubTicker) {
			f.tickerGated[symbol] = true
		}
	}
	f.mu.Unlock()
	f.requestQuotaRefresh()
	if err := f.sub.ResubscribeAll(ctx); err != nil {
		if ctx.Err() == nil {
			slog.Error("resubscribe after reconnect failed", "err", err)
		}
		return
	}
	active := f.sub.ActiveSymbols()
	f.mu.Lock()
	for symbol, subs := range desired {
		if containsSub(subs, feed.SubTicker) && !containsSub(active[symbol], feed.SubTicker) {
			delete(f.tickerGated, symbol)
			delete(f.tickerLive, symbol)
		}
	}
	for symbol, subs := range active {
		if containsSub(subs, feed.SubTicker) {
			f.tickerGated[symbol] = true
		}
	}
	f.mu.Unlock()
	for symbol, subs := range active {
		f.seed(ctx, seedJob{symbol: symbol, subs: subs, enqueuedAt: f.clk.Now(), force: true})
	}
	if ctx.Err() != nil {
		return
	}
	f.emit(ctx, feed.ResyncedEvent{})
	if reconnect {
		slog.Info("opend resynced", "symbols", len(active), "elapsed", f.clk.Now().Sub(started).Round(time.Millisecond))
	}
}

func containsSub(subs []feed.SubType, want feed.SubType) bool {
	for _, sub := range subs {
		if sub == want {
			return true
		}
	}
	return false
}

func (f *OpenDFeed) seedWorker(ctx context.Context, queue <-chan seedJob) {
	for {
		select {
		case <-ctx.Done():
			return
		case job := <-queue:
			f.seed(ctx, job)
		}
	}
}

func (f *OpenDFeed) optionalBookSeedWorker(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case symbol := <-f.optionalBookSeedq:
			// Separate admission and seed state keep ordinary BOOK work free
			// to run at foreground priority while this background read waits.
			coverage := f.sub.ExecutionCoverage(symbol, feed.SubBook)
			book, err := seedRetry(WithBackgroundRequest(ctx), f.clk, func() (feed.Book, error) { return f.bf.bookSnapshot(WithBackgroundRequest(ctx), symbol) })
			if err != nil {
				if f.cli.opt.Recorder != nil {
					f.cli.opt.Recorder.Record(feed.Recording{Kind: "book_seed_gap", Symbol: symbol, Data: struct{ Reason string }{"optional snapshot failed or canceled"}})
				}
				continue
			}
			f.emit(ctx, feed.BookEvent{Book: book, Seed: true, ExecutionRevision: coverage.Revision})
		}
	}
}

// seedRetryAttempts and seedRetryDelay bound seed's retry-on-error window.
// Seeds are queued after subscription acknowledgement, but the real-time
// cache can still briefly lack data. Short retries cover that remaining window.
const (
	seedRetryAttempts = 5
	seedRetryDelay    = 300 * time.Millisecond
)

// seedRetry calls fn until it succeeds or seedRetryAttempts is exhausted,
// waiting seedRetryDelay (via clk, so tests drive it with a fake clock)
// between tries. It aborts immediately on ctx.Done() rather than waiting out
// the remaining attempts.
func seedRetry[T any](ctx context.Context, clk clock.Clock, fn func() (T, error)) (T, error) {
	var (
		v   T
		err error
	)
	for attempt := 0; attempt < seedRetryAttempts; attempt++ {
		v, err = fn()
		if err == nil {
			return v, nil
		}
		if attempt == seedRetryAttempts-1 {
			return v, err
		}
		select {
		case <-clk.After(seedRetryDelay):
		case <-ctx.Done():
			return v, ctx.Err()
		}
	}
	return v, err
}

// seed replays independent OpenD caches concurrently so a slow candle read
// cannot hold back book or ticker readiness. Each read goes through seedRetry: it's a
// quota-free real-time-cache lookup that can briefly lack data after the ack.
// Failures that survive every retry log and continue — a partial seed beats
// none, and the md core's dedup makes
// overlap harmless.
func (f *OpenDFeed) seed(ctx context.Context, job seedJob) {
	symbol, subs := job.symbol, job.subs
	startedAt := f.clk.Now()
	queueWait := startedAt.Sub(job.enqueuedAt)
	var barsDuration, bookDuration, ticksDuration, quoteDuration time.Duration
	var reads sync.WaitGroup
	has := func(want feed.SubType) bool {
		for _, s := range subs {
			if s == want {
				return true
			}
		}
		return false
	}
	// Claim every requested subtype before starting I/O. Otherwise a duplicate
	// worker can skip bars, claim ticks, and occupy the second foreground worker
	// while the focused job carrying book waits behind it.
	claimed := make(map[feed.SubType]bool, len(subs))
	for _, sub := range []feed.SubType{feed.SubKL1m, feed.SubBook, feed.SubTicker, feed.SubQuote} {
		if has(sub) {
			claimed[sub] = f.claimSeed(symbol, sub, job.force)
		}
	}
	if has(feed.SubTicker) && !claimed[feed.SubTicker] {
		f.mu.Lock()
		inFlight := f.seedStates[seedKey{symbol: symbol, sub: feed.SubTicker}].inFlight
		f.mu.Unlock()
		if !inFlight {
			f.finishTickerSeed(ctx, symbol, nil, true)
		}
	}
	if claimed[feed.SubKL1m] {
		reads.Go(func() {
			start := f.clk.Now()
			bars, err := seedRetry(ctx, f.clk, func() ([]feed.Bar, error) {
				return f.bf.cachedBars1m(ctx, symbol, maxAPIRows)
			})
			barsDuration = f.clk.Now().Sub(start)
			f.finishSeed(symbol, feed.SubKL1m, err == nil)
			if err != nil {
				slog.Warn("seed bars1m failed", "symbol", symbol, "err", err)
			} else if len(bars) > 0 {
				f.emit(ctx, feed.Bars1mEvent{Bars: bars, Seed: true})
			}
		})
	}
	if claimed[feed.SubBook] {
		reads.Go(func() {
			start := f.clk.Now()
			coverage := f.sub.ExecutionCoverage(symbol, feed.SubBook)
			book, err := seedRetry(ctx, f.clk, func() (feed.Book, error) {
				return f.bf.bookSnapshot(ctx, symbol)
			})
			bookDuration = f.clk.Now().Sub(start)
			f.finishSeed(symbol, feed.SubBook, err == nil)
			if err != nil {
				slog.Warn("seed book failed", "symbol", symbol, "err", err)
			} else {
				f.emit(ctx, feed.BookEvent{Book: book, Seed: true, ExecutionRevision: coverage.Revision})
			}
		})
	}
	if claimed[feed.SubTicker] {
		reads.Go(func() {
			start := f.clk.Now()
			ticks, err := seedRetry(ctx, f.clk, func() ([]feed.Tick, error) {
				return f.bf.recentTicks(ctx, symbol, maxAPIRows)
			})
			ticksDuration = f.clk.Now().Sub(start)
			if err != nil {
				slog.Warn("seed ticks failed", "symbol", symbol, "err", err)
			}
			f.finishTickerSeed(ctx, symbol, ticks, err == nil)
		})
	}
	if claimed[feed.SubQuote] {
		reads.Go(func() {
			start := f.clk.Now()
			q, err := seedRetry(ctx, f.clk, func() (feed.Quote, error) {
				return f.bf.quoteSnapshot(ctx, symbol)
			})
			quoteDuration = f.clk.Now().Sub(start)
			f.finishSeed(symbol, feed.SubQuote, err == nil)
			if err != nil {
				slog.Warn("seed quote failed", "symbol", symbol, "err", err)
			} else {
				f.emit(ctx, feed.QuoteEvent{Quote: q, Seed: true})
			}
		})
	}
	reads.Wait()
	if barsDuration == 0 && bookDuration == 0 && ticksDuration == 0 && quoteDuration == 0 {
		return
	}
	log := slog.Debug
	lane := "foreground"
	if job.background {
		lane = "background"
	}
	log("seed timing", "symbol", symbol, "lane", lane,
		"queueWait", queueWait, "bars", barsDuration, "book", bookDuration, "ticks", ticksDuration,
		"quote", quoteDuration, "total", f.clk.Now().Sub(job.enqueuedAt))
}

// CachedDaily waits for K_DAY subscription success, then issues one cache read.
// Concurrent chart loads for one symbol share that request.
func (f *OpenDFeed) CachedDaily(ctx context.Context, symbol string) ([]feed.Bar, error) {
	v, err, _ := f.dailyCacheGroup.Do(symbol, func() (any, error) {
		if err := f.sub.WaitActive(ctx, subKey{Symbol: symbol, Sub: feed.SubKLDay}); err != nil {
			return nil, err
		}
		return seedRetry(ctx, f.clk, func() ([]feed.Bar, error) {
			return f.bf.cachedDaily(ctx, symbol)
		})
	})
	if err != nil {
		return nil, err
	}
	return v.([]feed.Bar), nil
}

// HistoryBars spends history quota; guard new symbols against exhaustion and
// the configured history reserve. Symbols fetched within seven days are free.
// Concurrent calls for the same symbol, resolution and window coalesce
// into a single fetch via hbGroup, so quota is spent at most once per
// distinct request rather than once per caller.
func (f *OpenDFeed) HistoryBars(ctx context.Context, symbol string, res feed.Resolution, from, to time.Time) ([]feed.Bar, error) {
	key := fmt.Sprintf("%s|%d|%d|%d", symbol, res, from.UnixMilli(), to.UnixMilli())
	v, err, _ := f.hbGroup.Do(key, func() (any, error) {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-f.historyGate:
		}
		defer func() { f.historyGate <- struct{}{} }()
		f.historyMu.Lock()
		defer f.historyMu.Unlock()
		f.mu.Lock()
		last, ok := f.fetched[symbol]
		f.mu.Unlock()
		if !ok || f.clk.Now().Sub(last) > fetchDedupWindow {
			if f.historyObserved.IsZero() || f.clk.Now().Sub(f.historyObserved) > 75*time.Second || f.historyRemain-f.historySpent <= f.historyHeadroom {
				_, remain, err := f.bf.historyQuota(ctx)
				if err != nil {
					return nil, err
				}
				f.historyRemain, f.historyObserved, f.historySpent = remain, f.clk.Now(), 0
			}
			if f.historyRemain-f.historySpent <= f.historyHeadroom {
				slog.Warn("history quota reserve reached; deep backfill deferred", "symbol", symbol, "remain", f.historyRemain-f.historySpent, "reserve", f.historyHeadroom)
				return nil, ErrHistoryQuotaExhausted
			}
			f.historySpent++
		}
		bars, err := f.bf.historyBars(ctx, symbol, res, from, to)
		if err != nil {
			return nil, err
		}
		f.mu.Lock()
		f.fetched[symbol] = f.clk.Now()
		f.mu.Unlock()
		return bars, nil
	})
	if err != nil {
		return nil, err
	}
	return v.([]feed.Bar), nil
}

func (f *OpenDFeed) RecentTicks(ctx context.Context, symbol string, n int) ([]feed.Tick, error) {
	return f.bf.recentTicks(ctx, symbol, n)
}

func (f *OpenDFeed) CachedBars1m(ctx context.Context, symbol string, n int) ([]feed.Bar, error) {
	return f.bf.cachedBars1m(ctx, symbol, n)
}

// Tail1m returns the quota-free recent 1m window (≤1,000 bars) from moomoo's
// Qot_GetKL cache. It requires an active K_1M subscription; OpenD rejects the
// read otherwise, surfacing as an error the backfill orchestrator treats as
// "skip the tail step". Implements backfill.TailFetcher.
func (f *OpenDFeed) Tail1m(ctx context.Context, symbol string) ([]feed.Bar, error) {
	if err := f.sub.WaitActive(ctx, subKey{Symbol: symbol, Sub: feed.SubKL1m}); err != nil {
		return nil, err
	}
	return seedRetry(ctx, f.clk, func() ([]feed.Bar, error) {
		return f.bf.cachedBars1m(ctx, symbol, maxAPIRows)
	})
}

func (f *OpenDFeed) BookSnapshot(ctx context.Context, symbol string) (feed.Book, error) {
	return f.bf.bookSnapshot(ctx, symbol)
}

func (f *OpenDFeed) QuoteSnapshot(ctx context.Context, symbol string) (feed.Quote, error) {
	return f.bf.quoteSnapshot(ctx, symbol)
}

// Validate confirms a symbol exists before the UI commits a panel load. It is
// subscription-free and quota-free (Qot_GetSecuritySnapshot). Positive results
// are cached for the process lifetime; negatives are not (an intraday listing
// must not be locked out). Returns feed.ErrUnknownSymbol or
// feed.ErrFeedUnavailable on failure.
func (f *OpenDFeed) Validate(ctx context.Context, symbol string) error {
	f.mu.Lock()
	_, ok := f.validated[symbol]
	f.mu.Unlock()
	if ok {
		return nil
	}
	start := time.Now()
	_, err, shared := f.validateGroup.Do(symbol, func() (any, error) {
		probeCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		if err := f.bf.securityExists(probeCtx, symbol); err != nil {
			return nil, err
		}
		f.mu.Lock()
		f.validated[symbol] = struct{}{}
		f.mu.Unlock()
		return struct{}{}, nil
	})
	slog.Debug("symbol validation timing", "symbol", symbol, "elapsed", time.Since(start).Round(time.Millisecond), "shared", shared, "err", err)
	return err
}

var _ feed.Feed = (*OpenDFeed)(nil)
