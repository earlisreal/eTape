package exec

import (
	"context"
	"encoding/json"
	"errors"
	"math/rand"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/earlisreal/eTape/engine/internal/clock"
	"github.com/earlisreal/eTape/engine/internal/session"
)

type heldTestStore struct {
	mu     sync.Mutex
	events []EventEnvelope
}

func (s *heldTestStore) AppendExecEvent(env EventEnvelope, _ *FillRow) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	env.Seq = int64(len(s.events) + 1)
	s.events = append(s.events, env)
	return env.Seq, nil
}
func (s *heldTestStore) ReadExecEventsSince(fromMs int64) ([]EventEnvelope, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []EventEnvelope
	for _, env := range s.events {
		if env.TsMs >= fromMs {
			out = append(out, env)
		}
	}
	return out, nil
}
func (s *heldTestStore) ReadExecOrderHistoriesFor(ids []string) ([]EventEnvelope, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	wanted := make(map[string]bool, len(ids))
	for _, id := range ids {
		wanted[id] = true
	}
	var out []EventEnvelope
	for _, env := range s.events {
		if wanted[env.OrderID] {
			out = append(out, env)
		}
	}
	return out, nil
}
func (*heldTestStore) QueryFillsSince(context.Context, int64) ([]FillRow, error) { return nil, nil }

type heldTestBroker struct {
	fractional      bool
	ev              chan BrokerEvent
	submits         chan OrderRequest
	mu              sync.Mutex
	orders          map[string]Order
	positions       []Position
	flattenErr      error
	flattenRelease  <-chan struct{}
	submitErr       error
	submitBlockID   string
	submitRelease   <-chan struct{}
	replaceErr      error
	cancelErr       error
	cancelCalls     int
	snapshotStarted chan struct{}
	snapshotRelease <-chan struct{}
}

func newHeldTestBroker() *heldTestBroker {
	return &heldTestBroker{ev: make(chan BrokerEvent, 16), submits: make(chan OrderRequest, 8), orders: map[string]Order{}}
}
func (b *heldTestBroker) cancelCount() int { b.mu.Lock(); defer b.mu.Unlock(); return b.cancelCalls }
func (b *heldTestBroker) setPositions(positions []Position) {
	b.mu.Lock()
	b.positions = append([]Position(nil), positions...)
	b.mu.Unlock()
}
func (b *heldTestBroker) FractionalStockOrderReason(req OrderRequest) string {
	if !b.fractional || req.Session != SessionRTH {
		return "fixture requires regular hours for fractional shares"
	}
	return ""
}
func (*heldTestBroker) Capabilities() Capabilities { return Capabilities{FlattenAll: true} }
func (b *heldTestBroker) SubmitOrder(_ context.Context, req OrderRequest) (OrderAck, error) {
	b.mu.Lock()
	block := b.submitBlockID == req.ClientOrderID
	release := b.submitRelease
	b.mu.Unlock()
	if block {
		b.submits <- req
		<-release
	}
	b.mu.Lock()
	b.orders[req.ClientOrderID] = newOrderFromRequest(req, time.Now().UnixMilli())
	err := b.submitErr
	b.mu.Unlock()
	if !block {
		b.submits <- req
	}
	return OrderAck{OrderID: req.ClientOrderID, Accepted: err == nil}, err
}
func (b *heldTestBroker) ReplaceOrder(_ context.Context, id string, req ReplaceRequest) error {
	b.mu.Lock()
	err := b.replaceErr
	b.mu.Unlock()
	if err != nil {
		return err
	}
	b.ev <- OrderReplaced{V: "v", OID: id, NewQty: req.Qty, NewLimit: req.LimitPrice, NewStop: req.StopPrice, Ts: time.Now().UnixMilli()}
	return nil
}
func (b *heldTestBroker) CancelOrder(_ context.Context, id string) error {
	b.mu.Lock()
	b.cancelCalls++
	err := b.cancelErr
	if err != nil {
		b.mu.Unlock()
		return err
	}
	delete(b.orders, id)
	b.mu.Unlock()
	b.ev <- OrderCanceled{V: "v", OID: id, Ts: time.Now().UnixMilli()}
	return nil
}
func (*heldTestBroker) CancelAll(context.Context, string) error { return nil }
func (b *heldTestBroker) Flatten(ctx context.Context) error {
	b.mu.Lock()
	release, err := b.flattenRelease, b.flattenErr
	b.mu.Unlock()
	if release != nil {
		select {
		case <-release:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return err
}
func (*heldTestBroker) ResetBalance(context.Context, float64) error { return nil }
func (b *heldTestBroker) Snapshot(ctx context.Context) (AccountSnapshot, []Position, []Order, error) {
	b.mu.Lock()
	started, release := b.snapshotStarted, b.snapshotRelease
	b.mu.Unlock()
	if started != nil {
		select {
		case started <- struct{}{}:
		case <-ctx.Done():
			return AccountSnapshot{}, nil, nil, ctx.Err()
		}
	}
	if release != nil {
		select {
		case <-release:
		case <-ctx.Done():
			return AccountSnapshot{}, nil, nil, ctx.Err()
		}
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	orders := make([]Order, 0, len(b.orders))
	for _, o := range b.orders {
		orders = append(orders, o)
	}
	positions := append([]Position(nil), b.positions...)
	return AccountSnapshot{Venue: "v", BuyingPower: 100_000, AvailableCash: 100_000, TsMs: time.Now().UnixMilli()}, positions, orders, nil
}
func (b *heldTestBroker) Events() <-chan BrokerEvent { return b.ev }

type heldDemandStub struct {
	mu   sync.Mutex
	held map[string]string
}

func (d *heldDemandStub) Acquire(_ context.Context, id, symbol string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.held == nil {
		d.held = map[string]string{}
	}
	d.held[id] = symbol
	return nil
}
func (d *heldDemandStub) Release(id string) { d.mu.Lock(); defer d.mu.Unlock(); delete(d.held, id) }

func newHeldCore(t *testing.T, at time.Time) (*Core, *clock.Fake, *heldTestBroker, context.Context) {
	return newHeldCoreWithLiveAck(t, at, nil, nil, nil)
}

func newHeldCoreWithLiveAck(t *testing.T, at time.Time, identity, acknowledged, litAcknowledged map[VenueID]string) (*Core, *clock.Fake, *heldTestBroker, context.Context) {
	t.Helper()
	return newHeldCoreWithBroker(t, at, identity, acknowledged, litAcknowledged, newHeldTestBroker())
}

func newHeldCoreWithBroker(t *testing.T, at time.Time, identity, acknowledged, litAcknowledged map[VenueID]string, broker *heldTestBroker) (*Core, *clock.Fake, *heldTestBroker, context.Context) {
	t.Helper()
	clk := clock.NewFake(at)
	c := NewCore(CoreConfig{
		Venues: []VenueID{"v"}, Gate: GateConfig{
			Global: GlobalLimits{MaxDayLoss: 1000, MaxSymbolPositionValue: 1_000_000, MaxSymbolPositionShares: 1000},
			Venue:  map[VenueID]VenueLimits{"v": {MaxOrderValue: 100_000, MaxPositionValue: 1_000_000, MaxPositionShares: 1000, MaxOpenOrders: 10}},
		},
		Store: &heldTestStore{}, Brokers: map[VenueID]Broker{"v": broker}, Clock: clk, IDGen: NewOrderIDGen(clk, rand.New(rand.NewSource(1))),
		HeldStopLimitLiveIdentity: identity, HeldStopLimitAcknowledged: acknowledged,
		HeldLimitIfTouchedAcknowledged: litAcknowledged,
	})
	ctx, cancel := context.WithCancel(context.Background())
	if err := c.Recover(ctx); err != nil {
		cancel()
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() { defer close(done); _ = c.Run(ctx) }()
	t.Cleanup(func() { cancel(); <-done })
	if ack := c.Do(ConfigureHeldDemand{Demand: &heldDemandStub{}}); !ack.Accepted {
		t.Fatalf("configure held demand: %+v", ack)
	}
	if ack := c.Do(Arm{}); !ack.Accepted {
		t.Fatalf("arm: %+v", ack)
	}
	return c, clk, broker, ctx
}

func waitHeldOrder(t *testing.T, c *Core, id string, phase HeldPhase) Order {
	t.Helper()
	deadline := time.After(time.Second)
	for {
		select {
		case update := <-c.Updates():
			if got, ok := update.(OrderUpdate); ok && got.Order.ID == id && got.Order.Held != nil && got.Order.Held.Phase == phase {
				return got.Order
			}
		case <-deadline:
			t.Fatalf("timed out waiting for held %s phase: %+v", phase, c.order(id))
			return Order{}
		}
	}
}

func waitOrder(t *testing.T, c *Core, id string, match func(Order) bool) Order {
	t.Helper()
	deadline := time.After(time.Second)
	for {
		select {
		case update := <-c.Updates():
			if got, ok := update.(OrderUpdate); ok && got.Order.ID == id && match(got.Order) {
				return got.Order
			}
		case <-deadline:
			t.Fatal("timed out waiting for order update")
			return Order{}
		}
	}
}

func waitPosition(t *testing.T, c *Core, symbol string, qty float64) {
	t.Helper()
	deadline := time.After(time.Second)
	for {
		select {
		case update := <-c.Updates():
			if got, ok := update.(PositionUpdate); ok && got.Position.Symbol == symbol && got.Position.Qty == qty {
				return
			}
		case <-deadline:
			t.Fatalf("timed out waiting for %s position quantity %v", symbol, qty)
		}
	}
}

func waitPositionReadiness(t *testing.T, c *Core, venue VenueID, ready bool) {
	t.Helper()
	deadline := time.After(time.Second)
	for {
		select {
		case update := <-c.Updates():
			if got, ok := update.(PositionReadinessUpdate); ok && got.Venue == venue && got.Ready == ready {
				return
			}
		case <-deadline:
			t.Fatalf("timed out waiting for position readiness %v on %s", ready, venue)
		}
	}
}

func waitFlattenPending(t *testing.T, c *Core, venue VenueID, pending bool) {
	t.Helper()
	deadline := time.After(time.Second)
	for {
		select {
		case update := <-c.Updates():
			if got, ok := update.(FlattenPendingUpdate); ok && got.Venue == venue && got.Pending == pending {
				return
			}
		case <-deadline:
			t.Fatalf("timed out waiting for flatten pending %v on %s", pending, venue)
		}
	}
}

func eligible(seq int64, at time.Time, price float64) EligiblePrint {
	return EligiblePrint{Symbol: "AAPL", Price: price, TsMs: at.UnixMilli(), RecvTsMs: at.UnixMilli(), ReceiptMs: at.UnixMilli(), Seq: seq}
}

// Normal-market fixtures include explicit book evidence. Anomaly tests use
// raw FeedEligiblePrint/FeedTrailBook to control missing or conflicting evidence.
func feedProtectionBook(t *testing.T, c *Core, ctx context.Context, b TrailBook) {
	t.Helper()
	at := c.clk.Now().UnixMilli()
	if b.ReceiptMs == 0 {
		b.ReceiptMs = at
	}
	if b.BidTsMs == nil {
		b.BidTsMs = &at
	}
	if b.AskTsMs == nil {
		b.AskTsMs = &at
	}
	done := make(chan struct{})
	select {
	case c.printCh <- executionInput{Book: &b, Done: done}:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("book was not processed")
	}
}

func feedCorroboratedPrint(t *testing.T, c *Core, ctx context.Context, p EligiblePrint) {
	t.Helper()
	coverage := uint64(1)
	if d, ok := c.heldDemand.(BookCoverageController); ok {
		coverage = d.TrailBookCoverage(p.Symbol)
	}
	feedProtectionBook(t, c, ctx, TrailBook{Symbol: p.Symbol, Bid: p.Price, Ask: p.Price, Generation: 1, Coverage: coverage})
	done := make(chan struct{})
	select {
	case c.printCh <- executionInput{Print: p, Done: done}:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("print was not processed")
	}
}

func TestEngineHeldStopLimitPostsOneLimitOnlyAfterEligibleTrigger(t *testing.T) {
	now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
	c, clk, broker, ctx := newHeldCore(t, now)
	ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideBuy, Type: TypeStopLimit, TIF: TIFDay, Session: SessionAuto, Qty: 10, StopPrice: 101, LimitPrice: 101.5, RouteExpected: RouteEngineHeld})
	if !ack.Accepted {
		t.Fatalf("held submit: %+v", ack)
	}
	parent := waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
	if parent.Session != SessionExtended || parent.Held.DeadlineMs != session.Schedule(now).Open.UnixMilli() {
		t.Fatalf("bad held parent: %+v", parent)
	}
	select {
	case req := <-broker.submits:
		t.Fatalf("posted before trigger: %+v", req)
	default:
	}

	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, eligible(1, clk.Now(), 100))
	waitHeldOrder(t, c, ack.OrderID, HeldArmed)
	select {
	case req := <-broker.submits:
		t.Fatalf("posted before crossing: %+v", req)
	default:
	}

	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, eligible(2, clk.Now(), 101))
	activating := waitHeldOrder(t, c, ack.OrderID, HeldActivating)
	if activating.Held.ChildClientID != ack.OrderID {
		t.Fatalf("child identity not persisted on parent: %+v", activating.Held)
	}
	select {
	case req := <-broker.submits:
		if req.Type != TypeLimit || req.ClientOrderID != ack.OrderID || req.Qty != parent.Qty || req.LimitPrice != parent.LimitPrice || req.Session != SessionExtended {
			t.Fatalf("trigger child=%+v, parent=%+v", req, parent)
		}
	case <-time.After(time.Second):
		t.Fatal("trigger did not submit child")
	}
	broker.ev <- OrderAccepted{V: "v", OID: ack.OrderID, BrokerOrderID: "broker-child", Ts: clk.Now().UnixMilli()}
	working := waitHeldOrder(t, c, ack.OrderID, HeldWorking)
	if working.Type != TypeStopLimit || working.Held.ChildBrokerID != "broker-child" {
		t.Fatalf("parent identity/child link lost: %+v", working)
	}
	broker.ev <- OrderFilled{F: Fill{Venue: "v", OrderID: ack.OrderID, Symbol: "AAPL", Side: SideBuy, Qty: parent.Qty, Price: parent.LimitPrice, TsMs: clk.Now().UnixMilli()}, CumQty: parent.Qty, AvgPrice: parent.LimitPrice}
	terminal := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.Status == StatusFilled })
	if terminal.Held == nil || terminal.ExecutedQty != parent.Qty || terminal.LeavesQty != 0 {
		t.Fatalf("terminal child fill lost parent lifecycle: %+v", terminal)
	}
}

func TestEngineHeldStopUsesUsableDepthAtTheTrigger(t *testing.T) {
	for _, tc := range []struct {
		name   string
		asks   []float64
		gap    bool
		reject string
	}{
		{name: "closest ask from crossed book", asks: []float64{101.02, 101.08, 101.21}},
		{name: "missing ask levels", reject: "Ask 5 unavailable"},
		{name: "feed gap invalidates crossed book", asks: []float64{101.02}, gap: true, reject: "order book unavailable"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
			c, clk, broker, ctx := newHeldCore(t, now)
			const symbol = "US.AAPL"
			ack := c.Do(SubmitOrder{Venue: "v", Symbol: symbol, Side: SideBuy, Type: TypeStopLimit, TIF: TIFDay, Session: SessionAuto,
				Qty: 10, StopPrice: 101, LimitPrice: 101, RouteExpected: RouteEngineHeld, BookPrice: &BookPrice{Level: 5}})
			if !ack.Accepted {
				t.Fatalf("held submit: %+v", ack)
			}
			clk.Advance(time.Millisecond)
			book := TrailBook{Symbol: symbol, Generation: 1, Bid: 101.05, Asks: tc.asks}
			if len(tc.asks) > 0 {
				book.Ask = tc.asks[0]
			}
			feedProtectionBook(t, c, ctx, book)
			if tc.gap {
				feedProtectionBook(t, c, ctx, TrailBook{Symbol: symbol, Generation: 1, Gap: true})
			}
			print := eligible(1, clk.Now(), 101)
			print.Symbol = symbol
			c.FeedEligiblePrint(ctx, print)
			if tc.reject != "" {
				order := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.Status == StatusRejected })
				if order.RejectReason != tc.reject {
					t.Fatalf("reason = %q, want %q", order.RejectReason, tc.reject)
				}
				return
			}
			select {
			case req := <-broker.submits:
				if req.Type != TypeLimit || req.LimitPrice != 101.21 || req.ClientOrderID != ack.OrderID {
					t.Fatalf("unexpected book-priced child: %+v", req)
				}
			case <-time.After(time.Second):
				t.Fatal("trigger did not submit child")
			}
			clk.Advance(time.Millisecond)
			repeat := eligible(2, clk.Now(), 101.03)
			repeat.Symbol = symbol
			c.FeedEligiblePrint(ctx, repeat)
			feedProtectionBook(t, c, ctx, book)
			select {
			case req := <-broker.submits:
				t.Fatalf("repeat crossing submitted a second child: %+v", req)
			case <-time.After(30 * time.Millisecond):
			}
		})
	}
}

func TestCrossedBookStillRejectsLimitAndLimitIfTouched(t *testing.T) {
	now := time.Date(2026, 9, 30, 10, 0, 0, 0, session.Loc())
	c, clk, broker, ctx := newHeldCore(t, now)
	const symbol = "US.AAPL"
	feedProtectionBook(t, c, ctx, TrailBook{Symbol: symbol, Generation: 1, Bid: 101.05, Ask: 101.02,
		Asks: []float64{101.02}})
	order := SubmitOrder{Venue: "v", Symbol: symbol, Side: SideBuy, Type: TypeLimit, TIF: TIFDay,
		Qty: 1, BookPrice: &BookPrice{Level: 1}}
	if ack := c.Do(order); ack.Accepted || ack.Reason != "order book crossed" {
		t.Fatalf("immediate Limit: %+v", ack)
	}
	order.Type, order.StopPrice, order.LimitPrice = TypeLimitIfTouched, 101, 101
	order.RouteExpected, order.RouteDeadlineMs = RouteEngineHeld, session.Schedule(now).Close.UnixMilli()
	ack := c.Do(order)
	if !ack.Accepted {
		t.Fatalf("held Limit-if-Touched submit: %+v", ack)
	}
	clk.Advance(time.Millisecond)
	print := eligible(1, clk.Now(), 101)
	print.Symbol = symbol
	c.FeedEligiblePrint(ctx, print)
	rejected := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.Status == StatusRejected })
	if rejected.RejectReason != "order book crossed" {
		t.Fatalf("held Limit-if-Touched rejection: %s", rejected.RejectReason)
	}
	select {
	case req := <-broker.submits:
		t.Fatalf("unexpected child: %+v", req)
	default:
	}
}

func TestImmediateBookPriceSizesFromTheSubmittedLimit(t *testing.T) {
	now := time.Date(2026, 9, 30, 10, 0, 0, 0, session.Loc())
	c, clk, broker, ctx := newHeldCore(t, now)
	c.FeedTrailBook(ctx, TrailBook{Symbol: "US.AAPL", Generation: 1, ReceiptMs: clk.Now().UnixMilli(), Bids: []float64{9.90, 9.60, 9.45}})
	// Drain the execution lane through its public barrier before keypress.
	drained := make(chan struct{})
	c.printCh <- executionInput{Done: drained}
	<-drained
	ack := c.Do(SubmitOrder{Venue: "v", Symbol: "US.AAPL", Side: SideBuy, Type: TypeLimit, TIF: TIFDay, Session: SessionAuto,
		BookPrice:  &BookPrice{Level: 5, Side: "BID", Offset: LimitCushion{Value: -.02, Unit: "$"}},
		BookSizing: &BookSizing{Mode: "Dollar", Value: 95}})
	if !ack.Accepted {
		t.Fatalf("book submit: %+v", ack)
	}
	select {
	case req := <-broker.submits:
		if req.LimitPrice != 9.43 || req.Qty != 10 {
			t.Fatalf("unexpected book-priced order: %+v", req)
		}
	case <-time.After(time.Second):
		t.Fatal("hotkey did not submit order")
	}
}

func TestBookPriceWaitsForDepthClockToRecoverAfterRegression(t *testing.T) {
	now := time.Date(2026, 9, 30, 10, 0, 0, 0, session.Loc())
	c, clk, broker, ctx := newHeldCore(t, now)
	update := func(clockMs int64, price float64) {
		clk.Advance(time.Millisecond)
		c.FeedTrailBook(ctx, TrailBook{Symbol: "US.AAPL", Seed: clockMs == 10, Generation: 1,
			ReceiptMs: clk.Now().UnixMilli(), BidTsMs: &clockMs, Bids: []float64{price}})
		drained := make(chan struct{})
		c.printCh <- executionInput{Done: drained}
		<-drained
	}
	order := SubmitOrder{Venue: "v", Symbol: "US.AAPL", Side: SideBuy, Type: TypeLimit, TIF: TIFDay,
		Qty: 1, BookPrice: &BookPrice{Level: 1, Side: "BID"}}
	update(10, 9.90)
	update(8, 9.80)
	update(9, 9.81)
	if ack := c.Do(order); ack.Accepted {
		t.Fatal("depth older than the last usable provider clock was accepted")
	}
	update(11, 9.91)
	if ack := c.Do(order); !ack.Accepted {
		t.Fatalf("book did not recover: %+v", ack)
	}
	select {
	case req := <-broker.submits:
		if req.LimitPrice != 9.91 {
			t.Fatalf("unexpected book price: %+v", req)
		}
	case <-time.After(time.Second):
		t.Fatal("recovered book did not submit order")
	}
}

func TestBookPricePositionPercentageKeepsFractionalBuySizing(t *testing.T) {
	now := time.Date(2026, 9, 30, 10, 0, 0, 0, session.Loc())
	broker := newHeldTestBroker()
	broker.fractional = true
	c, clk, broker, ctx := newHeldCoreWithBroker(t, now, nil, nil, nil, broker)
	broker.ev <- BrokerPositions{V: "v", Positions: []Position{{Venue: "v", Symbol: "US.AAPL", Qty: 9, AvgPrice: 10}}}
	waitPosition(t, c, "US.AAPL", 9)
	c.FeedTrailBook(ctx, TrailBook{Symbol: "US.AAPL", Generation: 1, ReceiptMs: clk.Now().UnixMilli(), Asks: []float64{10.11}})
	drained := make(chan struct{})
	c.printCh <- executionInput{Done: drained}
	<-drained
	ack := c.Do(SubmitOrder{Venue: "v", Symbol: "US.AAPL", Side: SideBuy, Type: TypeLimit, TIF: TIFDay, Session: SessionRTH,
		BookPrice: &BookPrice{Level: 1, Side: "ASK"}, BookSizing: &BookSizing{Mode: "PositionFraction", Value: 50}})
	if !ack.Accepted {
		t.Fatalf("book submit: %+v", ack)
	}
	select {
	case req := <-broker.submits:
		if req.Qty != 4.5 {
			t.Fatalf("fractional quantity lost: %+v", req)
		}
	case <-time.After(time.Second):
		t.Fatal("book order did not submit")
	}
}

func TestEngineHeldLITActivatesAtAdmissionWhenFreshPriceAlreadyTouched(t *testing.T) {
	now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
	c, _, broker, ctx := newHeldCore(t, now)
	c.FeedEligiblePrint(ctx, eligible(1, now, 9))
	deadline := time.After(time.Second)
	for !c.PreviewEligiblePrint(ctx, "AAPL").Trusted {
		select {
		case <-deadline:
			t.Fatal("fresh eligible price was not accepted")
		default:
			time.Sleep(time.Millisecond)
		}
	}
	ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideBuy, Type: TypeLimitIfTouched,
		TIF: TIFDay, Session: SessionAuto, Qty: 2, StopPrice: 10, LimitPrice: 8,
		RouteExpected: RouteEngineHeld, RouteDeadlineMs: session.Schedule(now).Open.UnixMilli()})
	if !ack.Accepted {
		t.Fatalf("held LIT submit: %+v", ack)
	}
	parent := waitHeldOrder(t, c, ack.OrderID, HeldActivating)
	if parent.Type != TypeLimitIfTouched || parent.Session != SessionExtended || parent.LimitPrice != 8 {
		t.Fatalf("LIT parent changed intent or rejected independent limit: %+v", parent)
	}
	select {
	case req := <-broker.submits:
		if req.Type != TypeLimit || req.ClientOrderID != ack.OrderID || req.Qty != 2 || req.LimitPrice != 8 {
			t.Fatalf("LIT activation child = %+v", req)
		}
	case <-time.After(time.Second):
		t.Fatal("already-satisfied LIT did not activate immediately")
	}
}

func TestEngineHeldLITActivatesOnDirectionalEligiblePrintWithOneLimitChild(t *testing.T) {
	for _, tc := range []struct {
		name   string
		side   Side
		before float64
		after  float64
		limit  float64
	}{
		{name: "BUY dip", side: SideBuy, before: 11, after: 9, limit: 8},
		{name: "SELL rise", side: SideSell, before: 9, after: 11, limit: 12},
	} {
		t.Run(tc.name, func(t *testing.T) {
			now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
			c, clk, broker, ctx := newHeldCore(t, now)
			if tc.side == SideSell {
				broker.ev <- BrokerPositions{V: "v", Positions: []Position{{Venue: "v", Symbol: "AAPL", Qty: 5, AvgPrice: 10}}}
				waitPosition(t, c, "AAPL", 5)
			}
			ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: tc.side, Type: TypeLimitIfTouched,
				TIF: TIFDay, Session: SessionAuto, Qty: 2, StopPrice: 10, LimitPrice: tc.limit,
				RouteExpected: RouteEngineHeld, RouteDeadlineMs: session.Schedule(now).Open.UnixMilli()})
			if !ack.Accepted {
				t.Fatalf("held LIT submit: %+v", ack)
			}
			parent := waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
			clk.Advance(time.Millisecond)
			c.FeedEligiblePrint(ctx, eligible(1, clk.Now(), tc.before))
			armed := waitHeldOrder(t, c, ack.OrderID, HeldArmed)
			if armed.Type != TypeLimitIfTouched || armed.LimitPrice != tc.limit {
				t.Fatalf("armed LIT parent lost intent or fixed limit: %+v", armed)
			}
			select {
			case req := <-broker.submits:
				t.Fatalf("untouched LIT submitted early: %+v", req)
			default:
			}

			clk.Advance(time.Millisecond)
			c.FeedEligiblePrint(ctx, eligible(2, clk.Now(), tc.after))
			activating := waitHeldOrder(t, c, ack.OrderID, HeldActivating)
			if activating.Held.ChildClientID != ack.OrderID || activating.Type != TypeLimitIfTouched || activating.LimitPrice != parent.LimitPrice {
				t.Fatalf("trigger changed parent identity or fixed limit: %+v", activating)
			}
			select {
			case req := <-broker.submits:
				if req.Type != TypeLimit || req.ClientOrderID != ack.OrderID || req.Qty != 2 || req.LimitPrice != tc.limit {
					t.Fatalf("activation child = %+v", req)
				}
			case <-time.After(time.Second):
				t.Fatal("LIT trigger did not submit its linked LIMIT")
			}
		})
	}
}

func TestEngineHeldLITTriggerEditActivatesFromFreshEligiblePrice(t *testing.T) {
	now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
	c, clk, broker, ctx := newHeldCore(t, now)
	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, eligible(1, clk.Now(), 9))
	deadline := time.After(time.Second)
	for preview := c.PreviewEligiblePrint(ctx, "AAPL"); !preview.Trusted || preview.TsMs != clk.Now().UnixMilli(); preview = c.PreviewEligiblePrint(ctx, "AAPL") {
		select {
		case <-deadline:
			t.Fatal("fresh eligible price was not available for trigger edit")
		default:
			time.Sleep(time.Millisecond)
		}
	}
	ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideBuy, Type: TypeLimitIfTouched,
		TIF: TIFDay, Session: SessionAuto, Qty: 2, StopPrice: 8, LimitPrice: 12,
		RouteExpected: RouteEngineHeld, RouteDeadlineMs: session.Schedule(now).Open.UnixMilli()})
	if !ack.Accepted {
		t.Fatalf("held LIT submit: %+v", ack)
	}
	waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
	if edited := c.Do(ReplaceOrder{Venue: "v", OrderID: ack.OrderID, StopPrice: 9}); !edited.Accepted {
		t.Fatalf("trigger edit: %+v", edited)
	}
	activating := waitHeldOrder(t, c, ack.OrderID, HeldActivating)
	if activating.StopPrice != 9 || activating.LimitPrice != 12 {
		t.Fatalf("trigger edit changed the wrong price: %+v", activating)
	}
	select {
	case req := <-broker.submits:
		if req.Type != TypeLimit || req.LimitPrice != 12 || req.ClientOrderID != ack.OrderID {
			t.Fatalf("edited-trigger child = %+v", req)
		}
	case <-time.After(time.Second):
		t.Fatal("fresh already-satisfied trigger edit did not activate")
	}
}

func TestEngineHeldLITRechecksSellAvailabilityAtTrigger(t *testing.T) {
	now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
	c, clk, broker, ctx := newHeldCore(t, now)
	broker.ev <- BrokerPositions{V: "v", Positions: []Position{{Venue: "v", Symbol: "AAPL", Qty: 5, AvgPrice: 10}}}
	waitPosition(t, c, "AAPL", 5)
	ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideSell, Type: TypeLimitIfTouched,
		TIF: TIFDay, Session: SessionAuto, Qty: 4, StopPrice: 10, LimitPrice: 12,
		RouteExpected: RouteEngineHeld, RouteDeadlineMs: session.Schedule(now).Open.UnixMilli()})
	if !ack.Accepted {
		t.Fatalf("held LIT submit: %+v", ack)
	}
	waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, eligible(1, clk.Now(), 9))
	waitHeldOrder(t, c, ack.OrderID, HeldArmed)
	broker.ev <- BrokerPositions{V: "v", Positions: []Position{{Venue: "v", Symbol: "AAPL", Qty: 3, AvgPrice: 10}}}
	waitPosition(t, c, "AAPL", 3)
	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, eligible(2, clk.Now(), 11))
	rejected := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.Status == StatusRejected })
	if !strings.Contains(rejected.RejectReason, "sell quantity exceeds uncommitted long position") {
		t.Fatalf("changed SELL availability rejection = %q", rejected.RejectReason)
	}
	select {
	case req := <-broker.submits:
		t.Fatalf("LIT activated after available shares fell below its quantity: %+v", req)
	default:
	}
}

func TestEngineHeldLITIgnoresStalePriceAndPausesAcrossFeedGap(t *testing.T) {
	now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
	c, clk, broker, ctx := newHeldCore(t, now)
	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, eligible(1, clk.Now(), 9))
	deadline := time.After(time.Second)
	for preview := c.PreviewEligiblePrint(ctx, "AAPL"); !preview.Trusted || preview.TsMs != clk.Now().UnixMilli(); preview = c.PreviewEligiblePrint(ctx, "AAPL") {
		select {
		case <-deadline:
			t.Fatal("eligible price did not become available")
		default:
			time.Sleep(time.Millisecond)
		}
	}
	clk.Advance(3 * time.Second)
	ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideBuy, Type: TypeLimitIfTouched,
		TIF: TIFDay, Session: SessionAuto, Qty: 1, StopPrice: 10, LimitPrice: 10,
		RouteExpected: RouteEngineHeld, RouteDeadlineMs: session.Schedule(now).Open.UnixMilli()})
	if !ack.Accepted {
		t.Fatalf("stale-mark LIT submit: %+v", ack)
	}
	waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
	if got := c.PreviewEligiblePrint(ctx, "AAPL"); got.Trusted {
		t.Fatalf("stale LIT trigger mark was trusted: %+v", got)
	}
	select {
	case req := <-broker.submits:
		t.Fatalf("stale mark activated LIT: %+v", req)
	default:
	}

	c.FeedEligiblePrint(ctx, EligiblePrint{Gap: true})
	paused := waitHeldOrder(t, c, ack.OrderID, HeldPaused)
	if paused.Held.PausedReason != "eligible-print gap; resume manually" {
		t.Fatalf("gap pause reason = %q", paused.Held.PausedReason)
	}
	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, eligible(2, clk.Now(), 9))
	previewDeadline := time.After(time.Second)
	for preview := c.PreviewEligiblePrint(ctx, "AAPL"); !preview.Trusted; preview = c.PreviewEligiblePrint(ctx, "AAPL") {
		select {
		case <-previewDeadline:
			t.Fatal("feed did not recover after gap")
		default:
			time.Sleep(time.Millisecond)
		}
	}
	if resume := c.Do(ResumeHeldOrder{Venue: "v", OrderID: ack.OrderID}); !resume.Accepted {
		t.Fatalf("resume LIT after feed recovery: %+v", resume)
	}
	waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
	select {
	case req := <-broker.submits:
		t.Fatalf("resume reused a stale/pre-resume price: %+v", req)
	default:
	}
	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, eligible(3, clk.Now(), 9))
	if got := waitHeldOrder(t, c, ack.OrderID, HeldActivating); got.Held.ChildClientID != ack.OrderID {
		t.Fatalf("fresh post-resume print did not activate LIT parent: %+v", got.Held)
	}
}

func TestEngineHeldLITUsesSeparateLiveAcknowledgement(t *testing.T) {
	now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
	c, _, _, _ := newHeldCoreWithLiveAck(t, now, map[VenueID]string{"v": "account-a"}, nil, nil)
	request := SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideBuy, Type: TypeLimitIfTouched,
		TIF: TIFDay, Session: SessionAuto, Qty: 1, StopPrice: 9, LimitPrice: 10, RouteExpected: RouteEngineHeld,
		RouteDeadlineMs: session.Schedule(now).Open.UnixMilli()}
	withoutPreview := request
	withoutPreview.RouteDeadlineMs = 0
	if ack := c.Do(withoutPreview); ack.Accepted || ack.Reason != "limit-if-touched route preview is required; review custody and retry" {
		t.Fatalf("LIT submit without preview deadline = %+v", ack)
	}
	if ack := c.Do(request); ack.Accepted || ack.Reason != "live engine-held limit-if-touched requires account acknowledgement" {
		t.Fatalf("unacknowledged LIT submit = %+v", ack)
	}
	if ack := c.Do(AcknowledgeHeldStopLimit{Venue: "v", Identity: "account-a"}); !ack.Accepted {
		t.Fatalf("stop-limit acknowledgement: %+v", ack)
	}
	if ack := c.Do(request); ack.Accepted || ack.Reason != "live engine-held limit-if-touched requires account acknowledgement" {
		t.Fatalf("stop-limit acknowledgement must not enable LIT: %+v", ack)
	}
	if ack := c.Do(AcknowledgeHeldLimitIfTouched{Venue: "v", Identity: "account-a"}); !ack.Accepted {
		t.Fatalf("LIT acknowledgement: %+v", ack)
	}
	if ack := c.Do(request); !ack.Accepted {
		t.Fatalf("acknowledged LIT submit: %+v", ack)
	}
}

func TestEngineHeldLITRejectsPreviewDeadlineRace(t *testing.T) {
	now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
	c, clk, _, _ := newHeldCore(t, now)
	request := SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideBuy, Type: TypeLimitIfTouched,
		TIF: TIFDay, Session: SessionAuto, Qty: 1, StopPrice: 10, LimitPrice: 9,
		RouteExpected: RouteEngineHeld, RouteDeadlineMs: session.Schedule(now).Open.UnixMilli()}
	clk.Advance(90 * time.Minute) // the preview's PRE deadline is now RTH's open
	ack := c.Do(request)
	if ack.Accepted || ack.Reason != "order session deadline changed; review custody and retry" {
		t.Fatalf("LIT boundary-race submit = %+v", ack)
	}
}

func TestDeferredPositionStopSellSizesAtTriggerAndGuardsLaterSells(t *testing.T) {
	now := time.Date(2026, 9, 30, 10, 0, 0, 0, session.Loc())
	c, clk, broker, ctx := newHeldCore(t, now)
	ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideSell, Type: TypeStopLimit, TIF: TIFDay,
		Session: SessionRTH, Qty: 0, DeferredPositionPct: 50, StopPrice: 99, LimitPrice: 98.5, RouteExpected: RouteEngineHeld})
	if !ack.Accepted {
		t.Fatalf("deferred submit while flat: %+v", ack)
	}
	parent := waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
	if parent.Qty != 0 || parent.DeferredPositionPct != 50 || parent.Session != SessionRTH || parent.Held.DeadlineMs != session.Schedule(now).Close.UnixMilli() {
		t.Fatalf("unresolved RTH parent = %+v", parent)
	}
	select {
	case req := <-broker.submits:
		t.Fatalf("deferred sell submitted before trigger: %+v", req)
	default:
	}

	broker.ev <- BrokerPositions{V: "v", Positions: []Position{{Venue: "v", Symbol: "AAPL", Qty: 40, AvgPrice: 100}}}
	waitPosition(t, c, "AAPL", 40)
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(1, clk.Now(), 100))
	waitHeldOrder(t, c, ack.OrderID, HeldArmed)
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(2, clk.Now(), 98))
	activated := waitHeldOrder(t, c, ack.OrderID, HeldActivating)
	if activated.Qty != 20 || activated.Held.ResolvedQty != 20 {
		t.Fatalf("trigger-time 50%% size = %+v, want 20 shares", activated)
	}
	select {
	case req := <-broker.submits:
		if req.Qty != 20 || req.Side != SideSell || req.Session != SessionRTH || req.Type != TypeLimit {
			t.Fatalf("activated child = %+v", req)
		}
	case <-time.After(time.Second):
		t.Fatal("trigger did not submit resolved child")
	}

	broker.ev <- OrderAccepted{V: "v", OID: ack.OrderID, Ts: clk.Now().UnixMilli()}
	waitHeldOrder(t, c, ack.OrderID, HeldWorking)
	broker.ev <- OrderFilled{F: Fill{Venue: "v", OrderID: ack.OrderID, Symbol: "AAPL", Side: SideSell, Qty: 10, Price: 98.5,
		TsMs: clk.Now().UnixMilli()}, PositionExecID: "partial-1", CumQty: 10, LeavesQty: 10, AvgPrice: 98.5}
	waitPosition(t, c, "AAPL", 30)
	if got := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideSell, Type: TypeLimit, TIF: TIFDay, Qty: 21, LimitPrice: 98}); got.Accepted || got.Reason != "sell quantity exceeds uncommitted long position" {
		t.Fatalf("SELL overlapping the active stop commitment = %+v", got)
	}
}

func TestDeferredPositionStopSellHitWhileFlatRejectsPermanently(t *testing.T) {
	now := time.Date(2026, 9, 30, 10, 0, 0, 0, session.Loc())
	c, clk, broker, ctx := newHeldCore(t, now)
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(1, clk.Now(), 10))
	deadline := time.After(time.Second)
	for !c.PreviewEligiblePrint(ctx, "AAPL").Trusted {
		select {
		case <-deadline:
			t.Fatal("eligible print did not become trusted")
		default:
			time.Sleep(time.Millisecond)
		}
	}
	ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideSell, Type: TypeStopLimit, TIF: TIFDay,
		Session: SessionRTH, Qty: 0, DeferredPositionPct: 100, StopPrice: 10.5, LimitPrice: 10.4, RouteExpected: RouteEngineHeld})
	if !ack.Accepted {
		t.Fatalf("already-hit deferred stop placement: %+v", ack)
	}
	rejected := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.Status == StatusRejected })
	if rejected.RejectReason != "no open position to size stop-sell" {
		t.Fatalf("flat trigger rejection reason = %q", rejected.RejectReason)
	}
	select {
	case req := <-broker.submits:
		t.Fatalf("flat stop was submitted to broker: %+v", req)
	default:
	}
}

func TestDeferredPositionStopRejectsMissingRequiredPrices(t *testing.T) {
	now := time.Date(2026, 9, 30, 10, 0, 0, 0, session.Loc())
	tests := []struct {
		name, want  string
		stop, limit float64
	}{
		{name: "stop", want: "missing stop price", limit: 98.5},
		{name: "limit", want: "missing limit price", stop: 99},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, _, _, _ := newHeldCore(t, now)
			ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideSell, Type: TypeStopLimit, TIF: TIFDay,
				Session: SessionRTH, DeferredPositionPct: 100, StopPrice: tt.stop, LimitPrice: tt.limit, RouteExpected: RouteEngineHeld})
			if ack.Accepted || !strings.Contains(ack.Reason, tt.want) {
				t.Fatalf("malformed deferred stop should fail structural validation: %+v", ack)
			}
		})
	}
}

func TestBrokerReconnectInvalidatesRecoveredPositionCacheUntilBaseline(t *testing.T) {
	now := time.Date(2026, 9, 30, 10, 0, 0, 0, session.Loc())
	c, _, broker, _ := newHeldCore(t, now)
	if !c.state.PositionsReady("v") {
		t.Fatal("recovery snapshot should initialize the position cache")
	}
	deferred := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideSell, Type: TypeStopLimit, TIF: TIFDay,
		Session: SessionRTH, DeferredPositionPct: 100, StopPrice: 99, LimitPrice: 98.5, RouteExpected: RouteEngineHeld})
	if !deferred.Accepted {
		t.Fatalf("deferred stop: %+v", deferred)
	}
	waitHeldOrder(t, c, deferred.OrderID, HeldWaiting)
	broker.ev <- BrokerConnUp{V: "v"}
	waitPositionReadiness(t, c, "v", false)
	paused := waitHeldOrder(t, c, deferred.OrderID, HeldPaused)
	if paused.Held.PausedReason != "venue connection is reconciling; reconcile and resume manually" {
		t.Fatalf("reconnect pause reason = %q", paused.Held.PausedReason)
	}
	if got := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideSell, Type: TypeLimit, TIF: TIFDay, Qty: 1, LimitPrice: 99}); got.Accepted ||
		got.Reason != "position data unavailable; reconcile the venue before selling" {
		t.Fatalf("SELL during reconnect reconciliation = %+v", got)
	}
	broker.ev <- BrokerPositions{V: "v", Positions: []Position{{Venue: "v", Symbol: "AAPL", Qty: 40, AvgPrice: 100}}}
	broker.ev <- BrokerOpenOrders{V: "v"}
	waitPositionReadiness(t, c, "v", true)
	if got := c.order(deferred.OrderID); got.Held == nil || got.Held.Phase != HeldPaused {
		t.Fatalf("reconnect baseline auto-resumed held stop: %+v", got)
	}
	if got := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideSell, Type: TypeLimit, TIF: TIFDay, Qty: 1, LimitPrice: 99}); !got.Accepted {
		t.Fatalf("SELL should resume after reconnect baseline: %+v", got)
	}
}

func TestDeferredPositionStopPausesUntilReconcileAndManualResume(t *testing.T) {
	now := time.Date(2026, 9, 30, 10, 0, 0, 0, session.Loc())
	c, clk, broker, ctx := newHeldCore(t, now)
	ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideSell, Type: TypeStopLimit, TIF: TIFDay,
		Session: SessionRTH, Qty: 0, DeferredPositionPct: 100, StopPrice: 99, LimitPrice: 98.5, RouteExpected: RouteEngineHeld})
	if !ack.Accepted {
		t.Fatalf("deferred submit: %+v", ack)
	}
	waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
	broker.ev <- StreamGap{V: "v", Ts: clk.Now().UnixMilli()}
	waitPositionReadiness(t, c, "v", false)
	paused := waitHeldOrder(t, c, ack.OrderID, HeldPaused)
	if paused.Held.PausedReason != "broker stream gap; reconcile and resume manually" {
		t.Fatalf("cache-gap pause reason = %q", paused.Held.PausedReason)
	}
	if got := c.Do(ResumeHeldOrder{Venue: "v", OrderID: ack.OrderID}); got.Accepted || got.Reason != "position data unavailable; reconcile the venue before resuming" {
		t.Fatalf("resume with untrusted cache = %+v", got)
	}

	broker.ev <- BrokerPositions{V: "v", Positions: []Position{{Venue: "v", Symbol: "AAPL", Qty: 40, AvgPrice: 100}}}
	broker.ev <- BrokerOpenOrders{V: "v"}
	waitPosition(t, c, "AAPL", 40)
	waitPositionReadiness(t, c, "v", true)
	clk.Advance(time.Millisecond)
	feedCorroboratedPrint(t, c, ctx, eligible(1, clk.Now(), 100))
	deadline := time.After(time.Second)
	for !c.PreviewEligiblePrint(ctx, "AAPL").Trusted {
		select {
		case <-deadline:
			t.Fatal("fresh eligible print did not restore trigger health")
		default:
			time.Sleep(time.Millisecond)
		}
	}
	if got := c.Do(ResumeHeldOrder{Venue: "v", OrderID: ack.OrderID}); !got.Accepted {
		t.Fatalf("manual resume after reconciliation: %+v", got)
	}
	resumed := waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
	if resumed.Held.PausedReason != "" {
		t.Fatalf("resume retained pause reason: %+v", resumed.Held)
	}
	select {
	case req := <-broker.submits:
		t.Fatalf("held stop auto-submitted after reconciliation/resume: %+v", req)
	default:
	}
}

func TestFlattenStaysPendingUntilSnapshotCoversLongShares(t *testing.T) {
	now := time.Date(2026, 9, 30, 10, 0, 0, 0, session.Loc())
	c, _, broker, _ := newHeldCore(t, now)
	release := make(chan struct{})
	broker.mu.Lock()
	broker.flattenRelease = release
	broker.mu.Unlock()
	broker.setPositions([]Position{{Venue: "v", Symbol: "AAPL", Qty: 40, AvgPrice: 100}})
	broker.ev <- BrokerPositions{V: "v", Positions: []Position{{Venue: "v", Symbol: "AAPL", Qty: 40, AvgPrice: 100}}}
	waitPosition(t, c, "AAPL", 40)
	if ack := c.Do(Flatten{Venue: "v"}); !ack.Accepted {
		t.Fatalf("flatten: %+v", ack)
	}
	waitFlattenPending(t, c, "v", true)
	if ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideSell, Type: TypeLimit, TIF: TIFDay, Qty: 1, LimitPrice: 99}); ack.Accepted || ack.Reason != "venue flatten is awaiting authoritative reconciliation" {
		t.Fatalf("SELL during unresolved flatten = %+v", ack)
	}

	// A later full position and open-order baseline proves the account is flat;
	// only then may Core release the durable flatten lock.
	broker.ev <- BrokerPositions{V: "v"}
	broker.ev <- BrokerOpenOrders{V: "v"}
	waitPosition(t, c, "AAPL", 0)
	close(release)
	waitFlattenPending(t, c, "v", false)
}

func TestFlattenReconciliationRequiresFlatPosition(t *testing.T) {
	s := NewState([]VenueID{"v"})
	s.SetPositionsReady("v", true)
	s.ReconcilePosition(Position{Venue: "v", Symbol: "AAPL", Qty: 40})
	s.SetFlattenPending("v", true)
	s.Apply(OrderSubmitted{Order: Order{Venue: "v", ID: "ET1", Symbol: "AAPL", Side: SideSell,
		Qty: 40, LeavesQty: 40, Status: StatusAccepted}})
	if s.FlattenReconciled("v") {
		t.Fatal("an open SELL commitment must not stand in for a confirmed-flat snapshot")
	}
	s.ReconcilePosition(Position{Venue: "v", Symbol: "AAPL", Qty: 0})
	if !s.FlattenReconciled("v") {
		t.Fatal("a ready, flat position snapshot should resolve the flatten lock")
	}
}

func TestSellTransportErrorKeepsShareCommitmentUntilReconciled(t *testing.T) {
	now := time.Date(2026, 9, 30, 10, 0, 0, 0, session.Loc())
	c, _, broker, _ := newHeldCore(t, now)
	broker.ev <- BrokerPositions{V: "v", Positions: []Position{{Venue: "v", Symbol: "AAPL", Qty: 40}}}
	waitPosition(t, c, "AAPL", 40)
	broker.mu.Lock()
	broker.submitErr = errors.New("response lost")
	broker.mu.Unlock()
	ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideSell, Type: TypeLimit, TIF: TIFDay, Qty: 40, LimitPrice: 99})
	if !ack.Accepted {
		t.Fatalf("SELL submission: %+v", ack)
	}
	unknown := waitOrder(t, c, ack.OrderID, func(o Order) bool {
		return o.Action != nil && o.Action.Kind == ActionSubmit && o.Action.Phase == ActionUnknown
	})
	if unknown.Status == StatusRejected {
		t.Fatalf("ambiguous submit became terminal: %+v", unknown)
	}
	if next := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideSell, Type: TypeLimit, TIF: TIFDay, Qty: 1, LimitPrice: 99}); next.Accepted || next.Reason != "sell quantity exceeds uncommitted long position" {
		t.Fatalf("SELL reused shares reserved by uncertain submit: %+v", next)
	}
	if cancel := c.Do(CancelOrder{Venue: "v", OrderID: ack.OrderID}); cancel.Accepted || cancel.Reason != "submit outcome is still unresolved" {
		t.Fatalf("cancel overwrote unresolved submit outcome: %+v", cancel)
	}

	broker.ev <- OrderAccepted{V: "v", OID: ack.OrderID, BrokerOrderID: "child", Ts: time.Now().UnixMilli()}
	confirmed := waitOrder(t, c, ack.OrderID, func(o Order) bool {
		return o.Action != nil && o.Action.Kind == ActionSubmit && o.Action.Phase == ActionConfirmed
	})
	if confirmed.Status != StatusAccepted {
		t.Fatalf("confirmed submit order = %+v", confirmed)
	}
}

func TestPositionFillUsesCumulativeDeltaAfterSnapshotCatchUp(t *testing.T) {
	c := NewCore(CoreConfig{Venues: []VenueID{"v"}})
	c.state.SetPositionsReady("v", true)
	c.state.ReconcilePosition(Position{Venue: "v", Symbol: "AAPL", Qty: 40, AvgPrice: 100})
	prior := Order{Venue: "v", ID: "ET1", Symbol: "AAPL", Side: SideSell, ExecutedQty: 80}
	c.applyPositionFill(OrderFilled{
		F:              Fill{Venue: "v", OrderID: "ET1", Symbol: "AAPL", Side: SideSell, Qty: 40, Price: 99},
		PositionExecID: "overlap", CumQty: 100,
	}, prior, true)
	if got := c.state.VenuePositionShares("v", "AAPL"); got != 20 {
		t.Fatalf("cached shares = %v, want the 20-share cumulative delta after an 80-share snapshot", got)
	}
	c.applyPositionFill(OrderFilled{
		F:              Fill{Venue: "v", OrderID: "ET1", Symbol: "AAPL", Side: SideSell, Qty: 40, Price: 99},
		PositionExecID: "overlap", CumQty: 100,
	}, prior, true)
	if got := c.state.VenuePositionShares("v", "AAPL"); got != 20 {
		t.Fatalf("duplicate execution changed cached shares to %v", got)
	}
}

func TestResumeWaitsForANewEligiblePrint(t *testing.T) {
	now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
	c, clk, broker, ctx := newHeldCore(t, now)
	ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideBuy, Type: TypeStopLimit, TIF: TIFDay, Session: SessionExtended, Qty: 1, StopPrice: 101, LimitPrice: 101, RouteExpected: RouteEngineHeld})
	if !ack.Accepted {
		t.Fatalf("held submit: %+v", ack)
	}
	orderID := ack.OrderID
	waitHeldOrder(t, c, orderID, HeldWaiting)
	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, eligible(1, clk.Now(), 100))
	waitHeldOrder(t, c, orderID, HeldArmed)
	c.Do(Disarm{})
	waitHeldOrder(t, c, orderID, HeldPaused)
	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, eligible(2, clk.Now(), 101)) // crossed while paused
	clk.Advance(time.Millisecond)
	c.Do(Arm{})
	if resumeAck := c.Do(ResumeHeldOrder{Venue: "v", OrderID: orderID}); !resumeAck.Accepted {
		t.Fatalf("resume: %+v", resumeAck)
	}
	resumed := waitHeldOrder(t, c, orderID, HeldWaiting)
	if resumed.Held.ResumeAfterMs != clk.Now().UnixMilli() {
		t.Fatalf("resume timestamp=%d, want %d", resumed.Held.ResumeAfterMs, clk.Now().UnixMilli())
	}
	select {
	case req := <-broker.submits:
		t.Fatalf("resume reused a pre-resume print: %+v", req)
	default:
	}
	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, eligible(3, clk.Now(), 101))
	select {
	case req := <-broker.submits:
		if req.Type != TypeLimit || req.ClientOrderID != orderID {
			t.Fatalf("trigger order=%+v, want one linked LIMIT", req)
		}
	case <-time.After(time.Second):
		t.Fatal("new post-resume print did not trigger")
	}
}

func TestEligiblePrintGapPausesHeldOrderUntilManualResume(t *testing.T) {
	now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
	c, clk, broker, ctx := newHeldCore(t, now)
	ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideBuy, Type: TypeStopLimit, TIF: TIFDay,
		Session: SessionExtended, Qty: 1, StopPrice: 101, LimitPrice: 101, RouteExpected: RouteEngineHeld})
	if !ack.Accepted {
		t.Fatalf("held submit: %+v", ack)
	}
	waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, eligible(1, clk.Now(), 100))
	waitHeldOrder(t, c, ack.OrderID, HeldArmed)
	c.FeedEligiblePrint(ctx, EligiblePrint{Gap: true})
	paused := waitHeldOrder(t, c, ack.OrderID, HeldPaused)
	if paused.Held.PausedReason != "eligible-print gap; resume manually" {
		t.Fatalf("gap pause reason = %q", paused.Held.PausedReason)
	}
	select {
	case req := <-broker.submits:
		t.Fatalf("gap-crossed order was submitted: %+v", req)
	default:
	}

	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, eligible(2, clk.Now(), 101)) // recover feed, but paused order stays paused
	if resume := c.Do(ResumeHeldOrder{Venue: "v", OrderID: ack.OrderID}); !resume.Accepted {
		t.Fatalf("resume after feed recovery: %+v", resume)
	}
	waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
	select {
	case req := <-broker.submits:
		t.Fatalf("resume reused a pre-resume crossing: %+v", req)
	default:
	}

	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, eligible(3, clk.Now(), 101))
	if got := waitHeldOrder(t, c, ack.OrderID, HeldActivating); got.Held.ChildClientID != ack.OrderID {
		t.Fatalf("fresh post-resume crossing did not activate same parent: %+v", got.Held)
	}
}

func TestBufferedPreGapPrintCannotRestoreTriggerHealth(t *testing.T) {
	at := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
	clk := clock.NewFake(at)
	c := NewCore(CoreConfig{Venues: []VenueID{"v"}, Clock: clk})
	gapAt := at.Add(time.Millisecond)
	c.handleEligiblePrint(context.Background(), EligiblePrint{Gap: true, RecvTsMs: gapAt.UnixMilli()})
	c.handleEligiblePrint(context.Background(), eligible(1, at, 101))
	if c.printHealthy || len(c.lastEligible) != 0 {
		t.Fatalf("pre-gap print restored trigger health: healthy=%v last=%+v", c.printHealthy, c.lastEligible)
	}
}

func TestPreviewUsesOnlyFreshEligiblePrintsAndClearsOnGap(t *testing.T) {
	now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
	c, clk, _, ctx := newHeldCore(t, now)
	if got := c.PreviewEligiblePrint(ctx, "AAPL"); got.Trusted {
		t.Fatalf("preview trusted a print before any live tick: %+v", got)
	}
	c.FeedEligiblePrint(ctx, eligible(1, clk.Now(), 101))
	deadline := time.After(time.Second)
	for {
		got := c.PreviewEligiblePrint(ctx, "AAPL")
		if got.Trusted {
			if got.Price != 101 || got.TsMs != clk.Now().UnixMilli() {
				t.Fatalf("trusted preview = %+v", got)
			}
			break
		}
		select {
		case <-deadline:
			t.Fatal("fresh eligible print was not exposed to preview")
		default:
			time.Sleep(time.Millisecond)
		}
	}
	c.FeedEligiblePrint(ctx, EligiblePrint{Gap: true})
	deadline = time.After(time.Second)
	for {
		got := c.PreviewEligiblePrint(ctx, "AAPL")
		if !got.Trusted {
			break
		}
		select {
		case <-deadline:
			t.Fatal("preview retained trust after a stream gap")
		default:
			time.Sleep(time.Millisecond)
		}
	}
}

func TestHeldOrderMetadataReplays(t *testing.T) {
	h := HeldOrder{Phase: HeldPaused, DeadlineMs: 7, ResumeAfterMs: 6, ChildClientID: "child", PausedReason: "feed gap"}
	ev := HeldOrderChanged{V: "v", OID: "o", Held: h, Ts: 8}
	kind, payload, err := EncodeEvent(ev)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := DecodeEvent(kind, payload)
	if err != nil {
		t.Fatal(err)
	}
	var wire HeldOrderChanged
	if err := json.Unmarshal(payload, &wire); err != nil {
		t.Fatal(err)
	}
	if got := decoded.(HeldOrderChanged).Held; got != h {
		t.Fatalf("decoded=%+v want %+v", got, h)
	}
	if wire.Held.ResumeAfterMs != 6 {
		t.Fatalf("resume timestamp lost in event JSON: %+v", wire.Held)
	}
}

func TestVenueReplacePersistsIntentAndPreservesCurrentTotalWhenQtyOmitted(t *testing.T) {
	now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
	c, clk, broker, _ := newHeldCore(t, now)
	ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideBuy, Type: TypeLimit, TIF: TIFDay, Qty: 10, LimitPrice: 99})
	if !ack.Accepted {
		t.Fatalf("submit: %+v", ack)
	}
	broker.ev <- OrderAccepted{V: "v", OID: ack.OrderID, Ts: clk.Now().UnixMilli()}
	waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.Status == StatusAccepted })
	if got := c.Do(ReplaceOrder{Venue: "v", OrderID: ack.OrderID, LimitPrice: 101}); !got.Accepted {
		t.Fatalf("price-only replace: %+v", got)
	}
	order := waitOrder(t, c, ack.OrderID, func(o Order) bool {
		return o.LimitPrice == 101 && o.Action != nil && o.Action.Phase == ActionConfirmed
	})
	if order.Qty != 10 || order.LeavesQty != 10 {
		t.Fatalf("price-only replace changed quantity: %+v", order)
	}
}

func TestVenueReplaceTransportErrorRetainsOldAndRequestedPricesAsUnknown(t *testing.T) {
	now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
	c, clk, broker, _ := newHeldCore(t, now)
	broker.replaceErr = errors.New("response timed out")
	ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideBuy, Type: TypeLimit, TIF: TIFDay, Qty: 10, LimitPrice: 99})
	if !ack.Accepted {
		t.Fatalf("submit: %+v", ack)
	}
	broker.ev <- OrderAccepted{V: "v", OID: ack.OrderID, Ts: clk.Now().UnixMilli()}
	waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.Status == StatusAccepted })
	if got := c.Do(ReplaceOrder{Venue: "v", OrderID: ack.OrderID, LimitPrice: 101}); !got.Accepted {
		t.Fatalf("replace: %+v", got)
	}
	order := waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.Action != nil && o.Action.Phase == ActionUnknown })
	if order.LimitPrice != 99 || order.Action.RequestedLimitPrice != 101 || order.Action.PreviousLimitPrice != 99 {
		t.Fatalf("unknown replace lost price state: %+v", order)
	}
	if got := c.Do(ReplaceOrder{Venue: "v", OrderID: ack.OrderID, LimitPrice: 102}); got.Accepted {
		t.Fatal("second replace accepted before the unknown outcome was reconciled")
	}
}

func TestCancelDuringHeldActivationWaitsForChildAcceptance(t *testing.T) {
	now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
	c, clk, broker, ctx := newHeldCore(t, now)
	ack := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideBuy, Type: TypeStopLimit, TIF: TIFDay,
		Session: SessionExtended, Qty: 1, StopPrice: 101, LimitPrice: 101, RouteExpected: RouteEngineHeld})
	if !ack.Accepted {
		t.Fatalf("held submit: %+v", ack)
	}
	waitHeldOrder(t, c, ack.OrderID, HeldWaiting)
	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, eligible(1, clk.Now(), 101))
	waitHeldOrder(t, c, ack.OrderID, HeldActivating)
	if got := c.Do(CancelOrder{Venue: "v", OrderID: ack.OrderID}); !got.Accepted {
		t.Fatalf("cancel while activating: %+v", got)
	}
	canceling := waitHeldOrder(t, c, ack.OrderID, HeldCancelRequested)
	if canceling.Held.CancelSent || broker.cancelCount() != 0 {
		t.Fatalf("cancel was sent before child acknowledgement: held=%+v calls=%d", canceling.Held, broker.cancelCount())
	}
	broker.mu.Lock()
	broker.cancelErr = errors.New("child not visible yet")
	broker.mu.Unlock()
	broker.ev <- HeldActivationOutcome{V: "v", OID: ack.OrderID, Reason: "submit response timed out"}
	unknown := waitHeldOrder(t, c, ack.OrderID, HeldUnknown)
	if !unknown.Held.CancelSent {
		t.Fatalf("ambiguous activation cancel was not recorded: held=%+v", unknown.Held)
	}
	waitOrder(t, c, ack.OrderID, func(o Order) bool { return o.Action != nil && o.Action.Phase == ActionUnknown })
	if broker.cancelCount() != 1 {
		t.Fatalf("ambiguous activation did not attempt cancellation once: calls=%d", broker.cancelCount())
	}
	broker.mu.Lock()
	broker.cancelErr = nil
	broker.mu.Unlock()
	broker.ev <- OrderAccepted{V: "v", OID: ack.OrderID, BrokerOrderID: "child", Ts: clk.Now().UnixMilli()}
	waitOrder(t, c, ack.OrderID, func(o Order) bool {
		return o.Status == StatusCanceled && o.Action != nil && o.Action.Phase == ActionConfirmed
	})
	if broker.cancelCount() != 2 {
		t.Fatalf("late child acceptance did not retry the deferred cancel: calls=%d", broker.cancelCount())
	}
}

func TestLiveHeldStopLimitRequiresIdentityScopedAcknowledgement(t *testing.T) {
	now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
	c, _, _, _ := newHeldCoreWithLiveAck(t, now, map[VenueID]string{"v": "account-a"}, nil, nil)
	request := SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideBuy, Type: TypeStopLimit, TIF: TIFDay,
		Session: SessionExtended, Qty: 1, StopPrice: 101, LimitPrice: 101, RouteExpected: RouteEngineHeld}
	if ack := c.Do(request); ack.Accepted || ack.Reason != "live engine-held stop-limit requires account acknowledgement" {
		t.Fatalf("unacknowledged live held order was not blocked: %+v", ack)
	}
	if ack := c.Do(AcknowledgeHeldStopLimit{Venue: "v", Identity: "different-account"}); ack.Accepted {
		t.Fatalf("wrong account identity acknowledged: %+v", ack)
	}
	if ack := c.Do(AcknowledgeHeldStopLimit{Venue: "v", Identity: "account-a"}); !ack.Accepted {
		t.Fatalf("current account acknowledgement blocked: %+v", ack)
	}
	if ack := c.Do(request); !ack.Accepted {
		t.Fatalf("acknowledged account could not submit held order: %+v", ack)
	}
}

func TestRecoverRestoresUnknownActionForLongLivedWorkingOrder(t *testing.T) {
	now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
	old := now.Add(-24 * time.Hour).UnixMilli()
	order := Order{Venue: "v", ID: "ET-old", Symbol: "AAPL", Side: SideBuy, Type: TypeLimit, TIF: TIFGTC,
		Qty: 10, LimitPrice: 100, Status: StatusAccepted, LeavesQty: 10, CreatedMs: old, UpdatedMs: old}
	action := OrderAction{Kind: ActionReplace, Phase: ActionRequested, PreviousLimitPrice: 100, RequestedLimitPrice: 101, RequestedQty: 10}
	store := &heldTestStore{events: []EventEnvelope{
		EnvelopeOf(OrderSubmitted{Order: order}, SrcLocal, 1),
		EnvelopeOf(OrderActionChanged{V: "v", OID: order.ID, Action: action, Ts: old + 1}, SrcLocal, 2),
	}}
	broker := newHeldTestBroker()
	broker.orders[order.ID] = order
	clk := clock.NewFake(now)
	c := NewCore(CoreConfig{Venues: []VenueID{"v"}, Store: store, Brokers: map[VenueID]Broker{"v": broker}, Clock: clk,
		IDGen: NewOrderIDGen(clk, rand.New(rand.NewSource(2)))})
	if err := c.Recover(context.Background()); err != nil {
		t.Fatal(err)
	}
	got := c.state.Venue("v").Orders[order.ID]
	if got.Action == nil || got.Action.Phase != ActionUnknown || got.Action.PreviousLimitPrice != 100 || got.Action.RequestedLimitPrice != 101 {
		t.Fatalf("long-lived action was not restored as unknown: %+v", got)
	}
}

func TestCleanShutdownPersistsCancelIntentThroughActivationRestart(t *testing.T) {
	now := time.Date(2026, 9, 30, 8, 0, 0, 0, session.Loc())
	clk := clock.NewFake(now)
	store := &heldTestStore{}
	broker := newHeldTestBroker()
	c := NewCore(CoreConfig{
		Venues: []VenueID{"v"}, Gate: GateConfig{
			Global: GlobalLimits{MaxDayLoss: 1000, MaxSymbolPositionValue: 1_000_000, MaxSymbolPositionShares: 1000},
			Venue:  map[VenueID]VenueLimits{"v": {MaxOrderValue: 100_000, MaxPositionValue: 1_000_000, MaxPositionShares: 1000, MaxOpenOrders: 10}},
		},
		Store: store, Brokers: map[VenueID]Broker{"v": broker}, Clock: clk, IDGen: NewOrderIDGen(clk, rand.New(rand.NewSource(4))),
	})
	if err := c.Recover(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); _ = c.Run(ctx) }()
	if ack := c.Do(ConfigureHeldDemand{Demand: &heldDemandStub{}}); !ack.Accepted {
		t.Fatal(ack)
	}
	if ack := c.Do(Arm{}); !ack.Accepted {
		t.Fatal(ack)
	}
	waiting := c.Do(SubmitOrder{Venue: "v", Symbol: "MSFT", Side: SideBuy, Type: TypeLimitIfTouched, TIF: TIFDay, Session: SessionExtended,
		Qty: 1, StopPrice: 101, LimitPrice: 100, RouteExpected: RouteEngineHeld, RouteDeadlineMs: session.Schedule(now).Open.UnixMilli()})
	working := c.Do(SubmitOrder{Venue: "v", Symbol: "AAPL", Side: SideBuy, Type: TypeStopLimit, TIF: TIFDay, Session: SessionExtended, Qty: 1, StopPrice: 101, LimitPrice: 101, RouteExpected: RouteEngineHeld})
	activating := c.Do(SubmitOrder{Venue: "v", Symbol: "TSLA", Side: SideBuy, Type: TypeLimitIfTouched, TIF: TIFDay, Session: SessionExtended,
		Qty: 1, StopPrice: 103, LimitPrice: 101, RouteExpected: RouteEngineHeld, RouteDeadlineMs: session.Schedule(now).Open.UnixMilli()})
	if !waiting.Accepted || !working.Accepted || !activating.Accepted {
		t.Fatalf("held admission: waiting=%+v working=%+v activating=%+v", waiting, working, activating)
	}
	releaseSubmit := make(chan struct{})
	broker.mu.Lock()
	broker.submitBlockID, broker.submitRelease = activating.OrderID, releaseSubmit
	broker.mu.Unlock()
	clk.Advance(time.Millisecond)
	c.FeedEligiblePrint(ctx, eligible(1, clk.Now(), 102))
	select {
	case <-broker.submits:
	case <-time.After(time.Second):
		t.Fatal("trigger did not submit child")
	}
	broker.ev <- OrderAccepted{V: "v", OID: working.OrderID, Ts: clk.Now().UnixMilli()}
	waitOrder(t, c, working.OrderID, func(o Order) bool { return o.Held != nil && o.Held.Phase == HeldWorking })
	p := eligible(1, clk.Now(), 102)
	p.Symbol = "TSLA"
	c.FeedEligiblePrint(ctx, p)
	waitHeldOrder(t, c, activating.OrderID, HeldActivating)
	select {
	case req := <-broker.submits:
		if req.ClientOrderID != activating.OrderID {
			t.Fatalf("blocked child submit = %+v, want %s", req, activating.OrderID)
		}
	case <-time.After(time.Second):
		t.Fatal("child submit did not enter the broker")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("Core did not finish shutdown")
	}
	pre := c.order(waiting.OrderID)
	child := c.order(working.OrderID)
	if pre.Type != TypeLimitIfTouched || pre.Held == nil || pre.Held.Phase != HeldPaused || pre.Held.PausedReason != "engine shutdown; resume manually" {
		t.Fatalf("pretrigger order after shutdown = %+v", pre.Held)
	}
	if child.Held == nil || child.Held.Phase != HeldCancelRequested || child.Action == nil || child.Action.Phase != ActionRequested || broker.cancelCount() != 1 {
		t.Fatalf("child shutdown cancel not durably requested: order=%+v cancelCalls=%d", child, broker.cancelCount())
	}
	inFlight := c.order(activating.OrderID)
	if inFlight.Type != TypeLimitIfTouched || inFlight.Held == nil || inFlight.Held.Phase != HeldCancelRequested || inFlight.Held.CancelSent || inFlight.Action == nil || inFlight.Action.Phase != ActionRequested || broker.cancelCount() != 1 {
		t.Fatalf("shutdown raced the in-flight child POST: order=%+v cancelCalls=%d", inFlight, broker.cancelCount())
	}
	close(releaseSubmit)
	deadline := time.After(time.Second)
	for {
		broker.mu.Lock()
		_, submitted := broker.orders[activating.OrderID]
		broker.mu.Unlock()
		if submitted {
			break
		}
		select {
		case <-deadline:
			t.Fatal("in-flight broker submit did not settle after release")
		default:
			time.Sleep(time.Millisecond)
		}
	}
	if summary := c.ShutdownHeldSummary(); summary != (HeldShutdownSummary{Paused: 1, CancelRequested: 2, Unconfirmed: 2}) {
		t.Fatalf("shutdown summary = %+v", summary)
	}

	recoveredBroker := newHeldTestBroker() // Snapshot initially reports the child absent.
	recovered := NewCore(CoreConfig{Venues: []VenueID{"v"}, Gate: c.gate, Store: store,
		Brokers: map[VenueID]Broker{"v": recoveredBroker}, Clock: clk,
		IDGen: NewOrderIDGen(clk, rand.New(rand.NewSource(5)))})
	if err := recovered.Recover(context.Background()); err != nil {
		t.Fatal(err)
	}
	restored := recovered.order(activating.OrderID)
	if restored.Type != TypeLimitIfTouched || restored.Held == nil || restored.Held.Phase != HeldUnknown || !restored.Held.CancelRequested || restored.Held.CancelSent ||
		restored.Action == nil || restored.Action.Phase != ActionUnknown || recoveredBroker.cancelCount() != 0 {
		t.Fatalf("restart did not preserve unresolved activation without resubmit: order=%+v cancelCalls=%d", restored, recoveredBroker.cancelCount())
	}
	select {
	case req := <-recoveredBroker.submits:
		t.Fatalf("restart reposted child before reconciliation: %+v", req)
	default:
	}

	recoveryCtx, stopRecovery := context.WithCancel(context.Background())
	recoveryDone := make(chan struct{})
	go func() { defer close(recoveryDone); _ = recovered.Run(recoveryCtx) }()
	if ack := recovered.Do(ConfigureHeldDemand{Demand: &heldDemandStub{}}); !ack.Accepted {
		t.Fatal(ack)
	}
	if ack := recovered.Do(Arm{}); !ack.Accepted {
		t.Fatal(ack)
	}
	clk.Advance(time.Millisecond)
	recoveryPrint := eligible(1, clk.Now(), 102)
	recoveryPrint.Symbol = "MSFT"
	recovered.FeedEligiblePrint(recoveryCtx, recoveryPrint)
	printDeadline := time.After(time.Second)
	for preview := recovered.PreviewEligiblePrint(recoveryCtx, "MSFT"); !preview.Trusted || preview.TsMs != clk.Now().UnixMilli(); preview = recovered.PreviewEligiblePrint(recoveryCtx, "MSFT") {
		select {
		case <-printDeadline:
			t.Fatal("recovery print was not accepted before manual resume")
		default:
			time.Sleep(time.Millisecond)
		}
	}
	if paused := recovered.order(waiting.OrderID); paused.Held == nil || paused.Held.Phase != HeldPaused {
		t.Fatalf("restart print activated the held LIT before manual resume: %+v", paused)
	}
	if ack := recovered.Do(ResumeHeldOrder{Venue: "v", OrderID: waiting.OrderID}); !ack.Accepted {
		t.Fatalf("manual resume after restart: %+v", ack)
	}
	clk.Advance(time.Millisecond)
	resumePrint := eligible(2, clk.Now(), 100)
	resumePrint.Symbol = "MSFT"
	recovered.FeedEligiblePrint(recoveryCtx, resumePrint)
	if activated := waitHeldOrder(t, recovered, waiting.OrderID, HeldActivating); activated.Type != TypeLimitIfTouched {
		t.Fatalf("manually resumed LIT activation = %+v", activated)
	}
	select {
	case req := <-recoveredBroker.submits:
		if req.Type != TypeLimit || req.ClientOrderID != waiting.OrderID || req.LimitPrice != 100 {
			t.Fatalf("recovered LIT child = %+v", req)
		}
	case <-time.After(time.Second):
		t.Fatal("manually resumed LIT did not submit its LIMIT child")
	}
	recoveredBroker.ev <- OrderAccepted{V: "v", OID: activating.OrderID, BrokerOrderID: "late-child", Ts: clk.Now().UnixMilli()}
	final := waitOrder(t, recovered, activating.OrderID, func(o Order) bool {
		return o.Status == StatusCanceled && o.Action != nil && o.Action.Phase == ActionConfirmed
	})
	if final.Held == nil || final.Held.ChildBrokerID != "late-child" || recoveredBroker.cancelCount() != 1 {
		t.Fatalf("late acceptance after restart was not canceled once: order=%+v cancelCalls=%d", final, recoveredBroker.cancelCount())
	}
	stopRecovery()
	select {
	case <-recoveryDone:
	case <-time.After(2 * time.Second):
		t.Fatal("recovered Core did not stop")
	}
}
