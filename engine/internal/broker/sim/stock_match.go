package sim

import (
	"math"
	"sort"
	"strconv"
	"time"

	"github.com/earlisreal/eTape/engine/internal/exec"
	"github.com/earlisreal/eTape/engine/internal/feed"
	"github.com/earlisreal/eTape/engine/internal/session"
)

const paperBookAge = 5 * time.Second

type paperBook struct {
	book       feed.Book
	phase      session.Phase
	coverage   uint64
	bids, asks map[float64]paperLevel
}

type paperLevel struct {
	displayed int64
	unspent   float64
}

// Preserve used size at prices displaced beyond the visible depth. An absent
// price within the observed range establishes zero displayed liquidity.
func bookLiquidity(levels []feed.BookLevel, budget map[float64]paperLevel, bids bool) map[float64]paperLevel {
	if budget == nil {
		budget = make(map[float64]paperLevel, len(levels))
	}
	last := levels[len(levels)-1].Price
	current := make(map[float64]bool, len(levels))
	for _, level := range levels {
		current[level.Price] = true
		prior := budget[level.Price]
		prior.unspent = min(float64(level.Volume), prior.unspent+float64(max(0, level.Volume-prior.displayed)))
		prior.displayed = level.Volume
		budget[level.Price] = prior
	}
	for price, level := range budget {
		if !current[price] && ((bids && price >= last) || (!bids && price <= last) || level.unspent == float64(level.displayed)) {
			delete(budget, price)
		}
	}
	return budget
}

func validDepth(levels []feed.BookLevel, bids bool) bool {
	for i, l := range levels {
		if l.Price <= 0 || math.IsNaN(l.Price) || math.IsInf(l.Price, 0) || l.Volume <= 0 {
			return false
		}
		if i > 0 && ((bids && l.Price >= levels[i-1].Price) || (!bids && l.Price <= levels[i-1].Price)) {
			return false
		}
	}
	return len(levels) > 0
}

func (s *Stock) LiveBook(book feed.Book) { s.VerifiedBook(book, 0) }

func (s *Stock) VerifiedBook(book feed.Book, coverage uint64) {
	b := s.b
	b.mu.Lock()
	defer b.mu.Unlock()
	if !validDepth(book.Bids, true) || !validDepth(book.Asks, false) || book.Bids[0].Price >= book.Asks[0].Price {
		s.clearBook(book.Symbol)
		s.details(book.Symbol)
		return
	}
	prior := s.sides[book.Symbol]
	phase := session.PhaseAt(time.UnixMilli(book.Source.ReceiptMs))
	if phase != session.PhaseAt(b.clk.Now()) || book.Source.ReceiptMs <= 0 || book.Source.ReceiptMs > b.now() || b.now()-book.Source.ReceiptMs > paperBookAge.Milliseconds() {
		return
	}
	if prior.phase != phase || prior.coverage != coverage || prior.book.Source.Connection != book.Source.Connection || prior.book.Source.Loss != book.Source.Loss {
		s.clearBook(book.Symbol)
		prior = paperBook{}
	}
	if prior.book.Source.ReceiptMs > book.Source.ReceiptMs ||
		prior.book.Source.ReceiptMs == book.Source.ReceiptMs && prior.book.Source.Ingress >= book.Source.Ingress && prior.book.Source.ReceiptMs != 0 {
		return
	}
	if regressedBookClock(prior.book.BidTsMs, book.BidTsMs) || regressedBookClock(prior.book.AskTsMs, book.AskTsMs) {
		return
	}
	updated := paperBook{book: book, phase: phase, coverage: coverage}
	if prior.bids != nil {
		updated.bids = bookLiquidity(book.Bids, prior.bids, true)
		updated.asks = bookLiquidity(book.Asks, prior.asks, false)
	}
	if book.Source.ReceiptMs-prior.book.Source.ReceiptMs > paperBookAge.Milliseconds() {
		s.clearBook(book.Symbol)
	}
	s.sides[book.Symbol] = updated
	s.processBook(book.Symbol)
}

func regressedBookClock(previous, current *int64) bool {
	return previous != nil && current != nil && *current > 0 && *current < *previous
}

func (s *Stock) LiveGap() {
	s.b.mu.Lock()
	defer s.b.mu.Unlock()
	clear(s.tape)
	for symbol := range s.sides {
		s.clearBook(symbol)
	}
	s.revalue()
	s.enqueue(exec.BrokerAccount{Account: s.b.acct})
	s.details("")
}

func (s *Stock) SetSuspended(symbol string, suspended bool) {
	s.b.mu.Lock()
	defer s.b.mu.Unlock()
	if suspended {
		s.suspended[symbol] = true
		s.clearBook(symbol)
	} else {
		delete(s.suspended, symbol)
	}
	s.details(symbol)
}

func (s *Stock) clearBook(symbol string) {
	delete(s.sides, symbol)
	for id, o := range s.b.orders {
		if o.Symbol == symbol {
			w := s.working[id]
			w.queue = nil
			s.working[id] = w
		}
	}
}

func (s *Stock) bookReady(symbol string) bool {
	b := s.sides[symbol]
	if s.storageFailed || s.marketHealthy != nil && !s.marketHealthy() {
		return false
	}
	if s.coverage != nil && (b.coverage == 0 || s.coverage(symbol) != b.coverage) {
		return false
	}
	if s.bookLoss != nil && s.bookLoss() != b.book.Source.Loss {
		return false
	}
	return !s.suspended[symbol] && b.book.Source.ReceiptMs > 0 &&
		s.b.now()-b.book.Source.ReceiptMs <= paperBookAge.Milliseconds() && b.phase == session.PhaseAt(s.b.clk.Now())
}

func (s *Stock) eligible(o *exec.Order) bool {
	return s.b.now() >= s.working[o.ID].eligible && s.inSession(o)
}

func (s *Stock) inSession(o *exec.Order) bool {
	w := s.working[o.ID]
	if w.deadline != 0 && s.b.now() >= w.deadline {
		return false
	}
	phase := session.PhaseAt(s.b.clk.Now())
	if phase == session.RTH {
		return true
	}
	return o.Session == exec.SessionExtended && o.Type != exec.TypeMarket && (phase == session.PreMarket || phase == session.PostMarket)
}

func (s *Stock) interested(symbol string) bool {
	if p := s.b.pos[symbol]; p != nil && p.Qty != 0 {
		return true
	}
	for _, o := range s.b.orders {
		if o.Symbol == symbol {
			return true
		}
	}
	// Focused panels can warm the book before the first order.
	return s.demand == nil
}

func (s *Stock) processBook(symbol string) {
	if !s.interested(symbol) {
		return
	}
	before := s.before()
	rolled := s.refreshDay(s.b.clk.Now(), false)
	if events := s.matchBook(symbol); len(events) > 0 || rolled {
		_ = s.commit(before, events)
	}
	s.details(symbol)
}

func buySide(side exec.Side) bool { return side == exec.SideBuy || side == exec.SideCover }

func (s *Stock) sortedOrders(symbol string) []*exec.Order {
	var orders []*exec.Order
	for _, o := range s.b.orders {
		if o.Symbol == symbol {
			orders = append(orders, o)
		}
	}
	sort.Slice(orders, func(i, j int) bool {
		a, b := orders[i], orders[j]
		buy := buySide(a.Side)
		if buy != buySide(b.Side) {
			return buy
		}
		if (a.Type == exec.TypeMarket) != (b.Type == exec.TypeMarket) {
			return a.Type == exec.TypeMarket
		}
		if a.LimitPrice != b.LimitPrice {
			if buy {
				return a.LimitPrice > b.LimitPrice
			}
			return a.LimitPrice < b.LimitPrice
		}
		return s.working[a.ID].priority < s.working[b.ID].priority
	})
	return orders
}

func (s *Stock) matchBook(symbol string) []exec.Event {
	if !s.bookReady(symbol) {
		return nil
	}
	var events []exec.Event
	for _, o := range s.sortedOrders(symbol) {
		if !s.eligible(o) || (o.Type != exec.TypeMarket && o.Type != exec.TypeLimit) {
			continue
		}
		events = append(events, s.walk(o, "book")...)
		if o.LeavesQty <= 0 {
			continue
		}
		switch o.TIF {
		case exec.TIFFOK:
			s.remove(o.ID)
			events = append(events, exec.OrderRejected{V: s.b.venue, OID: o.ID, Reason: "insufficient simulator liquidity for FOK", Ts: s.b.now()})
		case exec.TIFIOC:
			s.remove(o.ID)
			events = append(events, exec.OrderCanceled{V: s.b.venue, OID: o.ID, Ts: s.b.now()})
		default:
			if s.realistic && o.Type == exec.TypeLimit {
				s.join(o)
			}
		}
	}
	return events
}

func (s *Stock) walk(o *exec.Order, reason string) []exec.Event {
	book := s.sides[o.Symbol]
	if book.bids == nil {
		book.bids = bookLiquidity(book.book.Bids, nil, true)
		book.asks = bookLiquidity(book.book.Asks, nil, false)
		s.sides[o.Symbol] = book
	}
	levels, available := book.book.Bids, book.bids
	if buySide(o.Side) {
		levels, available = book.book.Asks, book.asks
	}
	type levelFill struct{ raw, price, qty float64 }
	var takes []levelFill
	left := s.reducingLeaves(o)
	for _, level := range levels {
		px := slippedPrice(o.Side, level.Price, s.b.slippageBps)
		if o.Type == exec.TypeLimit && !marketable(o.Side, o.LimitPrice, px) {
			break
		}
		q := min(left, available[level.Price].unspent)
		if q <= 0 {
			continue
		}
		takes = append(takes, levelFill{level.Price, px, q})
		left -= q
		if left <= 0 {
			break
		}
	}
	if o.TIF == exec.TIFFOK && (left > 1e-9 || s.reducingLeaves(o) < o.LeavesQty) {
		return nil
	}
	var events []exec.Event
	for _, take := range takes {
		level := available[take.raw]
		level.unspent -= take.qty
		available[take.raw] = level
		events = append(events, s.fill(o, take.qty, take.price, exec.PaperExecution{
			Reason: reason, Level: take.raw, EvidenceMs: book.book.Source.ReceiptMs, PriceSource: "book"}))
	}
	return events
}

func (s *Stock) join(o *exec.Order) {
	w := s.working[o.ID]
	if w.queue != nil {
		return
	}
	book := s.sides[o.Symbol].book
	levels := book.Bids
	if !buySide(o.Side) {
		levels = book.Asks
	}
	if len(levels) == 0 {
		return
	}
	last := levels[len(levels)-1].Price
	if (buySide(o.Side) && o.LimitPrice < last) || (!buySide(o.Side) && o.LimitPrice > last) {
		return
	}
	var ahead float64
	for _, level := range levels {
		if o.LimitPrice == level.Price {
			ahead = float64(level.Volume)
			break
		}
	}
	w.queue, w.joined = &ahead, max(s.b.now(), book.Source.ReceiptMs)
	s.working[o.ID] = w
}

func (s *Stock) reducingLeaves(o *exec.Order) float64 {
	if o.Side != exec.SideSell && o.Side != exec.SideCover {
		return o.LeavesQty
	}
	p := s.b.pos[o.Symbol]
	if p == nil || (p.Qty > 0) == buySide(o.Side) {
		return 0
	}
	return min(o.LeavesQty, math.Abs(p.Qty))
}

func (s *Stock) fill(o *exec.Order, qty, price float64, evidence exec.PaperExecution) exec.OrderFilled {
	b := s.b
	now := b.clk.Now()
	s.refreshDay(now, false)
	pos := b.pos[o.Symbol]
	var entry float64
	opening := pos == nil || pos.Qty == 0
	flip := false
	if !opening && (pos.Qty > 0) != buySide(o.Side) {
		entry = pos.AvgPrice
		flip = qty > math.Abs(pos.Qty)
	}
	event := b.fillLockedAt(o, qty, price, now.UnixMilli())[0].(exec.OrderFilled)
	s.dayCycle.ApplyFill(event.F)
	if p := b.pos[o.Symbol]; math.Abs(p.Qty) < 1e-9 {
		delete(b.pos, o.Symbol)
		delete(s.restored, o.Symbol)
	} else if opening || flip {
		delete(s.restored, o.Symbol)
		p.OpenedMs = b.now()
	}
	work := s.working[o.ID]
	if o.LeavesQty < 1e-9 {
		s.remove(o.ID)
		event.LeavesQty = 0
	}
	s.sequence++
	evidence.ID = s.period + ":" + strconv.FormatInt(s.sequence, 10)
	evidence.Period, evidence.Model, evidence.Version = s.period, "book", 1
	if s.realistic {
		evidence.Model = "book+tape"
	}
	evidence.Risk, evidence.LatencyMs, evidence.SlippageBps = work.risk, b.fillLatencyMs, b.slippageBps
	event.F.EntryPrice, event.F.Paper, event.PositionExecID = entry, &evidence, evidence.ID
	if trip := exec.FoldPaperTrade(s.trips, &event.F); trip != nil {
		s.closed = append(s.closed, *trip)
	}
	return event
}

func passivePrint(t feed.Tick) bool {
	if !t.LastEligible || !t.VolumeEligible || t.Volume <= 0 || t.Dir == feed.Neutral {
		return false
	}
	switch t.Condition {
	case feed.TradeConditionAutomaticMatch, feed.TradeConditionIntermarketSweep,
		feed.TradeConditionFormT, feed.TradeConditionExtendedHours:
		return true
	}
	return false
}

func (s *Stock) LivePrint(t feed.Tick) {
	b := s.b
	b.mu.Lock()
	defer b.mu.Unlock()
	if !s.interested(t.Symbol) || s.suspended[t.Symbol] || t.Delivery != feed.DeliveryRealtime ||
		t.Seq <= 0 || t.TsMs <= 0 || t.Price <= 0 || math.IsNaN(t.Price) || math.IsInf(t.Price, 0) || !t.LastEligible {
		return
	}
	receipt := t.SourceRef().ReceiptMs
	if receipt <= 0 {
		receipt = t.RecvTsMs
	}
	if receipt <= 0 || receipt > b.now() || b.now()-receipt > 2000 ||
		session.PhaseAt(time.UnixMilli(receipt)) != session.PhaseAt(b.clk.Now()) || session.PhaseAt(time.UnixMilli(t.TsMs)) != session.PhaseAt(b.clk.Now()) {
		return
	}
	prev, day := s.tape[t.Symbol], session.DayMs(t.TsMs)
	if t.TsMs < prev.ts || (prev.day == day && t.Seq <= prev.seq) {
		return
	}
	before := s.before()
	rolled := s.refreshDay(b.clk.Now(), false)
	s.tape[t.Symbol] = paperPrint{seq: t.Seq, ts: t.TsMs, day: day}
	s.savedMarks[t.Symbol] = exec.PaperMark{Price: t.Price, TsMs: t.TsMs}
	b.marks[t.Symbol] = t.Price
	if p := b.pos[t.Symbol]; p != nil && p.Qty != 0 {
		s.marksDirty = true
		s.revalue()
	}
	var events []exec.Event
	if s.realistic && s.bookReady(t.Symbol) && passivePrint(t) {
		events = append(events, s.matchPrint(t, receipt)...)
	}
	triggered := false
	for _, o := range s.sortedOrders(t.Symbol) {
		w := s.working[o.ID]
		if (o.Type == exec.TypeStop || o.Type == exec.TypeStopLimit) && s.inSession(o) && receipt > w.entered && stopTriggered(o.Side, o.StopPrice, t.Price) {
			if o.Type == exec.TypeStop {
				o.Type = exec.TypeMarket
			} else {
				o.Type = exec.TypeLimit
			}
			triggered = true
		}
	}
	if triggered {
		events = append(events, s.matchBook(t.Symbol)...)
	}
	if len(events) > 0 || triggered || rolled {
		_ = s.commit(before, events)
	}
	s.details(t.Symbol)
}

func (s *Stock) matchPrint(t feed.Tick, receipt int64) []exec.Event {
	var events []exec.Event
	remaining := float64(t.Volume)
	var price, external float64
	for _, o := range s.sortedOrders(t.Symbol) {
		w := s.working[o.ID]
		if o.Type != exec.TypeLimit || w.queue == nil || !s.eligible(o) || receipt <= max(w.eligible, w.entered, w.joined) ||
			buySide(o.Side) != (t.Dir == feed.Sell) || !marketable(o.Side, o.LimitPrice, t.Price) {
			continue
		}
		if price != o.LimitPrice {
			price, external = o.LimitPrice, 0
		}
		ahead := *w.queue
		if t.Price != o.LimitPrice {
			ahead = 0
		}
		debit := min(remaining, max(0, ahead-external))
		*w.queue = max(0, ahead-external-debit)
		external += debit
		remaining -= debit
		qty := min(s.reducingLeaves(o), remaining)
		if qty > 0 {
			events = append(events, s.fill(o, qty, o.LimitPrice, exec.PaperExecution{Reason: "tape", PriceSource: "resting-limit",
				EvidenceMs: receipt, PrintSeq: strconv.FormatInt(t.Seq, 10), QueueAhead: ahead, Level: t.Price}))
			remaining -= qty
		}
	}
	return events
}

func (s *Stock) details(symbol string) {
	b := s.b
	for _, o := range b.orders {
		if symbol != "" && o.Symbol != symbol {
			continue
		}
		var ahead *float64
		waiting := ""
		w := s.working[o.ID]
		switch {
		case s.storageFailed:
			waiting = "Simulator storage error"
		case s.suspended[o.Symbol]:
			waiting = "Trading suspended"
		case b.now() < w.eligible:
			waiting = "Waiting for order latency"
		case !s.eligible(o):
			waiting = "Waiting for eligible session"
		case !s.bookReady(o.Symbol):
			waiting = "Waiting for verified Level 2"
		case s.realistic && w.queue == nil && o.Type == exec.TypeLimit:
			waiting = "Waiting for depth at limit"
		case w.queue != nil:
			n := *w.queue
			for id, prior := range b.orders {
				if prior.Symbol == o.Symbol && prior.LimitPrice == o.LimitPrice && buySide(prior.Side) == buySide(o.Side) &&
					s.working[id].queue != nil && s.working[id].priority < w.priority {
					n += prior.LeavesQty
				}
			}
			ahead = &n
		}
		sameAhead := o.PaperAhead == nil && ahead == nil || o.PaperAhead != nil && ahead != nil && *o.PaperAhead == *ahead
		if !sameAhead || waiting != o.PaperWaiting {
			o.PaperAhead, o.PaperWaiting = ahead, waiting
			s.enqueue(exec.PaperOrderDetails{Venue: b.venue, OrderID: o.ID, Ahead: ahead, Waiting: waiting})
		}
	}
}

func (s *Stock) advance() {
	b := s.b
	b.mu.Lock()
	defer b.mu.Unlock()
	for symbol, book := range s.sides {
		if b.now()-book.book.Source.ReceiptMs > 60_000 && !s.interested(symbol) {
			delete(s.sides, symbol)
		}
	}
	before := s.before()
	if s.storageFailed {
		if b.now()-s.lastStorageAttempt >= 5000 {
			_ = s.commit(before, nil)
		}
		return
	}
	rolled := s.refreshDay(b.clk.Now(), false)
	var events []exec.Event
	symbols := map[string]bool{}
	for _, o := range before.Orders {
		w := s.working[o.ID]
		if w.deadline != 0 && b.now() >= w.deadline {
			s.remove(o.ID)
			events = append(events, exec.OrderExpired{V: b.venue, OID: o.ID, Ts: b.now()})
		} else {
			symbols[o.Symbol] = true
		}
	}
	for symbol := range symbols {
		if !s.bookReady(symbol) {
			continue
		}
		events = append(events, s.matchBook(symbol)...)
	}
	if len(events) > 0 || rolled || s.marksDirty && b.now()-s.lastMarkSave >= 5000 {
		if s.commit(before, events) == nil {
			s.lastMarkSave = b.now()
			s.marksDirty = false
		}
	} else if !s.storageFailed && (s.marksDirty || b.now()-s.lastAccountPublish >= 5000) {
		s.revalue()
		s.lastAccountPublish = b.now()
		s.enqueue(exec.BrokerAccount{Account: b.acct})
	}
	s.details("")
}
