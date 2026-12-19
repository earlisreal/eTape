package exec

import (
	"context"
	"maps"
	"slices"
)

const riskCycleClosed = "position closed or reversed"
const riskCycleUnverified = "original Position Cycle unverified; review Orders and Positions"
const riskPositionUnverified = "position awaiting broker reconciliation after protective exit"

type riskCycleClose struct {
	Fills     map[string]float64 `json:"fills"`
	CancelIDs []string           `json:"cancelIds"`
}

type riskLateExit struct {
	qty      float64
	position float64
}

// Use only position events backed by the broker or a confirmed fill delta.
// Persist the fill boundary before touching either leg.
func (c *Core) retireFlatRiskProtection(ctx context.Context, venue VenueID, symbol string) error {
	vs := c.state.Venue(venue)
	for _, entry := range vs.Orders {
		if entry.RiskEntry == nil || entry.RiskEntry.SharedEntryID != "" ||
			(symbol != "" && entry.Symbol != symbol) {
			continue
		}
		filled := c.riskFilledQty(entry)
		if filled <= 0 {
			continue
		}
		risk := *entry.RiskEntry
		closedNow := riskPosition(entry.Side, vs.Positions[entry.Symbol].Qty) <= 0
		legacyClosure := risk.CycleClose == nil && risk.FlatConfirmedQty >= filled
		if closedNow || legacyClosure {
			boundary := &riskCycleClose{Fills: make(map[string]float64)}
			for _, member := range c.riskMembers(entry) {
				boundary.Fills[member.ID] = member.ExecutedQty
				boundary.CancelIDs = append(boundary.CancelIDs, member.ID)
			}
			for _, order := range vs.Orders {
				if order.RiskEntryID == entry.ID {
					boundary.CancelIDs = append(boundary.CancelIDs, order.ID)
				}
			}
			if risk.CycleClose == nil || !maps.Equal(boundary.Fills, risk.CycleClose.Fills) {
				risk.CycleClose, risk.Closing, risk.FlatConfirmedQty = boundary, true, filled
				if err := c.persistRisk(entry, risk); err != nil {
					return err
				}
			}
		}
		if risk.CycleClose == nil {
			continue
		}
		for _, id := range risk.CycleClose.CancelIDs {
			order := vs.Orders[id]
			if !order.Working() || order.Held == nil {
				continue
			}
			if order.Held.ChildClientID != "" {
				c.requestHeldVenueCancel(ctx, order, riskCycleClosed)
				continue
			}
			if err := c.appendAndFold(OrderCanceled{V: venue, OID: order.ID, Ts: c.now()}, SrcLocal); err != nil {
				return err
			}
			c.releaseHeld(order.ID)
		}
	}
	return nil
}

func (c *Core) isRetiredRiskOrder(order Order) bool {
	owner := c.riskOwner(order)
	return owner.RiskEntry != nil && owner.RiskEntry.CycleClose != nil &&
		slices.Contains(owner.RiskEntry.CycleClose.CancelIDs, order.ID)
}

func (c *Core) markRiskPositionUncertain(venue VenueID, symbol string) {
	check := c.protectionChecks[venue]
	if check == nil {
		check = &protectionCheck{}
		c.protectionChecks[venue] = check
	}
	if check.uncertainPositions == nil {
		check.uncertainPositions = make(map[string]bool)
	}
	check.uncertainPositions[symbol] = true
	check.nextMs = 0
}

func (c *Core) riskPositionUncertain(venue VenueID, symbol string) bool {
	check := c.protectionChecks[venue]
	return check != nil && check.uncertainPositions[symbol]
}

func (c *Core) clearUncertainRiskPositions(venue VenueID, symbol string) {
	if check := c.protectionChecks[venue]; check != nil {
		if symbol == "" {
			clear(check.uncertainPositions)
		} else {
			delete(check.uncertainPositions, symbol)
		}
	}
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
	verifiedQty := c.pendingRiskLateExits[entry.ID].qty
	for _, exit := range c.state.Venue(entry.Venue).Orders {
		if exit.RiskEntryID != entry.ID || !exit.Working() || c.isRetiredRiskOrder(exit) {
			continue
		}
		if exit.Held == nil || exit.Held.CancelRequested || exit.Held.Phase == HeldUnknown || exit.Held.ChildClientID == "" {
			return // Resolve the earlier exit before dispatching another.
		}
		verifiedQty += exit.LeavesQty
	}
	if delta <= 0 || normalizedStockQuantity(entry.Symbol, riskPosition(entry.Side, beforeQty)-verifiedQty) != 0 ||
		normalizedStockQuantity(entry.Symbol, position-verifiedQty-delta) != 0 ||
		prior.ExecutedQty < risk.CycleClose.Fills[prior.ID] {
		return
	}
	if c.pendingRiskLateExits == nil {
		c.pendingRiskLateExits = make(map[string]riskLateExit)
	}
	c.pendingRiskLateExits[entry.ID] = riskLateExit{qty: c.pendingRiskLateExits[entry.ID].qty + delta, position: position}
}

func (c *Core) checkPendingRiskLateExits(ctx context.Context) {
	for id, pending := range c.pendingRiskLateExits {
		entry := c.order(id)
		risk := entry.RiskEntry
		position := riskPosition(entry.Side, c.state.VenuePositionShares(entry.Venue, entry.Symbol))
		if risk == nil || risk.CycleClose == nil || risk.ProtectionCanceled || risk.Failure != "" ||
			!c.state.PositionsReady(entry.Venue) || position != pending.position || c.trailPositionChecks[entry.Venue] != nil {
			delete(c.pendingRiskLateExits, id)
			continue
		}
		vs := c.state.Venue(entry.Venue)
		qty := normalizedStockQuantity(entry.Symbol, pending.qty)
		protection := OrderRequest{Venue: entry.Venue, Symbol: entry.Symbol, Side: riskExitSide(entry.Side)}
		if ok, _ := c.checkSellLeaves(protection, qty, ""); !ok {
			continue
		}
		if slices.ContainsFunc(risk.CycleClose.CancelIDs, func(orderID string) bool {
			o := vs.Orders[orderID]
			return o.RiskEntryID == id && o.Working()
		}) {
			continue
		}
		stop := vs.Orders[risk.StopID]
		delete(c.pendingRiskLateExits, id)
		if stop.Held != nil && stop.Held.DeadlineMs > c.now() {
			c.submitRiskLateExit(ctx, entry, stop, qty, false)
		}
	}
}
