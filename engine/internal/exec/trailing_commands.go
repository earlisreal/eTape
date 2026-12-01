package exec

import (
	"context"
	"strings"
	"time"
)

type EditTrail struct {
	Venue             VenueID
	OrderID           string
	ExpectedHeldPhase HeldPhase
	ExpectedStop      float64
	Config            TrailConfig
}

func (EditTrail) isCommand() {}

func (c *Core) configureTrail(ctx context.Context, venue VenueID, id string, observed HeldPhase, observedStop float64, config TrailConfig) CmdAck {
	o := c.order(id)
	previous := o
	blocked := func(reason string) CmdAck { return CmdAck{OrderID: id, Reason: reason} }
	if o.ID == "" || o.Venue != venue || !o.Working() || o.Held == nil {
		return blocked("held protection unavailable")
	}
	pre := func(p HeldPhase) bool { return p == HeldWaiting || p == HeldArmed }
	if !pre(o.Held.Phase) || !pre(observed) || observedStop != o.StopPrice || o.Held.CancelRequested || o.Held.ChildClientID != "" || o.Action != nil && (o.Action.Phase == ActionUnknown || o.Action.Phase == ActionRequested) {
		return blocked("protection changed or is no longer pretrigger; review current state")
	}
	if !c.state.PositionsReady(venue) || c.state.Venue(venue).FlattenPending || !c.printHealthy {
		return blocked("reliable position and market data required")
	}
	if o.Held.Trail == nil || o.Held.Trail.Triggered || o.Held.Trail.Retired || config.Mode != o.Held.Trail.Config.Mode {
		return blocked("only pretrigger edits within the current trail mode are supported")
	}
	if owner := c.riskOwner(o); owner.RiskEntry != nil {
		for _, entry := range c.riskMembers(owner) {
			if entry.RiskEntry.SharedEntryID != "" && entry.Working() &&
				(config.Pricing != o.Held.Trail.Config.Pricing || config.Cushion != o.Held.Trail.Config.Cushion) {
				return blocked("cancel pending add before changing protection execution pricing")
			}
		}
	}
	if o.RiskEntryID != "" && config.Cushion.BookLevel != o.Held.Trail.Config.Cushion.BookLevel {
		return blocked("Chart Risk Entry book level is set by the protection preset")
	}
	if config.BookLevel != 0 && !strings.HasPrefix(o.Symbol, "US.") {
		return blocked("book levels require a U.S. stock")
	}
	config.Sessions = o.Held.Trail.Config.Sessions
	if err := validateTrailConfig(&config); err != nil {
		return blocked(err.Error())
	}
	p, ok := c.lastEligible[o.Symbol]
	if !ok || !c.freshEligiblePrint(p) || !config.Sessions.allows(c.clk.Now()) || !config.Sessions.allows(time.UnixMilli(p.TsMs)) || o.Held.DeadlineMs <= c.now() {
		return blocked("fresh permitted-session execution data required")
	}
	t := *o.Held.Trail
	t.Config = config
	h := *o.Held
	h.Trail = &t
	o.Held = &h
	if c.heldDemand == nil {
		return blocked("execution demand unavailable")
	}
	if err := c.acquireHeldDemand(ctx, o); err != nil {
		_ = c.acquireHeldDemand(ctx, previous)
		return blocked(err.Error())
	}
	if !c.freshEligiblePrint(p) || o.Held.DeadlineMs <= c.now() || !config.Sessions.allows(c.clk.Now()) {
		_ = c.acquireHeldDemand(ctx, previous)
		return blocked("execution evidence expired while acquiring subscriptions")
	}
	owner := c.riskOwner(o)
	if owner.RiskEntry != nil && owner.RiskEntry.usesStopDistance() && owner.Held != nil && owner.Held.ChildClientID == "" {
		if config.Pricing != "CUSHION" {
			_ = c.acquireHeldDemand(ctx, previous)
			return blocked("pending Chart Risk Entry requires stop-relative Limit Cushion protection")
		}
		risk := *owner.RiskEntry
		if config.Cushion != previous.Held.Trail.Config.Cushion {
			risk.ProtectionStopDistancePct = nil
			risk.SellCushion = config.Cushion
		}
		if err := repricePendingStockRisk(&owner, &o, &risk); err != nil {
			_ = c.acquireHeldDemand(ctx, previous)
			return blocked(err.Error())
		}
		if reason := c.resizePendingStockRisk(ctx, &owner, o, owner.Qty); reason != "" {
			_ = c.acquireHeldDemand(ctx, previous)
			return blocked(reason)
		}
		owner.UpdatedMs, o.UpdatedMs = c.now(), c.now()
		if err := c.appendAndFold(RiskEntryChanged{Entry: owner, Stop: o}, SrcLocal); err != nil {
			_ = c.acquireHeldDemand(ctx, previous)
			return blocked(err.Error())
		}
		return CmdAck{Accepted: true, OrderID: id}
	}
	if err := c.saveTrail(o, t, o.Held.Phase, ""); err != nil {
		return blocked(err.Error())
	}
	c.advanceTrail(ctx, c.order(id), p, true)
	return CmdAck{Accepted: true, OrderID: id}
}
