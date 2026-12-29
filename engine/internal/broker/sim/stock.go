package sim

import (
	"cmp"
	"context"
	"crypto/rand"
	"errors"
	"log/slog"
	"maps"
	"math"
	"slices"
	"sort"
	"sync/atomic"
	"time"

	"github.com/earlisreal/eTape/engine/internal/clock"
	"github.com/earlisreal/eTape/engine/internal/exec"
	"github.com/earlisreal/eTape/engine/internal/session"
)

type StockStore interface {
	LoadPaper(exec.VenueID) (exec.PaperCheckpoint, error)
	QueryVenueFillsSince(context.Context, string, int64) ([]exec.FillRow, error)
	CommitPaper(exec.PaperCheckpoint, []exec.Event) ([]int64, error)
	ResetPaper(string, exec.PaperCheckpoint) error
}

// Stock is the live-data paper broker. Its book and queue are observations
// within the current market-data lease. Its account and fills are durable.
type Stock struct {
	committedPeriod    atomic.Pointer[string]
	b                  *Broker
	store              StockStore
	realistic          bool
	period             string
	started, sequence  int64
	dayEquity          float64
	dayUnknown         bool
	dayCycle           exec.CycleCheckpoint
	savedMarks         map[string]exec.PaperMark
	sides              map[string]paperBook
	working            map[string]paperWorking
	tape               map[string]paperPrint
	suspended          map[string]bool
	pending            []exec.BrokerEvent
	wake               chan struct{}
	demand             func(string, bool, bool)
	coverage           func(string) uint64
	bookLoss           func() uint64
	demanded           map[string]uint8
	lastMarkSave       int64
	trips              map[string]exec.PaperTrip
	closed             []exec.ClosedTrade
	marketHealthy      func() bool
	restored           map[string]bool
	lastAccountPublish int64
	storageFailed      bool
	lastStorageAttempt int64
	marksDirty         bool
}

type paperWorking struct {
	entered, eligible, deadline, priority, joined int64
	queue                                         *float64
	risk                                          *exec.PaperRisk
}

type paperPrint struct {
	seq, ts, day int64
}

type stockCheckpoint struct {
	exec.PaperCheckpoint
	working  map[string]paperWorking
	restored map[string]bool
}

func (s *Stock) before() stockCheckpoint {
	return stockCheckpoint{PaperCheckpoint: s.checkpoint(), working: maps.Clone(s.working), restored: maps.Clone(s.restored)}
}

func (s *Stock) SetMarketHealth(healthy func() bool) {
	s.b.mu.Lock()
	defer s.b.mu.Unlock()
	s.marketHealthy = healthy
}

var _ exec.Broker = (*Stock)(nil)

func OpenStock(venue exec.VenueID, clk clock.Clock, cash float64, opts Options, realistic bool, store StockStore) (*Stock, error) {
	s := &Stock{
		b: New(venue, clk, cash, opts), store: store, realistic: realistic,
		savedMarks: map[string]exec.PaperMark{}, sides: map[string]paperBook{},
		working: map[string]paperWorking{}, tape: map[string]paperPrint{}, suspended: map[string]bool{},
		trips: map[string]exec.PaperTrip{},
		wake:  make(chan struct{}, 1), demanded: map[string]uint8{},
	}
	cp, err := store.LoadPaper(venue)
	if err != nil {
		return nil, err
	}
	var canceled []exec.Event
	if cp.Period == "" {
		s.restore(s.newPeriod(cash))
	} else {
		s.restore(cp)
		s.restored = map[string]bool{}
		for _, p := range cp.Positions {
			if p.Qty != 0 {
				s.restored[p.Symbol] = true
			}
		}
		for _, order := range cp.Orders {
			canceled = append(canceled, exec.OrderCanceled{V: venue, OID: order.ID, Ts: s.b.now(), Reason: "simulator engine restarted"})
		}
		clear(s.b.orders)
		now := s.b.clk.Now()
		if cp.DayCycle == nil && cp.CycleMs == session.TradingCycleStart(now).UnixMilli() {
			fills, err := store.QueryVenueFillsSince(context.Background(), string(venue), max(cp.CycleMs, cp.StartedMs))
			if err != nil {
				return nil, err
			}
			s.dayCycle = *exec.RecoverPaperDay(cp, fills)
		}
		s.refreshDay(now, true)
	}
	s.revalue()
	_, err = store.CommitPaper(s.checkpoint(), canceled)
	if err != nil {
		return nil, err
	}
	period := s.period
	s.committedPeriod.Store(&period)
	return s, nil
}

func (s *Stock) newPeriod(cash float64) exec.PaperCheckpoint {
	b := s.b
	period, now := rand.Text(), b.now()
	cycle := session.TradingCycleStart(time.UnixMilli(now)).UnixMilli()
	return exec.PaperCheckpoint{
		Period: period, StartedMs: now,
		CycleMs: cycle, DayEquity: cash,
		DayCycle: &exec.CycleCheckpoint{Venue: b.venue, StartMs: cycle, Positions: map[string]exec.CyclePosition{}},
		Account: exec.AccountSnapshot{Venue: b.venue, AvailableCash: cash, SodEquity: cash, Equity: cash,
			BuyingPower: cash, TsMs: now, DayPnLSource: "simulator",
			Paper: &exec.PaperAccount{Period: period, StartedMs: now, Funding: cash, CycleStartMs: cycle}},
	}
}

func (s *Stock) checkpoint() exec.PaperCheckpoint {
	day := s.dayCycle
	day.Positions = maps.Clone(day.Positions)
	cp := exec.PaperCheckpoint{Period: s.period, StartedMs: s.started, Sequence: s.sequence,
		CycleMs: day.StartMs, DayEquity: s.dayEquity, DayUnknown: s.dayUnknown, DayCycle: &day,
		Trips: maps.Clone(s.trips), Account: s.b.acct, Positions: s.b.positionsLocked(), Marks: maps.Clone(s.savedMarks)}
	for _, order := range s.b.orders {
		cp.Orders = append(cp.Orders, *order)
	}
	slices.SortFunc(cp.Orders, func(a, b exec.Order) int { return cmp.Compare(a.ID, b.ID) })
	return cp
}

func (s *Stock) restore(cp exec.PaperCheckpoint) {
	b := s.b
	s.period, s.started, s.sequence = cp.Period, cp.StartedMs, cp.Sequence
	s.dayEquity, s.dayUnknown = cp.DayEquity, cp.DayUnknown
	if cp.DayCycle != nil {
		s.dayCycle = *cp.DayCycle
	}
	b.acct = cp.Account
	s.trips = cp.Trips
	if s.trips == nil {
		s.trips = map[string]exec.PaperTrip{}
	}
	clear(b.orders)
	clear(b.pos)
	for _, o := range cp.Orders {
		b.orders[o.ID] = &o
	}
	for _, p := range cp.Positions {
		b.pos[p.Symbol] = &p
	}
	s.savedMarks = cp.Marks
	if s.savedMarks == nil {
		s.savedMarks = map[string]exec.PaperMark{}
	}
	clear(b.marks)
	for symbol, mark := range s.savedMarks {
		b.marks[symbol] = mark.Price
	}
}

func (s *Stock) refreshDay(now time.Time, recovering bool) bool {
	start := session.TradingCycleStart(now).UnixMilli()
	if s.dayCycle.StartMs == start {
		return false
	}
	s.dayEquity, s.dayUnknown = s.b.acct.Equity, false
	s.dayCycle = exec.CycleCheckpoint{Venue: s.b.venue, StartMs: start, Positions: map[string]exec.CyclePosition{}}
	for symbol, p := range s.b.pos {
		if p.Qty == 0 {
			continue
		}
		mark := s.savedMarks[symbol]
		unknown := recovering || mark.Price <= 0 || mark.TsMs < start-120_000 || mark.TsMs > start || s.tape[symbol].ts == 0
		s.dayUnknown = s.dayUnknown || unknown
		s.dayCycle.Positions[symbol] = exec.CyclePosition{Qty: p.Qty, Basis: mark.Price, BasisUnknown: unknown}
	}
	return true
}

func (s *Stock) revalue() {
	b := s.b
	b.recomputeAccountLocked()
	valuation := ""
	for symbol, p := range b.pos {
		if p.Qty == 0 {
			continue
		}
		if s.savedMarks[symbol].TsMs == 0 {
			valuation = "incomplete"
			break
		}
		if s.tape[symbol].ts == 0 {
			valuation = "stale"
		}
	}
	var restored []string
	for symbol := range s.restored {
		if p := b.pos[symbol]; p != nil && p.Qty != 0 {
			restored = append(restored, symbol)
		}
	}
	slices.Sort(restored)
	b.acct.Paper = &exec.PaperAccount{Restored: restored, Period: s.period, StartedMs: s.started, Funding: b.acct.SodEquity,
		Total: b.acct.Equity - b.acct.SodEquity, Realized: b.acct.Realized,
		Unrealized: b.acct.Equity - b.acct.SodEquity - b.acct.Realized, Valuation: valuation,
		CycleStartMs: s.dayCycle.StartMs, CycleRealized: s.dayCycle.Realized, RealizedUnknown: s.dayCycle.RealizedUnknown}
	b.acct.DayPnL = b.acct.Equity - s.dayEquity
	b.acct.DayPnLSource, b.acct.DayPnLProvisional = "simulator", s.dayUnknown
}

func (s *Stock) Capabilities() exec.Capabilities {
	return exec.Capabilities{NativeReplace: true, FlattenAll: true, ResetBalance: true, CalculatedDayPnL: true}
}
func (s *Stock) SimulatesStockShorts()           {}
func (s *Stock) PaperPeriodID() string           { return *s.committedPeriod.Load() }
func (s *Stock) Events() <-chan exec.BrokerEvent { return s.b.ev }
func (s *Stock) Snapshot(ctx context.Context) (exec.AccountSnapshot, []exec.Position, []exec.Order, error) {
	return s.b.Snapshot(ctx)
}

func (s *Stock) enqueue(event exec.BrokerEvent) {
	s.pending = append(s.pending, event)
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *Stock) Run(ctx context.Context) {
	ticker := s.b.clk.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C():
			s.advance()
		case <-s.wake:
		}
		s.b.mu.Lock()
		pending := s.pending
		s.pending = nil
		s.b.mu.Unlock()
		for _, event := range pending {
			select {
			case s.b.ev <- event:
			case <-ctx.Done():
				return
			}
		}
	}
}

func (s *Stock) AttachDemand(demand func(string, bool, bool), coverage func(string) uint64, loss func() uint64) {
	s.b.mu.Lock()
	defer s.b.mu.Unlock()
	s.demand, s.coverage, s.bookLoss = demand, coverage, loss
	s.updateDemand()
}

func (s *Stock) updateDemand() {
	if s.demand == nil {
		return
	}
	next := map[string]uint8{}
	for symbol, p := range s.b.pos {
		if p.Qty != 0 {
			next[symbol] = 1
		}
	}
	for _, o := range s.b.orders {
		next[o.Symbol] = 2
	}
	for symbol := range s.demanded {
		if next[symbol] == 0 {
			s.demand(symbol, false, false)
		}
	}
	for symbol, mode := range next {
		if s.demanded[symbol] != mode {
			s.demand(symbol, true, mode == 2)
		}
	}
	s.demanded = next
}

func (s *Stock) commit(before stockCheckpoint, events []exec.Event, flatten ...bool) error {
	s.revalue()
	next := s.checkpoint()
	next.Closed = s.closed
	s.closed = nil
	s.lastStorageAttempt = s.b.now()
	seqs, err := s.store.CommitPaper(next, events)
	if err != nil {
		s.restore(before.PaperCheckpoint)
		s.working = before.working
		s.restored = before.restored
		clear(s.sides)
		clear(s.tape)
		for id, work := range s.working {
			if s.b.orders[id] == nil {
				delete(s.working, id)
				continue
			}
			work.queue = nil
			s.working[id] = work
		}
		for id, o := range s.b.orders {
			if _, ok := s.working[id]; !ok {
				s.working[id] = s.newWorking(o, nil)
			}
		}
		slog.Error("persist stock simulator", "venue", s.b.venue, "error", err)
		s.storageFailed = true
		s.revalue()
		s.b.acct.Paper.Valuation = "storage-error"
		s.enqueue(exec.BrokerAccount{Account: s.b.acct})
		s.details("")
		return err
	}
	batch := exec.PaperCommit{Venue: s.b.venue, Period: s.period, Sequences: seqs}
	if len(flatten) > 0 && flatten[0] {
		batch.Flatten = s.b.venue
	}
	for _, event := range events {
		batch.Events = append(batch.Events, event.(exec.BrokerEvent))
	}
	batch.Events = append(batch.Events, exec.BrokerPositions{V: s.b.venue, Positions: s.b.positionsLocked()},
		exec.BrokerAccount{Account: s.b.acct})
	s.enqueue(batch)
	s.storageFailed = false
	s.lastAccountPublish = s.b.now()
	s.updateDemand()
	return nil
}

func orderSession(s exec.OrderSession, now time.Time) exec.OrderSession {
	if s != exec.SessionAuto {
		return s
	}
	switch session.PhaseAt(now) {
	case session.PreMarket, session.PostMarket:
		return exec.SessionExtended
	default:
		return exec.SessionRTH
	}
}

func (s *Stock) newWorking(o *exec.Order, risk *exec.PaperRisk) paperWorking {
	s.sequence++
	w := paperWorking{entered: s.b.now(), eligible: s.b.now() + s.b.fillLatencyMs, priority: s.sequence, risk: risk}
	if o.TIF == exec.TIFDay {
		schedule := session.Schedule(s.b.clk.Now())
		if !schedule.TradingDay || (o.Session == exec.SessionRTH && s.b.now() >= schedule.Close.UnixMilli()) ||
			(s.b.now() >= schedule.DataClose.UnixMilli() && o.Session == exec.SessionExtended) {
			schedule = session.Schedule(session.NextTradingDay(s.b.clk.Now()))
		}
		deadline := schedule.Close
		if o.Session == exec.SessionExtended {
			deadline = schedule.DataClose
		}
		w.deadline = deadline.UnixMilli()
	}
	return w
}

func (s *Stock) SubmitOrder(ctx context.Context, req exec.OrderRequest) (exec.OrderAck, error) {
	b := s.b
	b.mu.Lock()
	defer b.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return exec.OrderAck{}, err
	}
	if req.Venue != b.venue || (req.PaperPeriod != "" && req.PaperPeriod != s.period) {
		return exec.OrderAck{}, errors.New("simulator account period changed")
	}
	if err := req.Validate(); err != nil {
		return exec.OrderAck{}, err
	}
	if req.Type == exec.TypeMarket && session.PhaseAt(b.clk.Now()) != session.RTH {
		return exec.OrderAck{}, errors.New("simulator market orders require regular hours")
	}
	if req.ClientOrderID == "" || b.orders[req.ClientOrderID] != nil || math.IsNaN(req.Qty) || math.IsInf(req.Qty, 0) || math.IsNaN(req.LimitPrice) || math.IsInf(req.LimitPrice, 0) || math.IsNaN(req.StopPrice) || math.IsInf(req.StopPrice, 0) ||
		req.Session == exec.SessionOvernight || req.Type > exec.TypeStopLimit {
		return exec.OrderAck{}, errors.New("invalid simulator order")
	}
	before := s.before()
	s.refreshDay(b.clk.Now(), false)
	o := &exec.Order{Venue: b.venue, ID: req.ClientOrderID, BrokerOrderID: req.ClientOrderID,
		Symbol: req.Symbol, Side: req.Side, Type: req.Type, TIF: req.TIF, Session: orderSession(req.Session, b.clk.Now()),
		Qty: req.Qty, LeavesQty: req.Qty, LimitPrice: req.LimitPrice, StopPrice: req.StopPrice,
		Status: exec.StatusAccepted, CreatedMs: b.now(), UpdatedMs: b.now()}
	w := s.newWorking(o, req.PaperRisk)
	if req.PaperDeadline > 0 && (w.deadline == 0 || req.PaperDeadline < w.deadline) {
		w.deadline = req.PaperDeadline
	}
	s.working[o.ID], b.orders[o.ID] = w, o
	events := []exec.Event{exec.OrderAccepted{V: b.venue, OID: o.ID, BrokerOrderID: o.ID, Ts: b.now()}}
	events = append(events, s.matchBook(o.Symbol)...)
	if err := s.commit(before, events); err != nil {
		return exec.OrderAck{}, err
	}
	s.details(o.Symbol)
	return exec.OrderAck{OrderID: o.ID, BrokerOrderID: o.ID, Accepted: true}, nil
}

func (s *Stock) ReplaceOrder(ctx context.Context, id string, r exec.ReplaceRequest) error {
	b := s.b
	b.mu.Lock()
	defer b.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	o := b.orders[id]
	if o == nil {
		return errors.New("simulator order is no longer working")
	}
	if !(r.Qty > o.ExecutedQty) || math.IsInf(r.Qty, 0) || math.IsNaN(r.LimitPrice) || math.IsInf(r.LimitPrice, 0) || math.IsNaN(r.StopPrice) || math.IsInf(r.StopPrice, 0) {
		return errors.New("invalid simulator replacement quantity")
	}
	before := s.before()
	w := s.working[id]
	if r.Qty > o.Qty || r.LimitPrice != o.LimitPrice || r.StopPrice != o.StopPrice {
		s.sequence++
		w.entered, w.priority, w.queue = b.now(), s.sequence, nil
		s.working[id] = w
	}
	o.Qty, o.LeavesQty, o.LimitPrice, o.StopPrice, o.UpdatedMs = r.Qty, r.Qty-o.ExecutedQty, r.LimitPrice, r.StopPrice, b.now()
	events := []exec.Event{exec.OrderReplaced{V: b.venue, OID: id, NewQty: r.Qty, NewLimit: r.LimitPrice, NewStop: r.StopPrice, Ts: b.now()}}
	events = append(events, s.matchBook(o.Symbol)...)
	if err := s.commit(before, events); err != nil {
		return err
	}
	s.details(o.Symbol)
	return nil
}

func (s *Stock) CancelOrder(_ context.Context, id string) error {
	return s.cancel(id, "")
}
func (s *Stock) CancelAll(_ context.Context, symbol string) error {
	return s.cancel("", symbol)
}
func (s *Stock) cancel(id, symbol string) error {
	b := s.b
	b.mu.Lock()
	defer b.mu.Unlock()
	before := s.before()
	var events []exec.Event
	for _, o := range before.Orders {
		if (id != "" && o.ID != id) || (symbol != "" && o.Symbol != symbol) {
			continue
		}
		s.remove(o.ID)
		events = append(events, exec.OrderCanceled{V: b.venue, OID: o.ID, Ts: b.now()})
	}
	if len(events) == 0 {
		return nil
	}
	if err := s.commit(before, events); err != nil {
		return err
	}
	s.details(symbol)
	return nil
}

func (s *Stock) remove(id string) {
	delete(s.b.orders, id)
	delete(s.working, id)
}

func (s *Stock) Flatten(context.Context) error { return s.FlattenPaper("") }
func (s *Stock) ResetBalance(_ context.Context, cash float64) error {
	_, err := s.ResetPaper(s.PaperPeriodID(), cash)
	return err
}

func (s *Stock) ResetPaper(period string, cash float64) (exec.AccountSnapshot, error) {
	b := s.b
	b.mu.Lock()
	defer b.mu.Unlock()
	if period != s.period {
		return exec.AccountSnapshot{}, errors.New("simulator account period changed")
	}
	if cash <= 0 || math.IsNaN(cash) || math.IsInf(cash, 0) {
		return exec.AccountSnapshot{}, errors.New("invalid simulator funding")
	}
	next := s.newPeriod(cash)
	if err := s.store.ResetPaper(period, next); err != nil {
		return exec.AccountSnapshot{}, err
	}
	s.restore(next)
	clear(s.working)
	clear(s.restored)
	s.closed, s.pending = nil, nil
	s.lastStorageAttempt, s.lastMarkSave, s.lastAccountPublish = next.StartedMs, next.StartedMs, next.StartedMs
	s.storageFailed, s.marksDirty = false, false
	s.committedPeriod.Store(&next.Period)
	s.updateDemand()
	return b.acct, nil
}

func (s *Stock) FlattenPaper(period string) error {
	b := s.b
	b.mu.Lock()
	defer b.mu.Unlock()
	if period != "" && period != s.period {
		return exec.ErrFlattenRejected
	}
	before := s.before()
	var events []exec.Event
	positions := before.Positions
	sort.Slice(positions, func(i, j int) bool { return positions[i].Symbol < positions[j].Symbol })
	for _, p := range positions {
		phase := session.PhaseAt(b.clk.Now())
		if p.Qty == 0 || (phase != session.PreMarket && phase != session.RTH && phase != session.PostMarket) || !s.bookReady(p.Symbol) {
			continue
		}
		side := exec.SideSell
		if p.Qty < 0 {
			side = exec.SideCover
		}
		o := &exec.Order{ID: "ETpaper-" + rand.Text(), Venue: b.venue, Symbol: p.Symbol, Side: side,
			Type: exec.TypeMarket, Session: orderSession(exec.SessionAuto, b.clk.Now()), TIF: exec.TIFIOC,
			Qty: math.Abs(p.Qty), LeavesQty: math.Abs(p.Qty), CreatedMs: b.now(), UpdatedMs: b.now(), Status: exec.StatusAccepted}
		events = append(events, exec.OrderSubmitted{Order: *o}, exec.OrderAccepted{V: b.venue, OID: o.ID, BrokerOrderID: o.ID, Ts: b.now()})
		if phase != session.RTH {
			book := s.sides[p.Symbol].book
			touch := book.Bids[0].Price
			if side == exec.SideCover {
				touch = book.Asks[0].Price
			}
			o.Type, o.LimitPrice = exec.TypeLimit, slippedPrice(side, touch, b.slippageBps)
			events[len(events)-2] = exec.OrderSubmitted{Order: *o}
		}
		events = append(events, s.walk(o, "book")...)
		if o.LeavesQty > 0 {
			events = append(events, exec.OrderCanceled{V: b.venue, OID: o.ID, Ts: b.now(), Reason: "insufficient simulator liquidity"})
		}
	}
	if err := s.commit(before, events, true); err != nil {
		return err
	}
	if len(b.pos) > 0 {
		return exec.ErrFlattenRejected
	}
	return nil
}
