package exec

import (
	"context"
	"math"
	"slices"
)

type ownedExposure struct {
	position, entries, exits float64
	otherEntries, otherExits float64
	reserved                 float64
	group                    string
	entryFills               map[string]float64
}

func (c *Core) trailExposure() map[string]ownedExposure {
	result := make(map[string]ownedExposure)
	groups := make(map[string]ownedExposure)
	for _, vs := range c.state.Venues {
		for _, entry := range vs.Orders {
			if entry.RiskEntry == nil || entry.RiskEntry.SharedEntryID != "" {
				continue
			}
			// Fixed and trailing protection both retain confirmed entry ownership.
			e := ownedExposure{position: riskPosition(entry.Side, vs.Positions[entry.Symbol].Qty), entries: c.riskFilledQty(entry)}
			e.entryFills = make(map[string]float64)
			for _, member := range c.riskMembers(entry) {
				e.entryFills[member.ID] = member.ExecutedQty
			}
			for _, exit := range vs.Orders {
				if exit.RiskEntryID == entry.ID {
					e.exits += exit.ExecutedQty
					e.reserved += reducingCommitmentLeaves(exit, exit.Side)
				}
			}
			e.group = immediateProtectionGroup(entry)
			total := groups[e.group]
			total.entries += e.entries
			total.exits += e.exits
			groups[e.group] = total
			result[entry.ID] = e
		}
	}
	for id, e := range result {
		total := groups[e.group]
		e.otherEntries, e.otherExits = total.entries-e.entries, total.exits-e.exits
		result[id] = e
	}
	return result
}

// Compare authoritative effects after fill deduplication; a matching position
// snapshot cannot retire the same shares a second time.
func (c *Core) retireReducedOwnership(ctx context.Context, before map[string]ownedExposure) {
	exposure := c.trailExposure()
	ids := make([]string, 0, len(exposure))
	groupSizes := make(map[string]int)
	for id, after := range exposure {
		ids = append(ids, id)
		groupSizes[after.group]++
	}
	slices.SortFunc(ids, func(a, b string) int {
		if (exposure[a].group == a) != (exposure[b].group == b) {
			if exposure[a].group == a {
				return -1
			}
			return 1
		}
		if a < b {
			return -1
		}
		if a > b {
			return 1
		}
		return 0
	})
	retired := make(map[string]float64)
	for _, id := range ids {
		after := exposure[id]
		if c.trailPositionChecks[c.order(id).Venue] != nil {
			continue
		}
		prior, ok := before[id]
		if !ok {
			continue
		}
		reduction := prior.position - after.position + (after.entries - prior.entries) - (after.exits - prior.exits) +
			(after.otherEntries - prior.otherEntries) - (after.otherExits - prior.otherExits)
		entry := c.order(id)
		if groupSizes[after.group] > 1 {
			unreserved := after.entries - after.exits - after.reserved - entry.RiskEntry.RetiredQty
			reduction = min(reduction-retired[after.group], unreserved)
		}
		reduction = normalizedStockQuantity(entry.Symbol, reduction)
		if reduction <= 0 {
			continue
		}
		risk := *entry.RiskEntry
		risk.RetiredQty = math.Max(0, math.Min(after.entries-after.exits, risk.RetiredQty+reduction))
		if err := c.persistRisk(entry, risk); err != nil {
			c.syslog("exec.trail", err.Error())
			continue
		}
		retired[after.group] += reduction
		if after.position <= 0 && len(c.riskMembers(entry)) > 1 {
			if !c.beginRiskExit(ctx, c.order(id)) {
				continue
			}
			stop := c.order(risk.StopID)
			if stop.Working() && stop.Held != nil && stop.Held.ChildClientID == "" {
				if err := c.appendAndFold(OrderCanceled{V: stop.Venue, OID: stop.ID, Ts: c.now()}, SrcLocal); err != nil {
					c.syslog("exec.risk", err.Error())
					continue
				}
				c.releaseHeld(stop.ID)
			}
			c.syncRiskProtection(ctx, c.order(id), true)
			continue
		}
		c.syncRiskProtection(ctx, c.order(id), false)
	}
}
