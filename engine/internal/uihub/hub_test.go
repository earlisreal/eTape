package uihub

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/earlisreal/eTape/engine/internal/clock"
	"github.com/earlisreal/eTape/engine/internal/exec"
	"github.com/earlisreal/eTape/engine/internal/feed"
	"github.com/earlisreal/eTape/engine/internal/md"
	"github.com/earlisreal/eTape/engine/internal/session"
	"github.com/earlisreal/eTape/engine/internal/uihub/wsmsg"
)

type fakeClient struct {
	mu          sync.Mutex
	nid         uint64
	frames      [][]byte
	full        bool
	closed      bool
	closeCode   int
	closeReason string
}

func (c *fakeClient) id() uint64 { return c.nid }

// enqueue records the frame regardless of ck: outbound coalescing is the real
// *conn's outbox job (exercised in conn_test.go via a real conn + blockable
// socket), not the hub's -- the hub only decides the ck and hands identical
// bytes to every subscribed client, which is what these hub-level tests assert.
func (c *fakeClient) enqueue(b []byte, _ string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.full {
		return false
	}
	c.frames = append(c.frames, append([]byte(nil), b...))
	return true
}
func (c *fakeClient) close() { c.closeWith(1000, "closing") }
func (c *fakeClient) closeWith(code int, reason string) {
	c.mu.Lock()
	c.closed = true
	c.closeCode = code
	c.closeReason = reason
	c.mu.Unlock()
}
func (c *fakeClient) got() [][]byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([][]byte(nil), c.frames...)
}

type queuedClient struct {
	fakeClient
	queue *outbox
}

func (c *queuedClient) enqueue(b []byte, key string) bool { return c.queue.enqueue(b, key) }

func decodeKindTopic(t *testing.T, b []byte) (kind string, topic string) {
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	k, _ := m["kind"].(string)
	tp, _ := m["topic"].(string)
	return k, tp
}

func newTestHub(clk clock.Clock) *Hub {
	m := newMirror(nil, wsmsg.GlobalLimitsView{}, 200, 200, 500, 500, 500)
	return NewHub(clk, HubConfig{
		MDInterval: 33 * time.Millisecond, AccountInterval: 250 * time.Millisecond,
		PositionInterval: 100 * time.Millisecond, Buf: 64,
	}, m)
}

func TestHubShutdownUsesCleanCloseReason(t *testing.T) {
	clk := clock.NewFake(time.UnixMilli(0))
	h := newTestHub(clk)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = h.Run(ctx); close(done) }()

	c := &fakeClient{nid: 1}
	h.Register(c)
	syncHub(h)
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("hub did not stop")
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.closed || c.closeCode != 1001 || c.closeReason != "engine stopped" {
		t.Fatalf("close = (%v, %d, %q), want (true, 1001, %q)", c.closed, c.closeCode, c.closeReason, "engine stopped")
	}
}

func TestHubRestartUsesReconnectCloseReason(t *testing.T) {
	clk := clock.NewFake(time.UnixMilli(0))
	h := newTestHub(clk)
	ctx, cancel := context.WithCancelCause(context.Background())
	done := make(chan struct{})
	go func() { _ = h.Run(ctx); close(done) }()

	c := &fakeClient{nid: 1}
	h.Register(c)
	syncHub(h)
	cancel(ErrRestarting)
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("hub did not stop")
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.closed || c.closeCode != 1000 || c.closeReason != "restarting" {
		t.Fatalf("close = (%v, %d, %q), want (true, 1000, %q)", c.closed, c.closeCode, c.closeReason, "restarting")
	}
}

// syncHub is a test-only barrier: it blocks until the hub's Run loop has
// drained and processed every message sent before this call, letting tests
// assert on hub-side effects deterministically instead of sleeping.
func syncHub(h *Hub) { h.sync() }

func TestHubSubscribeSendsSnapshotThenCoalescedDelta(t *testing.T) {
	clk := clock.NewFake(time.UnixMilli(0))
	h := newTestHub(clk)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = h.Run(ctx) }()

	c := &fakeClient{nid: 1}
	h.Register(c)
	// seed a quote before subscribe so the snapshot is non-empty
	h.PublishMD(md.QuoteUpdate{Quote: feed.Quote{Symbol: "US.AAPL", Last: 3.47, TsMs: 1}})
	syncHub(h) // barrier: ensure the publish was applied (see helper note)
	h.Subscribe(c, wsmsg.TopicQuote)
	syncHub(h)

	// snapshot should have arrived (kind:snapshot, topic md.quote)
	frames := c.got()
	if len(frames) == 0 {
		t.Fatal("expected a snapshot frame after subscribe")
	}
	k, tp := decodeKindTopic(t, frames[0])
	if k != "snapshot" || tp != "md.quote" {
		t.Fatalf("first frame should be md.quote snapshot, got %s/%s", k, tp)
	}

	// a new quote should NOT broadcast until the md ticker fires (keep-latest coalescing)
	h.PublishMD(md.QuoteUpdate{Quote: feed.Quote{Symbol: "US.AAPL", Last: 3.50, TsMs: 2}})
	syncHub(h)
	before := len(c.got())
	clk.Advance(33 * time.Millisecond) // fire md ticker
	syncHub(h)
	after := c.got()
	if len(after) <= before {
		t.Fatalf("expected a coalesced delta after md tick; before=%d after=%d", before, len(after))
	}
	k, tp = decodeKindTopic(t, after[len(after)-1])
	if k != "delta" || tp != "md.quote" {
		t.Fatalf("last frame should be md.quote delta, got %s/%s", k, tp)
	}
}

func TestHubIndicatorReadyTargetsOwnerWithExactInstanceID(t *testing.T) {
	clk := clock.NewFake(time.UnixMilli(0))
	h := newTestHub(clk)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = h.Run(ctx) }()

	c := &fakeClient{nid: 1}
	other := &fakeClient{nid: 2}
	h.Register(c)
	h.Register(other)
	h.Subscribe(c, wsmsg.TopicSysEvents)
	h.Subscribe(other, wsmsg.TopicSysEvents)
	h.EnsureIndicator(c.id(), "panel-a:VWAP-0", md.IndicatorSpec{})
	h.EnsureIndicator(other.id(), "panel-a:VWAP-0", md.IndicatorSpec{})
	syncHub(h)
	otherBefore := len(other.got())
	h.PublishMD(md.IndicatorReadyUpdate{Symbol: "US.AAPL", InstanceID: "1/panel-a:VWAP-0"})
	syncHub(h)
	if got := len(other.got()); got != otherBefore {
		t.Fatalf("other window received %d extra events", got-otherBefore)
	}

	for _, frame := range c.got() {
		var msg struct {
			Kind    string          `json:"kind"`
			Topic   string          `json:"topic"`
			Payload json.RawMessage `json:"payload"`
		}
		if err := json.Unmarshal(frame, &msg); err != nil || msg.Topic != string(wsmsg.TopicSysEvents) || msg.Kind != "delta" {
			continue
		}
		var event wsmsg.SysEvent
		if err := json.Unmarshal(msg.Payload, &event); err == nil && event.Kind == "indicator-ready" {
			if event.Detail != "panel-a:VWAP-0" {
				t.Fatalf("indicator-ready detail = %q, want exact instance ID", event.Detail)
			}
			return
		}
	}
	t.Fatal("subscribed sys.events consumer received no indicator-ready event")
}

func TestHubConnUpdateBroadcastsFeedState(t *testing.T) {
	clk := clock.NewFake(time.UnixMilli(0))
	h := newTestHub(clk)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = h.Run(ctx) }()

	c := &fakeClient{nid: 1}
	h.Register(c)
	h.Subscribe(c, wsmsg.TopicSysEvents)
	syncHub(h)
	h.PublishMD(md.ConnUpdate{Up: true})
	h.PublishMD(md.ConnUpdate{Up: false})
	syncHub(h)

	var got []wsmsg.SysEvent
	for _, frame := range c.got() {
		var msg struct {
			Kind    string          `json:"kind"`
			Topic   string          `json:"topic"`
			Payload json.RawMessage `json:"payload"`
		}
		if err := json.Unmarshal(frame, &msg); err != nil || msg.Topic != string(wsmsg.TopicSysEvents) || msg.Kind != "delta" {
			continue
		}
		var event wsmsg.SysEvent
		if err := json.Unmarshal(msg.Payload, &event); err == nil && (event.Kind == "feed-up" || event.Kind == "feed-down") {
			got = append(got, event)
		}
	}
	if len(got) != 2 || got[0].Kind != "feed-up" || got[1].Kind != "feed-down" {
		t.Fatalf("feed events = %+v, want feed-up then feed-down", got)
	}
	if got[0].Detail != "moomoo OpenD feed connected" || got[1].Detail != "moomoo OpenD feed disconnected" {
		t.Fatalf("feed event details = %+v", got)
	}
}

func TestHubQueryChartWindowSkipBarsReturnsOnlyIndicators(t *testing.T) {
	clk := clock.NewFake(time.UnixMilli(0))
	h := newTestHub(clk)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = h.Run(ctx) }()

	c := &fakeClient{nid: 1}
	h.Register(c)
	h.EnsureIndicator(c.id(), "panel-a:VWAP-0", md.IndicatorSpec{})
	syncHub(h)
	for _, bucket := range []int64{1_000, 2_000, 3_000} {
		h.PublishMD(md.BarUpdate{Bar: md.Bar{
			Symbol: "US.AAPL", TF: session.TF1m, BucketMs: bucket, C: float64(bucket),
		}})
	}
	h.PublishMD(md.IndicatorUpdate{
		InstanceID: "1/panel-a:VWAP-0", SeriesKey: "1/panel-a:VWAP-0", Snapshot: true,
		Points: []md.Point{{TimeMs: 1_000, Value: 10}, {TimeMs: 2_000, Value: 11}, {TimeMs: 3_000, Value: 12}},
	})
	syncHub(h)

	args := wsmsg.QueryChartWindowArgs{
		Symbol: "US.AAPL", Timeframe: "1m", FromMs: 1_000, ToMs: 3_000,
		TailBars: 0, IndicatorSeriesKeys: []string{"panel-a:VWAP-0"}, SkipBars: true,
	}
	hydrated := h.QueryChartWindow(c.id(), args)
	if len(hydrated.Bars) != 0 {
		t.Fatalf("skipBars result returned %d bars, want none", len(hydrated.Bars))
	}
	if hydrated.FromMs != args.FromMs || hydrated.ToMs != args.ToMs {
		t.Fatalf("skipBars range = [%d,%d), want [%d,%d)", hydrated.FromMs, hydrated.ToMs, args.FromMs, args.ToMs)
	}
	if len(hydrated.Indicators) != 1 || len(hydrated.Indicators[0].Points) != 2 {
		t.Fatalf("skipBars indicators = %+v, want one range-filtered series", hydrated.Indicators)
	}

	args.SkipBars = false
	withBars := h.QueryChartWindow(c.id(), args)
	if len(withBars.Bars) != 2 {
		t.Fatalf("normal chart-window result returned %d bars, want 2", len(withBars.Bars))
	}
}

// TestHubBarSnapshotDoesNotLeakOntoBarsTopic verifies history snapshots remain
// command responses and never leak onto the live md.bars broadcast topic.
func TestHubBarSnapshotDoesNotLeakOntoBarsTopic(t *testing.T) {
	clk := clock.NewFake(time.UnixMilli(0))
	h := newTestHub(clk)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = h.Run(ctx) }()

	c := &fakeClient{nid: 1}
	h.Register(c)
	h.Subscribe(c, wsmsg.TopicBars)
	syncHub(h)
	before := len(c.got())

	const n = 500
	bars := make([]md.Bar, n)
	for i := range bars {
		bars[i] = md.Bar{Symbol: "US.AAPL", TF: session.TF1m, BucketMs: int64(i) * 60_000, C: float64(i)}
	}
	h.PublishMD(md.BarSnapshot{Symbol: "US.AAPL", TF: session.TF1m, Bars: bars})
	syncHub(h) // no mdTick.Advance: a coalesced delta would NOT appear yet

	after := c.got()
	if len(after) != before {
		t.Fatalf("history snapshot leaked onto md.bars topic: before=%d after=%d", before, len(after))
	}
}

// TestHubBarPrependDoesNotLeakOntoBarsTopic verifies older-history chunks
// remain command responses and never enter live broadcast staging.
func TestHubBarPrependDoesNotLeakOntoBarsTopic(t *testing.T) {
	clk := clock.NewFake(time.UnixMilli(0))
	h := newTestHub(clk)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = h.Run(ctx) }()

	c := &fakeClient{nid: 1}
	h.Register(c)
	h.Subscribe(c, wsmsg.TopicBars)
	syncHub(h)
	before := len(c.got())

	// The pan-triggered older-history chunk: bars strictly older than
	// anything already cached (mirrors SeedOlder1m's BarPrepend shape).
	older := []md.Bar{
		{Symbol: "US.AAPL", TF: session.TF1m, BucketMs: 1_000_000},
		{Symbol: "US.AAPL", TF: session.TF1m, BucketMs: 1_060_000},
	}
	h.PublishMD(md.BarPrepend{Symbol: "US.AAPL", TF: session.TF1m, Bars: older})
	syncHub(h) // no mdTick.Advance: a coalesced delta would NOT appear yet

	afterBatch := c.got()
	if len(afterBatch) != before {
		t.Fatalf("history prepend leaked onto md.bars topic: before=%d after=%d", before, len(afterBatch))
	}
	if len(h.pendKeep) != 0 {
		t.Fatalf("suppressed prepend entered pending broadcasts: %d", len(h.pendKeep))
	}
}

func TestHubExecOrdersBroadcastImmediately(t *testing.T) {
	clk := clock.NewFake(time.UnixMilli(0))
	h := newTestHub(clk)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = h.Run(ctx) }()

	c := &fakeClient{nid: 1}
	h.Register(c)
	h.Subscribe(c, wsmsg.TopicExecOrders)
	syncHub(h)
	base := len(c.got())
	h.PublishExec(exec.OrderUpdate{Order: exec.Order{Venue: "sim", ID: "ET1", Symbol: "US.AAPL", Status: exec.StatusSubmitted}})
	syncHub(h)
	// event-driven: no ticker advance needed
	frames := c.got()
	if len(frames) <= base {
		t.Fatalf("exec.orders must broadcast immediately, got %d frames", len(frames))
	}
	k, tp := decodeKindTopic(t, frames[len(frames)-1])
	if k != "delta" || tp != "exec.orders" {
		t.Fatalf("expected exec.orders delta, got %s/%s", k, tp)
	}
}

func TestHubSimulatorResetCutsOverBeforeNewExecutionsInEveryWindow(t *testing.T) {
	h := newTestHub(clock.NewFake(time.UnixMilli(0)))
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	go func() { _ = h.Run(ctx) }()
	connect := func(id uint64) *fakeClient {
		c := &fakeClient{nid: id}
		h.Register(c)
		for _, topic := range []wsmsg.Topic{wsmsg.TopicExecAccount, wsmsg.TopicExecOrders, wsmsg.TopicExecClosedOrders, wsmsg.TopicExecFills} {
			h.Subscribe(c, topic)
		}
		syncHub(h)
		return c
	}
	a, b := connect(1), connect(2)
	account := func(period string) exec.AccountUpdate {
		return exec.AccountUpdate{Account: exec.AccountSnapshot{Venue: "sim", Paper: &exec.PaperAccount{Period: period}}}
	}
	h.PublishExec(account("before"))
	sim := exec.Order{Venue: "sim", ID: "sim-order", Symbol: "US.TEST"}
	broker := exec.Order{Venue: "broker", ID: "broker-order", Symbol: "US.TEST"}
	h.PublishExec(exec.OrderUpdate{Order: sim})
	h.PublishExec(exec.ClosedOrderUpdate{ClosedOrder: exec.ClosedOrder{RowID: sim.ID, Order: sim}})
	h.PublishExec(exec.ClosedOrderUpdate{ClosedOrder: exec.ClosedOrder{RowID: broker.ID, Order: broker}})
	syncHub(h)
	aStart, bStart := len(a.got()), len(b.got())

	reset := account("after")
	reset.PaperReset = true
	h.PublishExec(reset)
	h.PublishExec(exec.FillUpdate{Fill: exec.Fill{Venue: "sim", Symbol: "US.TEST", Qty: 1, Price: 5,
		Paper: &exec.PaperExecution{ID: "new-fill", Period: "after"}}})
	syncHub(h)
	for _, frames := range [][][]byte{a.got()[aStart:], b.got()[bStart:]} {
		gotAccount := false
		gotFill := false
		for _, frame := range frames {
			kind, topic := decodeKindTopic(t, frame)
			switch wsmsg.Topic(topic) {
			case wsmsg.TopicExecAccount:
				gotAccount = kind == "snapshot" && strings.Contains(string(frame), `"period":"after"`)
			case wsmsg.TopicExecFills:
				gotFill = true
				if !gotAccount {
					t.Fatalf("new fill arrived before the account cutover: %s", frame)
				}
			}
			if strings.Contains(string(frame), "sim-order") {
				t.Fatalf("reset republished an old order: %s", frame)
			}
		}
		if !gotAccount || !gotFill {
			t.Fatalf("window did not receive the reset and new fill: %q", frames)
		}
	}
	reopened := connect(3)
	snapshots := ""
	for _, frame := range reopened.got() {
		snapshots += string(frame)
	}
	if strings.Contains(snapshots, "sim-order") || !strings.Contains(snapshots, "broker-order") ||
		!strings.Contains(snapshots, "new-fill") {
		t.Fatalf("reconnect snapshots contain the wrong history: %s", snapshots)
	}
}

func TestSimulatorResetFencesAccountAndPositionCoalescing(t *testing.T) {
	h := newTestHub(clock.NewFake(time.UnixMilli(0)))
	c := &queuedClient{fakeClient: fakeClient{nid: 1}, queue: newOutbox(16)}
	h.clients[c] = map[wsmsg.Topic]bool{wsmsg.TopicExecAccount: true, wsmsg.TopicExecPositions: true}
	project := func(period string, reset bool, qty float64) {
		h.handleExec(exec.AccountUpdate{PaperReset: reset, Account: exec.AccountSnapshot{
			Venue: "sim", Paper: &exec.PaperAccount{Period: period}, Equity: 10000 - qty,
		}})
		h.flushAcct()
		if !reset {
			h.handleExec(exec.PositionUpdate{Position: exec.Position{Venue: "sim", Symbol: "US.TEST", Qty: qty}})
			h.broadcast(h.posLatest, false)
		}
	}
	project("before", false, 1)
	project("after", true, 0)
	project("after", false, 2)
	for _, want := range []struct{ kind, topic, payload string }{
		{"delta", "exec.account", `"period":"before"`},
		{"delta", "exec.positions", `"qty":1`},
		{"snapshot", "exec.account", `"period":"after"`},
		{"snapshot", "exec.positions", `"payload":[]`},
		{"delta", "exec.account", `"equity":9998`},
		{"delta", "exec.positions", `"qty":2`},
	} {
		frame, ok := c.queue.pop()
		if !ok {
			t.Fatalf("missing frame %+v", want)
		}
		kind, topic := decodeKindTopic(t, frame)
		if kind != want.kind || topic != want.topic || !strings.Contains(string(frame), want.payload) {
			t.Fatalf("got %s, want %+v", frame, want)
		}
	}
}

// TestHubSyncBarrierOrdering reproduces the sync-ordering gap from review
// finding 1: PublishMD/PublishExec/Publish enqueue into buffered channels and
// return immediately, so if sync()'s barrier isn't airtight, Run's select
// could service the (also-ready) syncCh case before draining an
// already-queued publish, and a caller's post-sync() assertion would flake.
// Repeated under -race -count=N this pins the fix (drain-before-close) in
// place; without it this test is expected to flake under load.
func TestHubSyncBarrierOrdering(t *testing.T) {
	clk := clock.NewFake(time.UnixMilli(0))
	h := newTestHub(clk)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = h.Run(ctx) }()

	c := &fakeClient{nid: 1}
	h.Register(c)
	h.Subscribe(c, wsmsg.TopicExecOrders)
	syncHub(h)

	for i := 0; i < 200; i++ {
		base := len(c.got())
		h.PublishExec(exec.OrderUpdate{Order: exec.Order{
			Venue: "sim", ID: "ETsync", Symbol: "US.AAPL", Status: exec.StatusSubmitted,
		}})
		// No sleep, no yield: sync() must itself guarantee the publish above
		// has already been applied by the time it returns.
		syncHub(h)
		frames := c.got()
		if len(frames) <= base {
			t.Fatalf("iteration %d: publish immediately before sync() must be visible after it returns; base=%d got=%d", i, base, len(frames))
		}
	}
}

func TestHubPublicMethodsReturnPromptlyAfterShutdown(t *testing.T) {
	clk := clock.NewFake(time.UnixMilli(0))
	h := newTestHub(clk)
	ctx, cancel := context.WithCancel(context.Background())
	go func() { _ = h.Run(ctx) }()

	c := &fakeClient{nid: 1}
	h.Register(c)
	h.Subscribe(c, wsmsg.TopicExecOrders)
	syncHub(h)

	cancel() // trigger Run's ctx.Done() path, which returns without servicing other channels
	// give Run a moment to actually observe ctx.Done() and close h.closed
	<-h.closed

	calls := map[string]func(){
		"Register":    func() { h.Register(&fakeClient{nid: 2}) },
		"Unregister":  func() { h.Unregister(c) },
		"Subscribe":   func() { h.Subscribe(c, wsmsg.TopicQuote) },
		"Unsubscribe": func() { h.Unsubscribe(c, wsmsg.TopicExecOrders) },
		"PublishMD":   func() { h.PublishMD(md.QuoteUpdate{Quote: feed.Quote{Symbol: "US.AAPL", Last: 1, TsMs: 1}}) },
		"PublishExec": func() {
			h.PublishExec(exec.OrderUpdate{Order: exec.Order{Venue: "sim", ID: "ETshutdown", Status: exec.StatusSubmitted}})
		},
		"Publish": func() { h.Publish(wsmsg.TopicQuote, "US.AAPL", map[string]any{}) },
		"sync":    func() { h.sync() },
	}

	for name, call := range calls {
		done := make(chan struct{})
		go func() {
			call()
			close(done)
		}()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Fatalf("%s did not return within 1s after shutdown; goroutine leaked/blocked", name)
		}
	}
}

// TestOutboundCoalesceKeyRouting verifies every topic routes to the correct
// outbound lane: latest-wins topics get a non-empty coalesce key at the right
// granularity (per-symbol/venue/session/single-slot), every event topic stays
// lossless (""), and a snapshot of ANY topic is always lossless.
func TestOutboundCoalesceKeyRouting(t *testing.T) {
	tests := []struct {
		name string
		s    staged
		snap bool
		want string
	}{
		{"quote delta -> per symbol", staged{Topic: wsmsg.TopicQuote, Payload: wsmsg.Quote{Symbol: "US.AAPL"}}, false, "d|q|US.AAPL"},
		{"book delta -> per symbol", staged{Topic: wsmsg.TopicBook, Payload: wsmsg.Book{Symbol: "US.AAPL"}}, false, "d|b|US.AAPL"},
		{"bar delta -> per symbol+tf+bucket", staged{Topic: wsmsg.TopicBars, Payload: wsmsg.Bar{Symbol: "US.AAPL", Timeframe: "1m", BucketStart: "T0"}}, false, "d|bar|US.AAPL|1m|T0"},
		{"account delta -> per venue", staged{Topic: wsmsg.TopicExecAccount, Payload: wsmsg.AccountRow{Venue: "alpaca"}}, false, "d|acct|alpaca"},
		{"positions delta -> single slot", staged{Topic: wsmsg.TopicExecPositions}, false, "d|exec.positions"},
		{"scanner.rank delta -> per session", staged{Topic: wsmsg.TopicScannerRank, Key: "sess1"}, false, "d|scanner.rank|sess1"},
		{"stock.detail delta -> per symbol", staged{Topic: wsmsg.TopicStockDetail, Key: "US.AAPL"}, false, "d|stock.detail|US.AAPL"},
		{"sys.health delta -> single slot", staged{Topic: wsmsg.TopicSysHealth}, false, "d|sys.health"},
		{"tape delta -> lossless", staged{Topic: wsmsg.TopicTape}, false, ""},
		{"orders delta -> lossless", staged{Topic: wsmsg.TopicExecOrders}, false, ""},
		{"fills delta -> lossless", staged{Topic: wsmsg.TopicExecFills}, false, ""},
		{"status delta -> lossless", staged{Topic: wsmsg.TopicExecStatus}, false, ""},
		{"sys.events delta -> lossless", staged{Topic: wsmsg.TopicSysEvents}, false, ""},
		{"news delta -> lossless", staged{Topic: wsmsg.TopicNews}, false, ""},
		{"scanner.hit delta -> lossless", staged{Topic: wsmsg.TopicScannerHit}, false, ""},
		{"config delta -> lossless", staged{Topic: wsmsg.TopicConfig}, false, ""},
		{"indicator delta -> lossless", staged{Topic: wsmsg.TopicIndicator}, false, ""},
		{"snapshot of a coalesceable topic -> lossless", staged{Topic: wsmsg.TopicQuote, Payload: wsmsg.Quote{Symbol: "US.AAPL"}}, true, ""},
		{"snapshot of scanner.rank -> lossless", staged{Topic: wsmsg.TopicScannerRank, Key: "sess1"}, true, ""},
		{"snapshot of stock.detail -> lossless", staged{Topic: wsmsg.TopicStockDetail, Key: "US.AAPL"}, true, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := outboundCoalesceKey(tt.s, tt.snap); got != tt.want {
				t.Fatalf("outboundCoalesceKey(%s, snap=%v) = %q, want %q", tt.s.Topic, tt.snap, got, tt.want)
			}
		})
	}
}

func TestScannerRefreshResultKeepsItsPlaceInASlowClientQueue(t *testing.T) {
	queue := newOutbox(8)
	rank := func(label string, payload wsmsg.ScannerRankPayload) {
		t.Helper()
		frame := staged{Topic: wsmsg.TopicScannerRank, Key: "main/scanner-a/rth", Payload: payload}
		if !queue.enqueue([]byte(label), outboundCoalesceKey(frame, false)) {
			t.Fatal("failed to queue Scanner rank")
		}
	}
	rank("prior board", wsmsg.ScannerRankPayload{})
	rank("refresh result", wsmsg.ScannerRankPayload{
		DeliveryRevision: 1,
		RefreshResult:    &wsmsg.ScannerRefreshResult{RequestID: "request"},
	})
	rank("first update", wsmsg.ScannerRankPayload{DeliveryRevision: 1})
	rank("latest update", wsmsg.ScannerRankPayload{DeliveryRevision: 1})
	for _, want := range []string{"prior board", "refresh result", "latest update"} {
		payload, ok := queue.pop()
		if !ok || string(payload) != want {
			t.Fatalf("received %q, want %q", payload, want)
		}
	}
}

func TestHubOverflowClosesClient(t *testing.T) {
	clk := clock.NewFake(time.UnixMilli(0))
	h := newTestHub(clk)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = h.Run(ctx) }()

	c := &fakeClient{nid: 1, full: true} // every enqueue fails
	h.Register(c)
	h.Subscribe(c, wsmsg.TopicExecOrders)
	syncHub(h)
	h.PublishExec(exec.OrderUpdate{Order: exec.Order{Venue: "sim", ID: "ET1", Status: exec.StatusSubmitted}})
	syncHub(h)
	c.mu.Lock()
	closed := c.closed
	c.mu.Unlock()
	if !closed {
		t.Fatal("a client whose queue is always full must be closed and dropped")
	}
}

// findUIDropDetail scans frames for a sys.events entry whose Kind is
// "ui-drop", returning its Detail string (and ok=true) if found. It checks
// both shapes a sys.events frame can take: a live delta (single SysEvent
// payload, emitUIDrop's own delivery) and a snapshot taken after the fact
// (payload is the accumulated []SysEvent, mirror.snapshotFrames' shape) --
// either is proof the event was recorded and is visible to this client.
func findUIDropDetail(t *testing.T, frames [][]byte) (string, bool) {
	t.Helper()
	for _, fr := range frames {
		var m struct {
			Kind    string          `json:"kind"`
			Topic   string          `json:"topic"`
			Payload json.RawMessage `json:"payload"`
		}
		if err := json.Unmarshal(fr, &m); err != nil || m.Topic != "sys.events" {
			continue
		}
		switch m.Kind {
		case "delta":
			var e wsmsg.SysEvent
			if err := json.Unmarshal(m.Payload, &e); err == nil && e.Kind == "ui-drop" {
				return e.Detail, true
			}
		case "snapshot":
			var events []wsmsg.SysEvent
			if err := json.Unmarshal(m.Payload, &events); err == nil {
				for _, e := range events {
					if e.Kind == "ui-drop" {
						return e.Detail, true
					}
				}
			}
		}
	}
	return "", false
}

// TestHubBroadcastOverflowEmitsUIDropSysEvent is the RED case for Task 1's
// broadcast() drop path: when enqueue fails for a subscribed client inside
// broadcast, the hub must still close+drop it (unchanged behavior) AND emit a
// ui-drop sys.events frame that reaches every other client subscribed to
// sys.events -- so a live session can confirm drops are happening without
// needing to reproduce a full-app reconnect first.
func TestHubBroadcastOverflowEmitsUIDropSysEvent(t *testing.T) {
	clk := clock.NewFake(time.UnixMilli(0))
	h := newTestHub(clk)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = h.Run(ctx) }()

	// dead starts healthy so its subscribe-triggered snapshot (exec.orders
	// always has one, even if empty) succeeds -- only flip it to always-fail
	// afterward, so the drop this test is isolating is unambiguously
	// broadcast()'s overflow path, not sendSnapshot()'s (covered separately
	// by TestHubSendSnapshotOverflowEmitsUIDropSysEvent).
	dead := &fakeClient{nid: 1}
	survivor := &fakeClient{nid: 2}
	h.Register(dead)
	h.Register(survivor)
	h.Subscribe(dead, wsmsg.TopicExecOrders)
	h.Subscribe(survivor, wsmsg.TopicSysEvents)
	syncHub(h)

	dead.mu.Lock()
	dead.full = true // every enqueue fails from now on
	dead.mu.Unlock()

	h.PublishExec(exec.OrderUpdate{Order: exec.Order{Venue: "sim", ID: "ET1", Status: exec.StatusSubmitted}})
	syncHub(h)

	dead.mu.Lock()
	closed := dead.closed
	dead.mu.Unlock()
	if !closed {
		t.Fatal("overflowing client must still be closed and dropped (unchanged behavior)")
	}

	detail, ok := findUIDropDetail(t, survivor.got())
	if !ok {
		t.Fatal("expected a ui-drop sys.events delta to reach the surviving subscribed client")
	}
	if !strings.Contains(detail, "dropped UI client 1:") || !strings.Contains(detail, "overflow") {
		t.Fatalf("expected detail to identify client 1 and an overflow reason, got %q", detail)
	}
}

// TestHubSendSnapshotOverflowEmitsUIDropSysEvent is the RED case for Task 1's
// sendSnapshot() drop path -- distinct code from broadcast(): a client whose
// very first snapshot frame can't be enqueued must be dropped (unchanged
// behavior) and also produce a ui-drop sys.events frame for survivors.
func TestHubSendSnapshotOverflowEmitsUIDropSysEvent(t *testing.T) {
	clk := clock.NewFake(time.UnixMilli(0))
	h := newTestHub(clk)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = h.Run(ctx) }()

	survivor := &fakeClient{nid: 1}
	h.Register(survivor)
	h.Subscribe(survivor, wsmsg.TopicSysEvents)
	syncHub(h)

	dead := &fakeClient{nid: 2, full: true} // every enqueue fails, including the snapshot frame
	h.Register(dead)
	syncHub(h)
	h.Subscribe(dead, wsmsg.TopicExecStatus) // exec.status always has an assembled snapshot
	syncHub(h)

	dead.mu.Lock()
	closed := dead.closed
	dead.mu.Unlock()
	if !closed {
		t.Fatal("a client whose snapshot enqueue fails must be closed and dropped (unchanged behavior)")
	}

	detail, ok := findUIDropDetail(t, survivor.got())
	if !ok {
		t.Fatal("expected a ui-drop sys.events delta to reach the surviving subscribed client")
	}
	if !strings.Contains(detail, "dropped UI client 2:") || !strings.Contains(detail, "overflow") {
		t.Fatalf("expected detail to identify client 2 and an overflow reason, got %q", detail)
	}
}

// TestHubWriteTimeoutDropEmitsUIDropSysEvent is the end-to-end case for the
// write-timeout drop path: conn_test.go's TestConnWriteTimeoutClosesConn
// already pins that a wedged peer's write times out and tears the conn down,
// but only asserts the conn closes -- not that the Hub actually turns it into
// a ui-drop sys.events frame for survivors. Unlike the overflow paths above
// (broadcast/sendSnapshot call emitUIDrop directly, from Run's own
// goroutine), a write timeout is detected in the conn's own writeLoop
// goroutine and crosses into Run via ReportUIDrop -> dropCh -> handleDrop --
// a genuinely different path that needs its own coverage. This drives a real
// conn through an actual write timeout and asserts a survivor subscribed to
// sys.events receives the resulting frame.
func TestHubWriteTimeoutDropEmitsUIDropSysEvent(t *testing.T) {
	clk := clock.NewFake(time.UnixMilli(0))
	h := newTestHub(clk)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = h.Run(ctx) }()

	survivor := &fakeClient{nid: 2}
	h.Register(survivor)
	h.Subscribe(survivor, wsmsg.TopicSysEvents)
	syncHub(h)

	sock := newFakeSocket()
	sock.block = true // every Write blocks until its ctx is done -- a wedged peer
	wedged := newConn(1, sock, h, &fakeCmd{}, fakeQuery{}, 8, 20*time.Millisecond)
	h.Register(wedged)
	go wedged.run(ctx)

	if !wedged.enqueue([]byte(`{"kind":"ping","t":1}`), "") {
		t.Fatal("enqueue should succeed immediately; the queue itself isn't full")
	}

	waitFor(t, func() bool { return connDone(wedged) })
	syncHub(h) // barrier: ReportUIDrop's dropCh send is drained and handleDrop applied

	detail, ok := findUIDropDetail(t, survivor.got())
	if !ok {
		t.Fatal("expected a ui-drop sys.events delta to reach the surviving subscribed client")
	}
	if !strings.Contains(detail, "dropped UI client 1:") || !strings.Contains(detail, "write timeout") {
		t.Fatalf("expected detail to identify client 1 and a write-timeout reason, got %q", detail)
	}
}
