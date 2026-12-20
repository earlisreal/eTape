package exec

import (
	"context"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/earlisreal/eTape/engine/internal/session"
)

// ImmediateRiskEntry retains the opening's cancellation deadline and stop
// breach independently of the linked protective order.
type ImmediateRiskEntry struct {
	CancelAtMs   int64   `json:"cancelAtMs,omitempty"`
	StopPrice    float64 `json:"stopPrice"`
	Breached     bool    `json:"breached,omitempty"`
	DetachedFrom string  `json:"detachedFrom,omitempty"`
}

type SubmitImmediateRiskEntry struct {
	SubmitRiskEntry
	EntryLimit    float64
	ReviewedDepth float64
	CancelAfterMs int64
}

func (SubmitImmediateRiskEntry) isCommand() {}

type immediateRiskAdmission struct {
	cmd          SubmitImmediateRiskEntry
	acquired     []Order
	paperPeriod  string
	entryID      string
	stopID       string
	session      OrderSession
	shortLimit   float64
	shortPricing float64
	reason       string
	ready        bool
	reply        chan CmdAck
}

func (*immediateRiskAdmission) isCommand() {}

type ImmediateRiskMarket struct {
	Bid, Ask          float64
	Bids, Asks        []float64
	BookValidForMs    int64
	LastEligiblePrice float64
	TradeValidForMs   int64
	Reason            string
}

func (c *Core) PreviewImmediateRiskMarket(ctx context.Context, symbol string) ImmediateRiskMarket {
	reply := make(chan ImmediateRiskMarket, 1)
	select {
	case c.preview <- eligiblePreviewReq{symbol: symbol, market: reply}:
	case <-ctx.Done():
		return ImmediateRiskMarket{Reason: "market preview unavailable"}
	}
	select {
	case market := <-reply:
		return market
	case <-ctx.Done():
		return ImmediateRiskMarket{Reason: "market preview unavailable"}
	}
}

func (c *Core) immediateRiskMarket(symbol string) ImmediateRiskMarket {
	b := c.trailBooks[symbol]
	now := c.now()
	bidAge, askAge := now-b.bidReceiptMs, now-b.askReceiptMs
	if b.Generation == 0 || b.depthClockInvalid || !finitePositive(b.Bid) || !finitePositive(b.Ask) ||
		b.BidTsMs == nil || b.AskTsMs == nil || *b.BidTsMs <= 0 || *b.AskTsMs <= 0 ||
		b.bidReceiptMs <= 0 || b.askReceiptMs <= 0 || bidAge < 0 || askAge < 0 || max(bidAge, askAge) > 1000 {
		return ImmediateRiskMarket{Reason: "fresh bid and ask required"}
	}
	if d, ok := c.heldDemand.(interface{ BookLoss() uint64 }); ok && d.BookLoss() != b.Loss {
		return ImmediateRiskMarket{Reason: "order book feed gap"}
	}
	if d, ok := c.heldDemand.(BookCoverageController); ok {
		if coverage := d.TrailBookCoverage(symbol); coverage == 0 || coverage != b.Coverage {
			return ImmediateRiskMarket{Reason: "order book coverage unavailable"}
		}
	}
	if b.Bid > b.Ask {
		return ImmediateRiskMarket{Reason: "order book crossed"}
	}
	p := c.lastEligible[symbol]
	if !c.printHealthy || !c.freshEligiblePrint(p) {
		return ImmediateRiskMarket{Reason: "fresh eligible trade required"}
	}
	return ImmediateRiskMarket{
		Bid: b.Bid, Ask: b.Ask, Bids: b.Bids, Asks: b.Asks,
		BookValidForMs: 1000 - max(bidAge, askAge), LastEligiblePrice: p.Price,
		TradeValidForMs: eligiblePrintMaxAge.Milliseconds() - (now - p.RecvTsMs),
	}
}

func (s SubmitImmediateRiskEntry) reviewedLimit(cushion LimitCushion) (float64, error) {
	if !finitePositive(s.BuyStop) || !validLimitIfTouchedPrice(s.EntryLimit) || !finitePositive(s.EntryLimit) {
		return 0, fmt.Errorf("invalid reviewed entry price")
	}
	var limit float64
	if cushion.BookLevel != 0 {
		if !cushionBookPrice(cushion).valid() || !finitePositive(s.ReviewedDepth) {
			return 0, fmt.Errorf("invalid reviewed book level")
		}
		limit = roundTrailPrice(s.ReviewedDepth, s.Side)
	} else {
		distance := cushion.Value
		if cushion.Unit == "%" {
			distance *= s.BuyStop / 100
		}
		if !validImmediateCushion(cushion) {
			return 0, fmt.Errorf("invalid entry Limit Cushion")
		}
		limit = roundTrailPrice(s.BuyStop+riskPosition(s.Side, distance), s.Side)
	}
	if math.Abs(limit-s.EntryLimit) > 1e-9 {
		return 0, fmt.Errorf("entry limit does not match the reviewed pricing")
	}
	return s.EntryLimit, nil
}

func validImmediateCushion(c LimitCushion) bool {
	return !math.IsNaN(c.Value) && !math.IsInf(c.Value, 0) && c.Value >= 0 &&
		(c.Unit == "" || c.Unit == "$" || c.Unit == "%") && c.BookLevel >= 0 && c.BookLevel <= 60
}

func (c *Core) handleImmediateRiskEntry(ctx context.Context, admission *immediateRiskAdmission) CmdAck {
	cmd := admission.cmd
	if !strings.HasPrefix(cmd.Symbol, "US.") || cmd.CancelAfterMs < 0 || cmd.CancelAfterMs > int64(math.MaxInt64)/1_000_000 ||
		!validImmediateCushion(cmd.BuyCushion) || !validImmediateCushion(cmd.SellCushion) {
		return CmdAck{Reason: "invalid U.S. stock immediate entry"}
	}
	for _, pct := range []*float64{cmd.EntryStopDistancePct, cmd.ProtectionStopDistancePct} {
		if pct != nil && (math.IsNaN(*pct) || math.IsInf(*pct, 0) || *pct < 0) {
			return CmdAck{Reason: "invalid percentage of stop distance"}
		}
	}
	if reason := c.checkImmediateMarket(cmd); reason != "" {
		return CmdAck{Reason: reason}
	}
	return c.handleRiskEntry(ctx, cmd.SubmitRiskEntry, admission)
}

func (c *Core) preflightImmediateRisk(ctx context.Context, a *immediateRiskAdmission, entry Order, acquire []Order, reference float64) {
	a.entryID, a.session = entry.ID, entry.Session
	if paper, ok := c.brokers[entry.Venue].(stockPaperBroker); ok {
		a.paperPeriod = paper.PaperPeriodID()
	}
	if len(acquire) == 2 {
		a.stopID = acquire[1].ID
	}
	broker, remote := c.brokers[entry.Venue].(stockShortBroker)
	if entry.Side == SideShort && remote {
		a.shortPricing = c.stockShortValuation(entry.Symbol, entry.LimitPrice, reference)
	}
	go func() {
		for _, o := range acquire {
			if err := c.acquireHeldDemand(ctx, o); err != nil {
				a.reason = "execution ticker unavailable: " + err.Error()
				break
			}
			a.acquired = append(a.acquired, o)
		}
		if a.reason == "" && a.shortPricing > 0 {
			request, cancel := context.WithTimeout(ctx, 3*time.Second)
			capacity, err := broker.StockShortCapacity(request, entry.Symbol, a.shortPricing)
			cancel()
			if err != nil {
				a.reason = err.Error()
			} else if !finitePositive(capacity) {
				a.reason = "no stock short capacity"
			} else {
				a.shortLimit = math.Floor(capacity)
			}
		}
		a.ready = true
		select {
		case c.cmds <- cmdReq{cmd: a, reply: a.reply}:
		case <-ctx.Done():
			for _, o := range a.acquired {
				c.heldDemand.Release(o.ID)
			}
			a.reply <- CmdAck{Reason: "execution stopped before dispatch"}
		}
	}()
}

func (c *Core) finishImmediateRisk(ctx context.Context, a *immediateRiskAdmission) CmdAck {
	result := CmdAck{Reason: a.reason}
	if paper, ok := c.brokers[a.cmd.Venue].(stockPaperBroker); ok && paper.PaperPeriodID() != a.paperPeriod {
		result.Reason = "simulator account was reset; review a new entry"
	}
	if result.Reason == "" {
		result = c.handleImmediateRiskEntry(ctx, a)
	}
	if !result.Accepted {
		for _, o := range a.acquired {
			c.releaseHeld(o.ID)
		}
	}
	return result
}

func (c *Core) checkImmediateMarket(cmd SubmitImmediateRiskEntry) string {
	m := c.immediateRiskMarket(cmd.Symbol)
	if m.Reason != "" {
		return m.Reason
	}
	if cmd.Side == SideBuy && m.Ask > cmd.EntryLimit || cmd.Side == SideShort && m.Bid < cmd.EntryLimit {
		return "reviewed entry limit is no longer marketable"
	}
	if cmd.Side == SideBuy && cmd.SellStop >= min(m.Bid, m.LastEligiblePrice) ||
		cmd.Side == SideShort && cmd.SellStop <= max(m.Ask, m.LastEligiblePrice) {
		return "selected stop is already touched"
	}
	return ""
}

func (c *Core) dispatchImmediateRisk(ctx context.Context, cmd SubmitImmediateRiskEntry, entry, stop Order) CmdAck {
	if reason := c.checkImmediateMarket(cmd); reason != "" {
		return CmdAck{Reason: reason}
	}
	phase := session.PhaseAt(c.clk.Now())
	if phase != session.PreMarket && phase != session.RTH && phase != session.PostMarket ||
		entry.Session == SessionRTH && phase != session.RTH {
		return CmdAck{Reason: "reviewed entry session is no longer available"}
	}
	now := c.now()
	entry.RiskEntry.Immediate = &ImmediateRiskEntry{StopPrice: cmd.SellStop}
	// The resolved entry price is final, including when the preview used depth.
	entry.Held.BookPrice = nil
	if cmd.CancelAfterMs > 0 {
		entry.RiskEntry.Immediate.CancelAtMs = min(now+cmd.CancelAfterMs, entry.Held.DeadlineMs)
	}
	entry.Held.Phase, entry.Held.ChildClientID = HeldActivating, entry.ID
	entry.CreatedMs, entry.UpdatedMs = now, now
	req := OrderRequest{Venue: entry.Venue, Symbol: entry.Symbol, Side: entry.Side, Type: TypeLimit,
		TIF: entry.TIF, Session: entry.Session, Qty: entry.Qty, LimitPrice: entry.LimitPrice, ClientOrderID: entry.ID}
	if !c.stampPaperRequest(&req, entry, c.lastEligible[entry.Symbol].Price) {
		return CmdAck{Reason: "simulator account is still reconciling"}
	}
	if req.PaperRisk != nil {
		req.PaperRisk.ExitLimit = stop.LimitPrice
	}
	if err := c.appendAndFold(RiskEntryChanged{Entry: entry, Stop: stop}, SrcLocal); err != nil {
		return CmdAck{Reason: "event append failed: " + err.Error()}
	}
	c.requestProtectionBook(stop)
	c.observeProtectionPrice(c.lastEligible[entry.Symbol])
	b := c.brokers[entry.Venue]
	c.startBrokerCall(b, func() { c.postHeldChild(ctx, b, req) })
	return CmdAck{Accepted: true, OrderID: entry.ID}
}

func (c *Core) immediateCancelDeadline(ctx context.Context) int64 {
	var next int64
	for _, id := range c.heldOrderIDs() {
		o := c.order(id)
		if o.RiskEntry == nil || o.RiskEntry.Immediate == nil || o.Held.CancelRequested || o.Held.Phase == HeldUnknown {
			continue
		}
		stop := c.order(o.RiskEntry.StopID)
		due := o.RiskEntry.Immediate.CancelAtMs
		switch {
		case !c.printHealthy || !c.state.PositionsReady(o.Venue) || !stop.Working() || stop.Held == nil || stop.Held.Phase == HeldPaused:
			c.requestHeldVenueCancel(ctx, o, "protection unavailable; cancel remaining entry")
		case due != 0 && due <= c.now():
			c.requestHeldVenueCancel(ctx, o, "entry timeout; cancel remaining entry")
		case due != 0 && (next == 0 || due < next):
			next = due
		}
	}
	return next
}

func (c *Core) confirmImmediateWorking(ctx context.Context, id string) {
	o := c.order(id)
	if !o.Working() || o.RiskEntry == nil || o.RiskEntry.Immediate == nil || o.Held == nil ||
		o.Held.Phase != HeldUnknown && o.Held.Phase != HeldActivating && (o.Held.Phase != HeldCancelRequested || o.Held.CancelSent) {
		return
	}
	if err := c.recordHeldAcceptance(ctx, o, o.Held.ChildBrokerID); err != nil {
		c.syslog("exec.held", "persist reconciled immediate acceptance "+id+": "+err.Error())
	}
}

func (c *Core) watchesImmediateStop(o Order) bool {
	return o.RiskEntry != nil && o.RiskEntry.Immediate != nil && !o.RiskEntry.Immediate.Breached &&
		!c.isRetiredRiskOrder(o) &&
		o.Held != nil && o.Held.ChildClientID != "" && !o.RiskEntry.StopApplied &&
		(o.Working() && o.ExecutedQty == 0 || c.protectionPending[o.ID].print.Seq != 0)
}

func immediateProtectionGroup(o Order) string {
	if o.RiskEntry != nil && o.RiskEntry.Immediate != nil && o.RiskEntry.Immediate.DetachedFrom != "" {
		return o.RiskEntry.Immediate.DetachedFrom
	}
	return o.ID
}

func (c *Core) breachImmediateStop(ctx context.Context, entry Order, trigger EligiblePrint) {
	risk := *entry.RiskEntry
	immediate := *risk.Immediate
	immediate.Breached = true
	risk.Immediate = &immediate
	owner, stop := c.riskOwner(entry), c.order(risk.StopID)
	if stop.Held == nil || owner.RiskEntry == nil {
		return
	}
	if risk.SharedEntryID != "" && !owner.RiskEntry.Closing && !risk.StopApplied {
		// This add never took ownership of the shared stop. Retain its stop
		// terms in a separate, terminal order for late-fill exit pricing.
		limit, err := riskLimit(immediate.StopPrice, risk.SellCushion, stop.Side == SideCover)
		if err != nil {
			return
		}
		stop = newOrderFromRequest(OrderRequest{Venue: entry.Venue, Symbol: entry.Symbol, Side: stop.Side,
			Type: TypeStopLimit, TIF: entry.TIF, Session: stop.Session, StopPrice: immediate.StopPrice,
			LimitPrice: limit, ClientOrderID: c.idgen.Next()}, c.now())
		stop.Status, stop.RiskEntryID = StatusCanceled, entry.ID
		stop.Held = &HeldOrder{Phase: HeldWaiting, DeadlineMs: entry.Held.DeadlineMs, BookPrice: cushionBookPrice(risk.SellCushion)}
		risk.SharedEntryID, risk.StopID, risk.Closing = "", stop.ID, true
		risk.MarketOnTriggerRTH = owner.RiskEntry.MarketOnTriggerRTH
		immediate.DetachedFrom = owner.ID
	} else if risk.SharedEntryID == "" {
		risk.Closing = true
		if stop.Qty == 0 {
			stop.Status, stop.UpdatedMs = StatusCanceled, c.now()
		}
	}
	entry.RiskEntry, entry.UpdatedMs = &risk, c.now()
	if err := c.appendAndFold(RiskEntryChanged{Entry: entry, Stop: stop}, SrcLocal); err != nil {
		c.syslog("exec.risk", "persist stop breach: "+err.Error())
		return
	}
	if entry.Working() {
		c.requestHeldVenueCancel(ctx, entry, "selected stop breached; cancel remaining entry")
	}
	if !stop.Working() {
		c.releaseHeld(stop.ID)
	}
	if immediate.DetachedFrom != "" {
		c.syncRiskProtection(ctx, owner, false)
	} else if stop.Qty > 0 && stop.Working() && risk.SharedEntryID == "" {
		// A partial fill raced validation of the pre-fill crossing.
		c.activateHeldAt(ctx, stop, trigger)
	}
	c.syncRiskProtection(ctx, entry, false)
}
