package exec

import (
	"context"
	"maps"
)

const riskCycleClosed = "position closed or reversed"
const riskCycleUnverified = "original Position Cycle unverified; review Orders and Positions"

type riskCycleClose struct {
	Fills     map[string]float64 `json:"fills"`
	ExitedQty float64            `json:"exitedQty"`
}

// Use only position events backed by the broker or a confirmed fill delta.
// Persist the fill boundary before touching either leg.
func (c *Core) retireFlatRiskProtection(ctx context.Context, venue VenueID, symbol string) error {
	vs := c.state.Venue(venue)
	for _, entry := range vs.Orders {
		if entry.RiskEntry == nil || entry.RiskEntry.SharedEntryID != "" ||
			(symbol != "" && entry.Symbol != symbol) || riskPosition(entry.Side, vs.Positions[entry.Symbol].Qty) > 0 {
			continue
		}
		filled := c.riskFilledQty(entry)
		if filled <= 0 {
			continue
		}
		risk := *entry.RiskEntry
		fills := make(map[string]float64)
		for _, member := range c.riskMembers(entry) {
			fills[member.ID] = member.ExecutedQty
		}
		if risk.CycleClose == nil || !maps.Equal(fills, risk.CycleClose.Fills) {
			boundary := &riskCycleClose{Fills: fills}
			for _, exit := range vs.Orders {
				if exit.RiskEntryID == entry.ID {
					boundary.ExitedQty += exit.ExecutedQty
				}
			}
			risk.CycleClose, risk.Closing, risk.FlatConfirmedQty = boundary, true, filled
			if err := c.persistRisk(entry, risk); err != nil {
				return err
			}
		}
		c.cancelRiskOpens(ctx, c.order(entry.ID), riskCycleClosed)
		for _, exit := range vs.Orders {
			if exit.RiskEntryID != entry.ID || !exit.Working() || exit.Held == nil {
				continue
			}
			if exit.Held.ChildClientID != "" {
				c.requestHeldVenueCancel(ctx, exit, riskCycleClosed)
				continue
			}
			if err := c.appendAndFold(OrderCanceled{V: venue, OID: exit.ID, Ts: c.now()}, SrcLocal); err != nil {
				return err
			}
			c.releaseHeld(exit.ID)
		}
	}
	return nil
}

func (c *Core) checkFlatRiskProtection(ctx context.Context, venue VenueID, symbol string) {
	if err := c.retireFlatRiskProtection(ctx, venue, symbol); err != nil {
		c.syslog("exec.risk", err.Error())
	}
}

func (c *Core) isFilledFixedRiskStop(o Order) bool {
	if o.RiskEntryID == "" || o.Held == nil || o.Held.Trail != nil || o.Held.ChildClientID != "" {
		return false
	}
	entry := c.riskOwner(o)
	return entry.RiskEntry != nil && entry.RiskEntry.StopID == o.ID && c.riskFilledQty(entry) > 0
}

// A ready flat baseline or existing late-fill coverage establishes which
// exposure belongs to the closed entry. Unattributed exposure needs review.
func (c *Core) handleClosedCycleFill(ctx context.Context, fill OrderFilled, prior Order, beforeQty float64) {
	entry := c.riskOwner(prior)
	if prior.RiskEntry == nil || entry.RiskEntry == nil || entry.RiskEntry.CycleClose == nil ||
		entry.RiskEntry.ProtectionCanceled || !c.state.PositionsReady(entry.Venue) || fill.PositionFromSnapshot ||
		c.trailPositionChecks[entry.Venue] != nil || fill.CumQty <= prior.ExecutedQty {
		return
	}
	risk := entry.RiskEntry
	delta := normalizedStockQuantity(entry.Symbol, fill.CumQty-prior.ExecutedQty)
	position := riskPosition(entry.Side, c.state.VenuePositionShares(entry.Venue, entry.Symbol))
	covered := 0.0
	for _, exit := range c.state.Venue(entry.Venue).Orders {
		if exit.RiskEntryID != entry.ID || !exit.Working() {
			continue
		}
		if exit.Held == nil || exit.Held.CancelRequested || exit.Held.ChildClientID == "" || exit.ID == risk.StopID {
			return // Resolve the earlier exit before dispatching another.
		}
		covered += exit.LeavesQty
	}
	if delta <= 0 || normalizedStockQuantity(entry.Symbol, riskPosition(entry.Side, beforeQty)-covered) != 0 ||
		normalizedStockQuantity(entry.Symbol, position-covered-delta) != 0 ||
		prior.ExecutedQty < risk.CycleClose.Fills[prior.ID] {
		return
	}
	stop := c.order(risk.StopID)
	if stop.Held == nil || stop.Held.DeadlineMs <= c.now() || risk.Failure != "" {
		return
	}
	c.submitRiskLateExit(ctx, entry, stop, delta, false)
}
