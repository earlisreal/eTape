package exec

import (
	"context"
	"maps"
	"strings"

	"github.com/earlisreal/eTape/engine/internal/session"
)

// PaperExecution describes the evidence and effective settings behind a stock
// simulator fill. Its ID is stable across delivery and recovery.
type PaperExecution struct {
	Fees        float64    `json:"fees"`
	Cycle       string     `json:"cycle"`
	NextCycle   string     `json:"nextCycle,omitempty"`
	NextQty     float64    `json:"nextQty,omitempty"`
	ID          string     `json:"id"`
	Period      string     `json:"period"`
	Model       string     `json:"model"`
	Version     int        `json:"version"`
	Reason      string     `json:"reason"`
	PriceSource string     `json:"priceSource,omitempty"`
	EvidenceMs  int64      `json:"evidenceMs,omitempty"`
	PrintSeq    string     `json:"printSeq,omitempty"`
	Level       float64    `json:"level,omitempty"`
	QueueAhead  float64    `json:"queueAhead,omitempty"`
	LatencyMs   int64      `json:"latencyMs"`
	SlippageBps float64    `json:"slippageBps"`
	Risk        *PaperRisk `json:"risk,omitempty"`
}

type PaperRisk struct {
	EntryID, ProtectionID, SharedEntryID, Mode        string
	Budget, SizingPrice, Stop, ExitLimit, ApprovedQty float64
}

type PaperAccount struct {
	Restored        []string
	Period          string
	StartedMs       int64
	Funding         float64
	Total           float64
	Realized        float64
	Unrealized      float64
	Valuation       string
	CycleStartMs    int64   `json:",omitempty"`
	CycleRealized   float64 `json:",omitempty"`
	RealizedUnknown bool    `json:",omitempty"`
}

type PaperMark struct {
	Price float64
	TsMs  int64
}

// PaperCheckpoint is committed with the corresponding execution events.
type PaperCheckpoint struct {
	Trips      map[string]PaperTrip
	Closed     []ClosedTrade `json:"-"` // newly closed in this transaction
	Period     string
	StartedMs  int64
	Sequence   int64
	CycleMs    int64
	DayEquity  float64
	DayUnknown bool
	DayCycle   *CycleCheckpoint `json:",omitempty"`
	Account    AccountSnapshot
	Positions  []Position
	Orders     []Order
	Marks      map[string]PaperMark
}

// RecoverPaperDay reconstructs legacy cycle positions by reversing the signed
// fills from the current holdings, then replaying them from the close.
func RecoverPaperDay(cp PaperCheckpoint, rows []FillRow) *CycleCheckpoint {
	day := &CycleCheckpoint{Venue: cp.Account.Venue, StartMs: cp.CycleMs, Positions: map[string]CyclePosition{}}
	quantities := make(map[string]float64, len(cp.Positions))
	for _, p := range cp.Positions {
		quantities[p.Symbol] = p.Qty
	}
	fills := make([]Fill, 0, len(rows))
	for _, row := range rows {
		if row.Paper == nil || row.Paper.Period != cp.Period {
			continue
		}
		side, ok := sideFromString(row.Side)
		if !ok {
			day.RealizedUnknown = true
			continue
		}
		if longward(side) {
			quantities[row.Symbol] -= row.Qty
		} else {
			quantities[row.Symbol] += row.Qty
		}
		fills = append(fills, Fill{Symbol: row.Symbol, Side: side, Qty: row.Qty, Price: row.Price})
	}
	for symbol, qty := range quantities {
		if qty = normalizedStockQuantity(symbol, qty); qty != 0 {
			mark := cp.Marks[symbol]
			known := !cp.DayUnknown && mark.Price > 0 && mark.TsMs >= cp.CycleMs-120_000 && mark.TsMs < cp.CycleMs
			day.Positions[symbol] = CyclePosition{Qty: qty, Basis: mark.Price, BasisUnknown: !known}
		}
	}
	for _, fill := range fills {
		day.ApplyFill(fill)
	}
	return day
}

// PaperCommit bundles backend-confirmed events with the authoritative account
// updates in the same delivery order as the transaction.
type PaperCommit struct {
	Venue     VenueID
	Period    string
	Flatten   VenueID
	Events    []BrokerEvent
	Sequences []int64 // One entry per durable lifecycle event, before projections.
}

func (PaperCommit) isBrokerEvent() {}

type PaperOrderDetails struct {
	Venue   VenueID
	OrderID string
	Ahead   *float64
	Waiting string
}

func (PaperOrderDetails) isBrokerEvent() {}

type stockPaperBroker interface {
	PaperPeriodID() string
	ResetPaper(string, float64) (AccountSnapshot, error)
	FlattenPaper(string) error
}

func (c *Core) paperReady(venue VenueID) bool {
	paper, ok := c.brokers[venue].(stockPaperBroker)
	if !ok {
		return true
	}
	account := c.state.Venue(venue).Account.Paper
	return account != nil && account.Period == paper.PaperPeriodID()
}

func (c *Core) stampPaperRequest(req *OrderRequest, o Order, sizingPrice float64) bool {
	_, ok := c.brokers[req.Venue].(stockPaperBroker)
	if !ok {
		return true
	}
	if !c.paperReady(req.Venue) {
		return false
	}
	req.PaperPeriod = c.state.Venue(req.Venue).Account.Paper.Period
	if req.Session == SessionAuto {
		switch session.PhaseAt(c.clk.Now()) {
		case session.PreMarket, session.PostMarket:
			req.Session = SessionExtended
		default:
			req.Session = SessionRTH
		}
	}
	if o.Held != nil {
		req.PaperDeadline = o.Held.DeadlineMs
	}
	if r := o.RiskEntry; r != nil && r.Immediate != nil && r.Immediate.CancelAtMs > 0 {
		if req.PaperDeadline == 0 {
			req.PaperDeadline = r.Immediate.CancelAtMs
		} else {
			req.PaperDeadline = min(req.PaperDeadline, r.Immediate.CancelAtMs)
		}
	}
	entry := o
	if o.RiskEntryID != "" {
		entry = c.order(o.RiskEntryID)
	}
	r := entry.RiskEntry
	if r == nil {
		return true
	}
	stop := c.order(r.StopID)
	stopPrice := stop.StopPrice
	if r.AddStopPrice > 0 {
		stopPrice = r.AddStopPrice
	}
	if r.Immediate != nil {
		stopPrice = r.Immediate.StopPrice
	}
	req.PaperRisk = &PaperRisk{EntryID: entry.ID, ProtectionID: r.StopID, SharedEntryID: r.SharedEntryID,
		Mode: r.Mode, Budget: r.Budget, SizingPrice: sizingPrice, Stop: stopPrice, ExitLimit: stop.LimitPrice, ApprovedQty: entry.Qty}
	return true
}

func (c *Core) currentPaperPeriod(venue VenueID, period string) bool {
	broker, ok := c.brokers[venue].(stockPaperBroker)
	return ok && broker.PaperPeriodID() == period
}

func (c *Core) resetPaperState(ctx context.Context, account AccountSnapshot) {
	venue := account.Venue
	previous := c.state.Venue(venue)
	for id, order := range previous.Orders {
		if order.Held != nil {
			c.releaseHeld(id)
		}
		delete(previous.Orders, id)
		delete(c.protectionPending, id)
		delete(c.pendingRiskLateExits, id)
	}
	for id, owner := range c.state.orderIndex {
		if owner == venue {
			delete(c.state.orderIndex, id)
			delete(c.closed.seeded, id)
		}
	}
	maps.DeleteFunc(c.closed.active, func(_ string, o Order) bool { return o.Venue == venue })
	maps.DeleteFunc(c.closed.rows, func(_ string, o ClosedOrder) bool { return o.Order.Venue == venue })
	maps.DeleteFunc(c.trailCycles, func(k trailCycleKey, _ trailCycle) bool { return k.venue == venue })
	maps.DeleteFunc(c.positionExecIDs, func(k string, _ bool) bool { return strings.HasPrefix(k, string(venue)+"\x00") })
	delete(c.trailPositionChecks, venue)
	delete(c.protectionChecks, venue)
	c.protectionRevision[venue]++
	c.state.Venues[venue] = newVenueState()
	c.state.Venue(venue).PositionsReady = previous.PositionsReady
	c.state.ReconcileAccount(account)
	c.positionOpens.reconcilePositions(venue, nil)
	c.trades.reconcilePositions(venue, nil)
	c.cycles.reset(venue, session.TradingCycleStart(c.clk.Now()).UnixMilli(), nil)
	update := c.projectedAccount(venue)
	update.PaperReset = true
	// Deliver the boundary before further execution updates, even if the
	// consumer is catching up. Ordinary account updates can still be dropped.
	select {
	case c.updates <- update:
	case <-ctx.Done():
	}
}

func paperResponse(venue VenueID, period string, event BrokerEvent) BrokerEvent {
	if period == "" {
		return event
	}
	return PaperCommit{Venue: venue, Period: period, Events: []BrokerEvent{event}}
}
