package exec

import (
	"context"
	"fmt"
	"math"
	"strings"

	"github.com/earlisreal/eTape/engine/internal/session"
)

type LimitCushion struct {
	BookLevel int     `json:"bookLevel,omitempty"`
	Value     float64 `json:"value"`
	Unit      string  `json:"unit"`
}

// RiskEntry retains per-entry sizing; adds link to the original protection owner.
type RiskEntry struct {
	CycleClose                *riskCycleClose     `json:"cycleClose,omitempty"`
	Immediate                 *ImmediateRiskEntry `json:"immediate,omitempty"`
	MarketOnTriggerRTH        bool                `json:"marketOnTriggerRth,omitempty"`
	EntryStopDistancePct      *float64            `json:"entryStopDistancePct,omitempty"`
	ProtectionStopDistancePct *float64            `json:"protectionStopDistancePct,omitempty"`
	Fractional                bool                `json:"fractional,omitempty"`
	SharedEntryID             string              `json:"sharedEntryId,omitempty"`
	AddStopPrice              float64             `json:"addStopPrice,omitempty"`
	StopApplied               bool                `json:"stopApplied,omitempty"`
	StopID                    string              `json:"stopId"`
	Budget                    float64             `json:"budget"`
	Mode                      string              `json:"mode"`
	BuyCushion                LimitCushion        `json:"buyCushion"`
	SellCushion               LimitCushion        `json:"sellCushion"`
	Closing                   bool                `json:"closing,omitempty"`
	ProtectionCanceled        bool                `json:"protectionCanceled,omitempty"`
	Failure                   string              `json:"failure,omitempty"`
	FlatConfirmedQty          float64             `json:"flatConfirmedQty,omitempty"`
	Protection                *TrailConfig        `json:"protection,omitempty"`
	RetiredQty                float64             `json:"retiredQty,omitempty"`
}

type SubmitRiskEntry struct {
	MarketOnTriggerRTH                              bool
	EntryStopDistancePct, ProtectionStopDistancePct *float64
	ExpectedSession                                 *OrderSession
	Side                                            Side
	SharedEntryID                                   string
	Venue                                           VenueID
	Symbol                                          string
	BuyStop, SellStop                               float64
	Mode                                            string
	Value, MaxQty                                   float64
	BuyCushion, SellCushion                         LimitCushion
	Protection                                      *TrailConfig
}

func (SubmitRiskEntry) isCommand() {}

// One log append admits/edits both local legs before either can activate.
type RiskEntryChanged struct{ Entry, Stop Order }

func (RiskEntryChanged) isExecEvent()      {}
func (RiskEntryChanged) Kind() string      { return "risk_entry_changed" }
func (e RiskEntryChanged) Venue() VenueID  { return e.Entry.Venue }
func (e RiskEntryChanged) OrderID() string { return e.Entry.ID }
func (e RiskEntryChanged) TsMs() int64     { return e.Entry.UpdatedMs }

func riskLimit(stop float64, cushion LimitCushion, buy bool) (float64, error) {
	if !validLimitIfTouchedPrice(stop) || math.IsNaN(cushion.Value) || math.IsInf(cushion.Value, 0) || cushion.Value < 0 ||
		(cushion.Unit != "" && cushion.Unit != "$" && cushion.Unit != "%") {
		return 0, fmt.Errorf("invalid trigger or Limit Cushion")
	}
	if cushion.BookLevel != 0 {
		if cushion.BookLevel < 1 || cushion.BookLevel > 60 {
			return 0, fmt.Errorf("invalid Book level")
		}
		return stop, nil
	}
	distance := cushion.Value
	if cushion.Unit == "%" {
		distance = stop * cushion.Value / 100
	}
	price := stop - distance
	if buy {
		price = stop + distance
	}
	tick := 0.0001
	if price >= 1 {
		tick = 0.01
	}
	units := price / tick
	if buy {
		price = math.Ceil(units-1e-9) * tick
	} else {
		price = math.Floor(units+1e-9) * tick
	}
	if !validLimitIfTouchedPrice(price) {
		return 0, fmt.Errorf("invalid execution limit")
	}
	return price, nil
}

func stockRiskDistance(side Side, entry, exit float64) float64 {
	return math.Round(riskPosition(side, entry-exit)*10000) / 10000
}

func resolveStockCushion(cushion LimitCushion, pct *float64, entry, stop float64) LimitCushion {
	if pct == nil || cushion.BookLevel != 0 {
		return cushion
	}
	return LimitCushion{Value: math.Abs(entry-stop) * *pct / 100, Unit: "$"}
}

func (r RiskEntry) usesStopDistance() bool {
	return r.EntryStopDistancePct != nil || r.ProtectionStopDistancePct != nil
}

func riskExitSide(side Side) Side {
	if side == SideShort {
		return SideCover
	}
	return SideSell
}

func riskPosition(side Side, qty float64) float64 {
	if side == SideShort {
		return -qty
	}
	return qty
}

func riskStopTightens(side Side, proposed, current float64) bool {
	if side == SideShort {
		return proposed <= current+1e-9
	}
	return proposed+1e-9 >= current
}

func tighterRiskStop(side Side, a, b float64) float64 {
	if side == SideShort {
		return math.Min(a, b)
	}
	return math.Max(a, b)
}

func (c *Core) handleRiskEntry(ctx context.Context, cm SubmitRiskEntry, immediate *immediateRiskAdmission) CmdAck {
	if !c.paperReady(cm.Venue) {
		return CmdAck{Reason: "simulator account is still reconciling"}
	}
	blocked := func(reason string) CmdAck { return CmdAck{Reason: reason} }
	if cm.Side != SideBuy && cm.Side != SideShort {
		return blocked("invalid risk entry side")
	}
	if c.brokers[cm.Venue] == nil || cm.Symbol == "" {
		return blocked("missing symbol or execution venue")
	}
	if (cm.BuyCushion.BookLevel != 0 || cm.SellCushion.BookLevel != 0) && !strings.HasPrefix(cm.Symbol, "US.") {
		return blocked("book levels require a U.S. stock")
	}
	phase := session.PhaseAt(c.clk.Now())
	if phase != session.PreMarket && phase != session.RTH && phase != session.PostMarket {
		return blocked("risk entry is unavailable outside PRE/RTH/POST")
	}
	if !c.state.PositionsReady(cm.Venue) || c.state.Venue(cm.Venue).FlattenPending || c.riskPositionUncertain(cm.Venue, cm.Symbol) {
		return blocked("position data unavailable or flatten pending")
	}
	vs := c.state.Venue(cm.Venue)
	owner, sharedStop, reason := c.riskAddProtection(cm.Venue, cm.Symbol, cm.Side)
	if reason != "" {
		return blocked(reason)
	}
	if cm.SharedEntryID != owner.ID {
		return blocked("shared protection changed; review a new chart risk entry")
	}
	for _, orders := range []map[string]Order{vs.Orders, vs.ExternalOrders} {
		for _, o := range orders {
			if o.Symbol == cm.Symbol && o.Working() && o.ID != sharedStop.ID {
				if owner.ID != "" && o.RiskEntry != nil {
					return blocked("only one pending Chart Risk Entry is allowed")
				}
				return blocked("risk entry requires no other working orders")
			}
		}
	}
	if owner.ID != "" {
		if !riskStopTightens(cm.Side, cm.SellStop, sharedStop.StopPrice) {
			if cm.Side == SideShort {
				return blocked("add stop must keep or lower the shared stop")
			}
			return blocked("add stop must keep or raise the shared stop")
		}
		cm.SellCushion, cm.Protection = owner.RiskEntry.SellCushion, owner.RiskEntry.Protection
		cm.ProtectionStopDistancePct = nil
		if sharedStop.Held.Trail != nil {
			config := sharedStop.Held.Trail.Config
			cm.Protection, cm.SellCushion = &config, config.Cushion
		}
	}
	account := vs.Account
	if !riskAccountFresh(c.state, cm.Venue) || account.TsMs <= 0 || c.now()-account.TsMs > 30_000 || account.TsMs > c.now()+1000 {
		return blocked("fresh account data required")
	}
	if identity := c.heldLiveIdentity[cm.Venue]; identity != "" && c.heldLiveAck[cm.Venue] != identity {
		return blocked("live engine-held stop-limit requires account acknowledgement")
	}
	if math.IsNaN(cm.Value) || math.IsInf(cm.Value, 0) || cm.Value <= 0 || !finitePositive(cm.MaxQty) {
		return blocked("positive risk value and preview quantity required")
	}
	budget, funds := cm.Value, account.BuyingPower
	switch cm.Mode {
	case "Dollar":
	case "CashPct":
		budget = account.AvailableCash * cm.Value / 100
		funds = account.AvailableCash
	case "BuyingPowerPct":
		budget = account.BuyingPower * cm.Value / 100
	default:
		return blocked("invalid risk mode")
	}
	if cm.Mode != "Dollar" && cm.Value > 100 {
		return blocked("risk percentage must be at most 100")
	}
	cm.BuyCushion = resolveStockCushion(cm.BuyCushion, cm.EntryStopDistancePct, cm.BuyStop, cm.SellStop)
	cm.SellCushion = resolveStockCushion(cm.SellCushion, cm.ProtectionStopDistancePct, cm.BuyStop, cm.SellStop)
	buyLimit, err := riskLimit(cm.BuyStop, cm.BuyCushion, cm.Side == SideBuy)
	if immediate != nil {
		buyLimit, err = immediate.cmd.reviewedLimit(cm.BuyCushion)
	}
	if err != nil {
		return blocked(err.Error())
	}
	sellLimit, err := riskLimit(cm.SellStop, cm.SellCushion, cm.Side == SideShort)
	if err != nil || riskPosition(cm.Side, cm.BuyStop-cm.SellStop) <= 0 {
		return blocked("choose a protective stop on the loss side of the entry")
	}
	orderSession := SessionExtended
	route := OrderRequest{Venue: cm.Venue, Symbol: cm.Symbol, Side: cm.Side, Type: TypeLimit, TIF: TIFDay, Session: orderSession}
	if owner.ID != "" {
		route.Session = sharedStop.Session
	} else if phase == session.RTH && c.stockFractionalRouteReason(route) != "" {
		route.Session = SessionRTH
		if c.stockFractionalRouteReason(route) != "" {
			route.Session = SessionExtended
		}
	}
	orderSession = route.Session
	fractional := c.stockFractionalRouteReason(route) == ""
	if cm.ExpectedSession != nil && (*cm.ExpectedSession != route.Session || immediate == nil && !fractional) {
		return blocked("fractional session or eligibility changed; review and retry")
	}
	var qty float64
	_, remoteShort := c.brokers[cm.Venue].(stockShortBroker)
	distance := stockRiskDistance(cm.Side, buyLimit, sellLimit)
	if immediate != nil {
		// The serialized immediate handler has validated this symbol's print.
		distance = riskPosition(cm.Side, c.lastEligible[cm.Symbol].Price-cm.SellStop)
	}
	if immediate != nil && cm.Side == SideShort && remoteShort {
		if !finitePositive(distance) {
			return blocked("invalid short risk distance")
		}
		qty = math.Min(math.Floor(cm.MaxQty), math.Floor(budget/distance+1e-9))
		if immediate.ready {
			if c.stockShortValuation(cm.Symbol, buyLimit, cm.BuyStop) > immediate.shortPricing {
				return blocked("short valuation changed; review a new entry")
			}
			qty = math.Min(qty, immediate.shortLimit)
		}
	} else {
		qty, reason = c.sizeStockRisk(ctx, cm.Venue, cm.Symbol, "", cm.Side, budget, distance, buyLimit, cm.BuyStop, funds, cm.MaxQty, fractional)
	}
	if reason != "" {
		return blocked(reason)
	}
	if !finitePositive(qty) {
		return blocked("risk or funding budget rounds to zero shares")
	}
	req := OrderRequest{Venue: cm.Venue, Symbol: cm.Symbol, Side: cm.Side, Type: TypeStopLimit, TIF: TIFDay, Session: orderSession, Qty: qty, LimitPrice: buyLimit, StopPrice: cm.BuyStop, ClientOrderID: c.idgen.Next()}
	if immediate != nil {
		req.Type, req.StopPrice = TypeLimit, 0
		if immediate.ready {
			if immediate.session != orderSession {
				return blocked("entry session changed; review a new entry")
			}
			req.ClientOrderID = immediate.entryID
		}
	}
	if good, why := Evaluate(c.state, c.gate, req, c.marks); !good {
		return blocked(why)
	}
	legs := 2
	if owner.ID != "" {
		legs = 1
	}
	if cap := c.gate.Venue[cm.Venue].MaxOpenOrders; cap > 0 && workingCount(vs, cm.Symbol)+legs > cap {
		return blocked("insufficient open-order capacity for pair")
	}
	if c.heldDemand == nil {
		return blocked("execution ticker demand unavailable")
	}
	entry := newOrderFromRequest(req, c.now())
	stopReq := req
	stopReq.Type = TypeStopLimit
	stopReq.Side = riskExitSide(cm.Side)
	stopReq.Qty = 0
	stopReq.LimitPrice = sellLimit
	stopReq.StopPrice = cm.SellStop
	stopReq.ClientOrderID = c.idgen.Next()
	if immediate != nil && immediate.ready && immediate.stopID != "" {
		stopReq.ClientOrderID = immediate.stopID
	}
	stop := newOrderFromRequest(stopReq, c.now())
	schedule := session.Schedule(c.clk.Now())
	deadline := schedule.DataClose.UnixMilli()
	if orderSession == SessionRTH {
		deadline = schedule.Close.UnixMilli()
	}
	entry.Held = &HeldOrder{Phase: HeldWaiting, DeadlineMs: deadline, BookPrice: cushionBookPrice(cm.BuyCushion)}
	stop.Held = &HeldOrder{Phase: HeldWaiting, DeadlineMs: deadline, PausedReason: "awaiting entry fills", BookPrice: cushionBookPrice(cm.SellCushion)}
	if cm.Protection != nil && owner.ID == "" {
		config := *cm.Protection
		if config.Pricing != "CUSHION" && config.Pricing != "" {
			return blocked("risk presets require stop-relative Limit Cushion execution")
		}
		config.Sessions = TrailSessions{Pre: orderSession != SessionRTH, RTH: true, Post: orderSession != SessionRTH}
		config.Pricing, config.Cushion = "CUSHION", cm.SellCushion
		if err := validateTrailConfig(&config); err != nil {
			return blocked(err.Error())
		}
		cm.Protection = &config
		stop.Held.Trail = &TrailState{Config: config, Stop: cm.SellStop, Limit: sellLimit, Floor: cm.SellStop}
	}
	entry.RiskEntry = &RiskEntry{MarketOnTriggerRTH: cm.MarketOnTriggerRTH, Fractional: fractional, StopID: stop.ID, Budget: budget, Mode: cm.Mode, BuyCushion: cm.BuyCushion, SellCushion: cm.SellCushion}
	entry.RiskEntry.EntryStopDistancePct = cm.EntryStopDistancePct
	entry.RiskEntry.ProtectionStopDistancePct = cm.ProtectionStopDistancePct
	entry.RiskEntry.Protection = cm.Protection
	stop.RiskEntryID = entry.ID
	acquire := []Order{entry, stop}
	if owner.ID != "" {
		stop = sharedStop
		entry.Held.DeadlineMs = stop.Held.DeadlineMs
		deadline = stop.Held.DeadlineMs
		entry.RiskEntry.StopID = stop.ID
		entry.RiskEntry.SharedEntryID = owner.ID
		entry.RiskEntry.AddStopPrice = cm.SellStop
		acquire = []Order{entry}
	}
	if immediate != nil {
		if !immediate.ready {
			c.preflightImmediateRisk(ctx, immediate, entry, acquire, cm.BuyStop)
			return CmdAck{}
		}
		if deadline <= c.now() {
			return blocked("risk entry session expired while acquiring ticker")
		}
		return c.dispatchImmediateRisk(ctx, immediate.cmd, entry, stop)
	}
	for _, o := range acquire {
		if err := c.acquireHeldDemand(ctx, o); err != nil {
			c.releaseHeld(entry.ID)
			if owner.ID == "" {
				c.releaseHeld(stop.ID)
			}
			return blocked("execution ticker unavailable: " + err.Error())
		}
	}
	if deadline <= c.now() {
		c.releaseHeld(entry.ID)
		if owner.ID == "" {
			c.releaseHeld(stop.ID)
		}
		return blocked("risk entry session expired while acquiring ticker")
	}
	if c.now()-account.TsMs > 30_000 {
		c.releaseHeld(entry.ID)
		if owner.ID == "" {
			c.releaseHeld(stop.ID)
		}
		return blocked("fresh account data required")
	}
	// Subscription acquisition can outlast a cached trade's freshness window.
	last, hasLast := c.lastEligible[cm.Symbol]
	fresh := c.printHealthy && hasLast && c.freshEligiblePrint(last)
	if !fresh {
		entry.Held.PausedReason = "Waiting for market data"
	}
	if err := c.appendAndFold(RiskEntryChanged{Entry: entry, Stop: stop}, SrcLocal); err != nil {
		c.releaseHeld(entry.ID)
		if owner.ID == "" {
			c.releaseHeld(stop.ID)
		}
		return blocked("event append failed: " + err.Error())
	}
	c.requestProtectionBook(entry)
	if fresh && c.freshEligiblePrint(last) && deadline > c.now() && StopLimitTriggered(entry.Side, last.Price, entry.StopPrice) {
		c.activateHeldAt(ctx, entry, last)
	}
	c.requestProtectionBook(stop)
	return CmdAck{Accepted: true, OrderID: entry.ID}
}

func finitePositive(v float64) bool { return v > 0 && !math.IsNaN(v) && !math.IsInf(v, 0) }

func (c *Core) riskOwner(o Order) Order {
	if o.RiskEntry != nil {
		if o.RiskEntry.SharedEntryID != "" {
			return c.order(o.RiskEntry.SharedEntryID)
		}
		return o
	}
	if o.RiskEntryID != "" {
		return c.order(o.RiskEntryID)
	}
	return Order{}
}

func (c *Core) syncRiskVenue(ctx context.Context, venue VenueID) {
	for _, vs := range c.state.Venues {
		for _, entry := range vs.Orders {
			if entry.RiskEntry != nil && entry.RiskEntry.SharedEntryID == "" && (venue == "" || entry.Venue == venue) {
				c.syncRiskProtection(ctx, entry, true)
			}
		}
	}
}

func (c *Core) persistRisk(entry Order, risk RiskEntry) error {
	entry.RiskEntry = &risk
	entry.UpdatedMs = c.now()
	return c.appendAndFold(RiskEntryChanged{Entry: entry, Stop: c.order(risk.StopID)}, SrcLocal)
}

func (c *Core) beginRiskExit(ctx context.Context, entry Order) bool {
	if entry.RiskEntry == nil || entry.RiskEntry.Closing {
		return true
	}
	risk := *entry.RiskEntry
	risk.Closing = true
	if err := c.persistRisk(entry, risk); err != nil {
		c.syslog("exec.risk", err.Error())
		return false
	}
	c.cancelRiskOpens(ctx, entry, "linked stop triggered; cancel remaining entry")
	return true
}

// Shared protection covers confirmed fills from the original entry and its adds.
func (c *Core) syncRiskProtection(ctx context.Context, entry Order, reconciling bool) {
	entry = c.riskOwner(entry)
	if c.trailPositionChecks[entry.Venue] != nil {
		return
	}
	if entry.RiskEntry == nil || entry.RiskEntry.CycleClose != nil {
		return
	}
	risk := *entry.RiskEntry
	stop := c.order(risk.StopID)
	if risk.ProtectionCanceled || stop.Held == nil || stop.Held.DeadlineMs <= c.now() || stop.Held.Trail != nil && stop.Held.Trail.Retired {
		return
	}
	if !risk.Closing {
		if stop.Held.ChildClientID != "" {
			return
		}
		stop.Qty = math.Max(0, normalizedStockQuantity(entry.Symbol, c.riskFilledQty(entry)-risk.RetiredQty))
		stop.LeavesQty = stop.Qty
		stop.UpdatedMs = c.now()
		if risk.Immediate != nil && stop.Status == StatusCanceled && stop.Qty > 0 {
			// A confirmed entry cancellation can precede its final fill report.
			// Recover the same priced stop and acquire custody again.
			h := *stop.Held
			h.Phase, h.PausedReason = HeldWaiting, ""
			if reconciling || !c.printHealthy || !c.state.PositionsReady(entry.Venue) {
				h.Phase, h.PausedReason = HeldPaused, "late entry fill; reconcile and resume protection"
			}
			stop.Held, stop.Status = &h, StatusSubmitted
			if err := c.acquireHeldDemand(ctx, stop); err != nil {
				c.failRisk(ctx, entry, "late fill protection unavailable: "+err.Error())
				return
			}
			if err := c.appendAndFold(RiskEntryChanged{Entry: entry, Stop: stop}, SrcLocal); err != nil {
				c.releaseHeld(stop.ID)
				c.failRisk(ctx, entry, "late fill protection persistence failed: "+err.Error())
				return
			}
			c.requestProtectionBook(stop)
		}
		var ok bool
		stop, ok = c.applyRiskAddStops(entry, stop)
		if !ok {
			return
		}
		if stop.Held.Phase != HeldPaused {
			if stop.Qty == 0 {
				h := *stop.Held
				h.PausedReason = "awaiting entry fills"
				stop.Held = &h
			} else if stop.Held.Trail != nil && stop.Held.PausedReason == "awaiting entry fills" {
				h := *stop.Held
				h.PausedReason = "fixed fallback; waiting for trailing data"
				stop.Held = &h
			}
		}
		if !entry.Working() && c.riskFilledQty(entry) == 0 {
			stop.Status = StatusCanceled
			c.releaseHeld(stop.ID)
		}
		if err := c.appendAndFold(RiskEntryChanged{Entry: entry, Stop: stop}, SrcLocal); err != nil {
			c.syslog("exec.risk", err.Error())
			return
		}
		if stop.Qty > 0 && (stop.Held.Phase == HeldWaiting || stop.Held.Phase == HeldArmed) {
			if last, ok := c.lastEligible[stop.Symbol]; ok && c.printHealthy && c.freshEligiblePrint(last) {
				if stop.Held.Trail != nil {
					c.advanceTrail(ctx, stop, last, false)
				} else if StopLimitTriggered(stop.Side, last.Price, stop.StopPrice) {
					c.activateProtectedStop(ctx, stop, last)
				}
			}
		}
		return
	}
	covered := 0.0
	for _, exit := range c.state.Venue(entry.Venue).Orders {
		if exit.RiskEntryID != entry.ID {
			continue
		}
		covered += exit.ExecutedQty
		if exit.Working() {
			covered += exit.LeavesQty
		}
	}
	qty := normalizedStockQuantity(entry.Symbol, c.riskFilledQty(entry)-risk.RetiredQty-covered)
	if qty <= 0 || risk.Failure != "" {
		return
	}
	c.submitRiskLateExit(ctx, entry, stop, qty, reconciling)
}

func (c *Core) submitRiskLateExit(ctx context.Context, entry, stop Order, qty float64, reconciling bool) {
	// Late fills get their own durable child; never resize an uncertain/working exit.
	late := newOrderFromRequest(OrderRequest{Venue: entry.Venue, Symbol: entry.Symbol, Side: stop.Side, Type: TypeStopLimit, TIF: TIFDay, Session: stop.Session,
		Qty: qty, LimitPrice: stop.LimitPrice, StopPrice: stop.StopPrice, ClientOrderID: c.idgen.Next()}, c.now())
	late.RiskEntryID = entry.ID
	late.Held = &HeldOrder{Phase: HeldWaiting, DeadlineMs: stop.Held.DeadlineMs, BookPrice: stop.Held.BookPrice}
	if stop.Held.Trail != nil {
		trail := *stop.Held.Trail
		if entry.RiskEntry.CycleClose != nil {
			trail.PositionCycle = c.trailPositionCycle(entry.Venue, entry.Symbol)
			trail.Triggered, trail.Retired = true, false
		}
		trail.ReservedQty = qty
		late.Held.Trail = &trail
		late.Held.ResolvedQty = qty
		if trail.Config.Pricing == "QUOTE" && trail.Config.BookLevel == 0 {
			late.Held.Phase = HeldWaitingQuote
			late.Held.PausedReason = "late entry fill; waiting for execution quote"
		}
	}
	if reconciling || stop.Held.Phase == HeldPaused || !c.printHealthy || !c.state.PositionsReady(entry.Venue) {
		late.Held.Phase = HeldPaused
		late.Held.PausedReason = "late entry fill; reconcile and resume protection"
	}
	if late.Held.Trail != nil && !late.Held.Trail.Config.Sessions.allows(c.clk.Now()) {
		late.Held.Phase = HeldPaused
		late.Held.PausedReason = "late entry fill outside permitted session; manual recovery required"
	}
	if c.heldDemand == nil {
		return
	}
	if err := c.acquireHeldDemand(ctx, late); err != nil {
		c.failRisk(ctx, entry, "late fill protection unavailable: "+err.Error())
		return
	}
	if err := c.appendAndFold(OrderSubmitted{Order: late}, SrcLocal); err != nil {
		c.releaseHeld(late.ID)
		c.failRisk(ctx, entry, "late fill protection persistence failed: "+err.Error())
		return
	}
	switch late.Held.Phase {
	case HeldWaiting:
		c.activateHeld(ctx, late)
	case HeldWaitingQuote:
		c.activateTrailQuote(ctx, late)
	}
}

func (c *Core) failRisk(ctx context.Context, entry Order, reason string) {
	entry = c.riskOwner(entry)
	if entry.RiskEntry == nil {
		return
	}
	risk := *entry.RiskEntry
	risk.Failure = reason
	if err := c.persistRisk(entry, risk); err != nil {
		c.syslog("exec.risk", err.Error())
		return
	}
	c.cancelRiskOpens(ctx, entry, "protection failed")
}

func (c *Core) riskBrokerEvent(ctx context.Context, id string) {
	o := c.order(id)
	entry := c.riskOwner(o)
	if entry.RiskEntry == nil {
		return
	}
	cycleCancel := entry.RiskEntry.CycleClose != nil && o.Held != nil && o.Held.CancelRequested
	if o.RiskEntryID != "" && !cycleCancel && (o.Status == StatusRejected || o.Status == StatusCanceled && !entry.RiskEntry.ProtectionCanceled || o.Held != nil && o.Held.Phase == HeldUnknown || o.Action != nil && (o.Action.Phase == ActionUnknown || o.Action.Phase == ActionFailed)) {
		c.failRisk(ctx, entry, "protection interrupted; verify "+o.ID)
	}
	c.syncRiskProtection(ctx, c.order(entry.ID), false)
}

func (c *Core) cancelRiskProtection(ctx context.Context, entry Order) error {
	entry = c.riskOwner(entry)
	if entry.RiskEntry == nil {
		return nil
	}
	risk := *entry.RiskEntry
	risk.ProtectionCanceled = true
	if err := c.persistRisk(entry, risk); err != nil {
		return err
	}
	c.cancelRiskOpens(ctx, entry, "protection canceled")
	for _, exit := range c.state.Venue(entry.Venue).Orders {
		if exit.RiskEntryID == entry.ID && exit.Working() {
			_ = c.handleCancel(ctx, CancelOrder{Venue: exit.Venue, OrderID: exit.ID})
		}
	}
	return nil
}

func (c *Core) replaceRisk(ctx context.Context, cm ReplaceOrder, o Order) CmdAck {
	if o.RiskEntry != nil && o.RiskEntry.Immediate != nil {
		return CmdAck{OrderID: o.ID, Reason: "immediate entry price and quantity are locked"}
	}
	blocked := func(reason string) CmdAck { return CmdAck{Reason: reason, OrderID: o.ID} }
	entry := c.riskOwner(o)
	if entry.RiskEntry != nil && entry.RiskEntry.Immediate != nil && o.RiskEntryID != "" && o.Qty == 0 {
		return CmdAck{OrderID: o.ID, Reason: "protection editing requires a confirmed fill"}
	}
	if o.RiskEntry != nil {
		entry = o
	}
	if entry.RiskEntry == nil || o.Held == nil || !o.Working() {
		return blocked("linked order unavailable")
	}
	entryPhase := "WAITING"
	if entry.Held.ChildClientID != "" {
		entryPhase = "ACTIVATED"
	}
	if cm.ExpectedRiskEntryPhase != entryPhase {
		return blocked("entry activated or changed during drag; review current risk sizing")
	}
	pretrigger := o.Held.Phase == HeldWaiting || o.Held.Phase == HeldArmed
	if pretrigger && o.Held.Trail != nil {
		return blocked("derived trailing prices cannot be dragged; edit trail parameters")
	}
	expectedPre := cm.ExpectedHeldPhase == HeldWaiting || cm.ExpectedHeldPhase == HeldArmed
	if cm.ExpectedHeldPhase == "" || pretrigger != expectedPre || !pretrigger && cm.ExpectedHeldPhase != o.Held.Phase {
		return blocked("order activated or changed during drag; review current order")
	}
	if o.Held.CancelRequested || o.Held.Phase == HeldPaused || o.Held.Phase == HeldUnknown || o.Action != nil && (o.Action.Phase == ActionRequested || o.Action.Phase == ActionUnknown) {
		return blocked("linked order action unresolved or paused")
	}
	if !pretrigger {
		if o.Held.MarketChild {
			return blocked("triggered market order has no editable price")
		}
		if o.Held.Phase != HeldWorking || !validLimitIfTouchedPrice(cm.LimitPrice) {
			return blocked("invalid working limit modification")
		}
		if cm.Qty != 0 && cm.Qty != o.Qty {
			return blocked("linked quantity locks at entry activation")
		}
		if o.RiskEntry != nil {
			req := OrderRequest{Venue: o.Venue, Symbol: o.Symbol, Side: o.Side, Type: TypeLimit, TIF: o.TIF, Session: o.Session, Qty: o.LeavesQty, LimitPrice: cm.LimitPrice, ClientOrderID: o.ID}
			if good, reason := c.heldGate(req, o.ID); !good {
				return blocked(reason)
			}
		}
		return c.handleReplaceSingle(ctx, cm)
	}
	stop := c.order(entry.RiskEntry.StopID)
	if entry.RiskEntry.SharedEntryID != "" {
		return c.replaceRiskAdd(ctx, cm, entry, stop)
	}
	if o.RiskEntryID != "" && o.ID != stop.ID {
		return blocked("late-fill protection trigger is locked; adjust its working limit")
	}
	if !validLimitIfTouchedPrice(cm.StopPrice) {
		return blocked("invalid trigger price")
	}
	risk := *entry.RiskEntry
	pendingDistance := entry.Held.ChildClientID == "" && risk.usesStopDistance()
	if o.ID == entry.ID {
		entry.StopPrice = cm.StopPrice
	} else {
		stop.StopPrice = cm.StopPrice
	}
	if pendingDistance {
		if err := repricePendingStockRisk(&entry, &stop, &risk); err != nil {
			return blocked(err.Error())
		}
	} else if o.ID == entry.ID {
		price, err := riskLimit(cm.StopPrice, risk.BuyCushion, entry.Side == SideBuy)
		if err != nil {
			return blocked(err.Error())
		}
		entry.LimitPrice = price
	} else {
		price, err := riskLimit(cm.StopPrice, risk.SellCushion, stop.Side == SideCover)
		if err != nil {
			return blocked(err.Error())
		}
		stop.LimitPrice = price
	}
	if entry.Held.ChildClientID == "" {
		if !finitePositive(cm.Qty) {
			return blocked("positive reviewed share quantity required before entry activation")
		}
		if riskPosition(entry.Side, entry.StopPrice-stop.StopPrice) <= 0 {
			return blocked("choose a protective stop on the loss side of the entry")
		}
		if reason := c.resizePendingStockRisk(ctx, &entry, stop, cm.Qty); reason != "" {
			return blocked(reason)
		}
	} else if o.ID != entry.ID && !c.state.PositionsReady(entry.Venue) {
		return blocked("position data unavailable")
	}
	current := entry
	if o.ID != entry.ID {
		current = stop
	}
	last, hasLast := c.lastEligible[o.Symbol]
	crossed := hasLast && StopLimitTriggered(current.Side, last.Price, current.StopPrice)
	// A crossing drag must not discard the original protection on a known share conflict.
	if o.RiskEntryID != "" && crossed && c.freshEligiblePrint(last) && c.protectionCanWait(stop) &&
		stop.Held.DeadlineMs > c.now() && c.protectionPriceAccepted(last) {
		req := OrderRequest{Venue: stop.Venue, Symbol: stop.Symbol, Side: stop.Side}
		if available, reason := c.sellLeavesCheck(req, stop.LeavesQty, stop.ID); reason != "" {
			if reason == sellLeavesShortfall {
				reason = fmt.Sprintf("%g shares needed, %g available", stop.LeavesQty, available)
			}
			return blocked(fmt.Sprintf("stop stays at $%g: %s", o.StopPrice, reason))
		}
	}
	entry.UpdatedMs = c.now()
	stop.UpdatedMs = c.now()
	if err := c.appendAndFold(RiskEntryChanged{Entry: entry, Stop: stop}, SrcLocal); err != nil {
		return blocked("event append failed: " + err.Error())
	}
	if crossed && c.freshEligiblePrint(last) {
		c.activateProtectedStop(ctx, current, last)
	}
	return CmdAck{Accepted: true, OrderID: o.ID}
}

func repricePendingStockRisk(entry, stop *Order, risk *RiskEntry) error {
	risk.BuyCushion = resolveStockCushion(risk.BuyCushion, risk.EntryStopDistancePct, entry.StopPrice, stop.StopPrice)
	risk.SellCushion = resolveStockCushion(risk.SellCushion, risk.ProtectionStopDistancePct, entry.StopPrice, stop.StopPrice)
	var err error
	entry.LimitPrice, err = riskLimit(entry.StopPrice, risk.BuyCushion, entry.Side == SideBuy)
	if err != nil {
		return err
	}
	stop.LimitPrice, err = riskLimit(stop.StopPrice, risk.SellCushion, stop.Side == SideCover)
	if err != nil {
		return err
	}
	if stop.Held.Trail != nil {
		held := *stop.Held
		trail := *held.Trail
		trail.Config.Cushion, trail.Limit = risk.SellCushion, stop.LimitPrice
		held.Trail, risk.Protection = &trail, &trail.Config
		stop.Held = &held
	}
	entry.RiskEntry = risk
	return nil
}

func (c *Core) resizePendingStockRisk(ctx context.Context, entry *Order, stop Order, cap float64) string {
	account := c.state.Venue(entry.Venue).Account
	if !riskAccountFresh(c.state, entry.Venue) || account.TsMs <= 0 || c.now()-account.TsMs > 30_000 {
		return "fresh account data required"
	}
	risk := entry.RiskEntry
	funds := account.BuyingPower
	if risk.Mode == "CashPct" {
		funds = account.AvailableCash
	}
	distance := stockRiskDistance(entry.Side, entry.LimitPrice, stop.LimitPrice)
	qty, reason := c.sizeStockRisk(ctx, entry.Venue, entry.Symbol, entry.ID, entry.Side, risk.Budget, distance, entry.LimitPrice, entry.StopPrice, funds, cap, risk.Fractional)
	if reason != "" {
		return reason
	}
	if !finitePositive(qty) {
		return "risk or funding budget rounds to zero shares"
	}
	req := OrderRequest{Venue: entry.Venue, Symbol: entry.Symbol, Side: entry.Side, Type: TypeStopLimit, TIF: TIFDay, Session: entry.Session, Qty: qty, LimitPrice: entry.LimitPrice, StopPrice: entry.StopPrice, ClientOrderID: entry.ID}
	if good, reason := c.heldGate(req, entry.ID); !good {
		return reason
	}
	entry.Qty, entry.LeavesQty = qty, qty
	return ""
}

func (c *Core) disarmRiskEntries(ctx context.Context, venue VenueID, protection bool) {
	for _, vs := range c.state.Venues {
		for _, entry := range vs.Orders {
			if entry.RiskEntry == nil || venue != "" && entry.Venue != venue {
				continue
			}
			if protection {
				if err := c.cancelRiskProtection(ctx, entry); err != nil {
					c.syslog("exec.risk", err.Error())
				}
			} else if entry.Working() {
				if entry.Held.ChildClientID == "" {
					_ = c.handleCancel(ctx, CancelOrder{Venue: entry.Venue, OrderID: entry.ID})
				} else {
					c.requestHeldVenueCancel(ctx, entry, "master disarmed; cancel remaining entry")
				}
			}
		}
	}
}

func riskAccountFresh(s *State, v VenueID) bool { fresh, ok := s.AccountFresh[v]; return !ok || fresh }
