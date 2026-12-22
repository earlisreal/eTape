package exec

import (
	"context"
	"math"
	"slices"
	"sort"
	"strings"
	"time"
)

const protectionCheckInterval = 15 * time.Second

type protectionCheck struct {
	inFlight           bool
	verified           bool
	failed             bool
	revision           uint64
	nextMs             int64
	reconcileFlat      bool
	uncertainPositions map[string]bool
	warnings           []ProtectionWarning
}

type protectionCheckResult struct {
	venue    VenueID
	check    *protectionCheck
	revision uint64
	snapshot BrokerSnapshot
	err      error
}

func (protectionCheckResult) isBrokerEvent() {}

// Retire this exposure, not the entry ID: an additional late fill can reopen it.
func (c *Core) confirmFlatRiskEntries(v VenueID, symbol string) error {
	vs := c.state.Venue(v)
	for _, entry := range vs.Orders {
		if entry.RiskEntry == nil || entry.RiskEntry.SharedEntryID != "" || c.riskFilledQty(entry) <= entry.RiskEntry.FlatConfirmedQty ||
			(symbol != "" && entry.Symbol != symbol) || riskPosition(entry.Side, vs.Positions[entry.Symbol].Qty) > 0 {
			continue
		}
		risk := *entry.RiskEntry
		risk.FlatConfirmedQty = c.riskFilledQty(entry)
		if err := c.persistRisk(entry, risk); err != nil {
			return err
		}
	}
	return nil
}

func (c *Core) protectionProblems(v VenueID) map[string]string {
	vs := c.state.Venue(v)
	exited := make(map[string]float64)
	lateExited := make(map[string]float64)
	working := make(map[string]float64)
	lateWorking := make(map[string]float64)
	paused := make(map[string]bool)
	for _, order := range vs.Orders {
		if order.RiskEntryID != "" {
			exited[order.RiskEntryID] += order.ExecutedQty
			retired := c.isRetiredRiskOrder(order)
			if !retired {
				lateExited[order.RiskEntryID] += order.ExecutedQty
			}
			if order.Working() {
				working[order.RiskEntryID] += order.LeavesQty
				if !retired && order.Held != nil && !order.Held.CancelRequested {
					lateWorking[order.RiskEntryID] += order.LeavesQty
				}
			}
			if order.Working() && order.Held != nil && (order.Held.Phase == HeldPaused || order.Held.Phase == HeldUnknown) {
				paused[order.RiskEntryID] = true
			}
		}
	}
	problems := make(map[string]string)
	latest := make(map[string]Order)
	for _, entry := range vs.Orders {
		risk := entry.RiskEntry
		if risk == nil || risk.SharedEntryID != "" || c.riskFilledQty(entry) <= risk.FlatConfirmedQty ||
			risk.CycleClose == nil && normalizedStockQuantity(entry.Symbol, c.riskFilledQty(entry)-exited[entry.ID]) <= 0 {
			continue
		}
		stop := vs.Orders[risk.StopID]
		reason := risk.Failure
		if risk.CycleClose != nil && reason == "" {
			uncovered := normalizedStockQuantity(entry.Symbol, c.riskFilledQty(entry)-risk.FlatConfirmedQty-lateExited[entry.ID]-lateWorking[entry.ID])
			if uncovered <= 0 && !paused[entry.ID] {
				continue
			}
			reason = "Late entry fill needs review in Orders and Positions"
		}
		if strings.HasPrefix(reason, "protection interrupted;") {
			reason = "Protection interrupted"
		}
		if reason == "" {
			switch {
			case risk.ProtectionCanceled:
				reason = "Protection canceled"
			case paused[entry.ID]:
				reason = "Protection paused; review Orders"
			case stop.ID == "":
				reason = "Protection unavailable"
			case stop.Status == StatusExpired:
				reason = "DAY protection ended"
			case risk.Immediate != nil && risk.Immediate.Breached && risk.Closing &&
				normalizedStockQuantity(entry.Symbol, c.riskFilledQty(entry)-risk.RetiredQty-exited[entry.ID]-working[entry.ID]) <= 0:
				// A canceled stop can supply pricing for working late-fill exits.
			case stop.Status == StatusCanceled || stop.Status == StatusRejected:
				reason = "Protection interrupted"
			}
		}
		prior, exists := latest[entry.Symbol]
		if reason != "" && (!exists || entry.CreatedMs > prior.CreatedMs || entry.CreatedMs == prior.CreatedMs && entry.ID > prior.ID) {
			problems[entry.Symbol], latest[entry.Symbol] = reason, entry
		}
	}
	return problems
}

func (c *Core) refreshProtectionWarnings(ctx context.Context) {
	for _, v := range c.venues {
		check := c.protectionChecks[v]
		if check == nil {
			check = &protectionCheck{}
			c.protectionChecks[v] = check
		}
		var warnings []ProtectionWarning
		if b, ok := c.brokers[v].(PerpetualBroker); ok && b.Capabilities().EngineHeldPerpetualRiskEntry {
			warnings = c.perpetualProtectionWarnings(v, b)
		} else {
			problems := c.protectionProblems(v)
			if (len(problems) > 0 || check.reconcileFlat || len(check.uncertainPositions) > 0 || c.flattenNeedsBaseline(v)) &&
				!check.inFlight && c.now() >= check.nextMs {
				c.startProtectionCheck(ctx, v, check)
			}
			for symbol, reason := range problems {
				if check.uncertainPositions[symbol] {
					continue
				}
				warning := ProtectionWarning{Symbol: symbol, Reason: reason, State: "checking"}
				if check.failed || !c.state.PositionsReady(v) {
					warning.State = "unverified"
				}
				if check.verified && check.revision == c.protectionRevision[v] && c.state.PositionsReady(v) {
					warning.Qty = math.Abs(c.state.Venue(v).Positions[symbol].Qty)
					if warning.Qty <= 0 {
						continue
					}
					warning.State = "open"
				}
				warnings = append(warnings, warning)
			}
			for symbol := range check.uncertainPositions {
				warnings = append(warnings, ProtectionWarning{Symbol: symbol, State: "unverified",
					Reason: "Fill arrived after protective cancellation. Reconciling position"})
			}
		}
		sort.Slice(warnings, func(i, j int) bool { return warnings[i].Symbol < warnings[j].Symbol })
		if !slices.Equal(check.warnings, warnings) {
			check.warnings = warnings
			c.emit(ProtectionWarningsUpdate{Venue: v, Warnings: warnings})
		}
	}
}

func (c *Core) perpetualProtectionWarnings(v VenueID, b PerpetualBroker) []ProtectionWarning {
	vs := c.state.Venue(v)
	bySymbol := make(map[string]ProtectionWarning)
	for _, entry := range vs.Orders {
		o := entry.Perpetual
		if o == nil || !o.LocalProtection || !o.IsRiskEntry() || entry.ExecutedQty <= 0 {
			continue
		}
		p := vs.Positions[entry.Symbol]
		if p.Qty == 0 {
			continue
		}
		if id := entry.perpetualPositionID(); id != "" && p.BrokerPositionID != id {
			if entry.Working() && entry.Held != nil && entry.Held.CancelRequested &&
				o.AccountIdentity == c.perpetualRiskIdentity(v) {
				bySymbol[entry.Symbol] = ProtectionWarning{Symbol: entry.Symbol, Qty: math.Abs(p.Qty), State: "unverified",
					Reason: "Position changed while an entry cancellation was pending. Review Orders and Positions"}
			}
			continue
		}
		w := ProtectionWarning{Symbol: entry.Symbol, Qty: math.Abs(p.Qty), State: "open"}
		stop := vs.Orders[o.ProtectionID]
		_, fresh := b.FairPrice(entry.Symbol)
		switch {
		case !c.state.PositionsReady(v):
			w.State, w.Reason = "unverified", "Engine-held stop waiting for exchange position data"
		case !c.ownsPerpetualPosition(entry, p):
			w.Reason = "Engine-held stop could not verify the original position"
		case stop.ID == "" && entry.Working():
			w.Reason = "Engine-held stop waiting for entry reconciliation"
		case !stop.isPerpetualRiskStop() || !stop.Working():
			w.Reason = "Engine-held stop unavailable; review Orders and Positions"
		case stop.Held.Phase == HeldPaused:
			w.Reason = "Engine-held stop paused; resume in Orders"
		case stop.Held.ChildClientID != "" || stop.Held.PerpetualTriggered:
			w.Reason = "Engine-held close awaiting execution or reconciliation"
		case !fresh:
			w.Reason = "Engine-held stop waiting for a fresh exchange mark"
		case stop.LeavesQty < w.Qty:
			w.Qty -= stop.LeavesQty
			w.Reason = "Contracts above the engine-held stop size"
		case o.WholePosition:
			if rules, ok := b.ContractRules(entry.Symbol); !ok || !rules.StopClearsLiquidation(p.AvgPrice, stop.StopPrice, p.LiquidationPrice, p.Qty > 0) {
				w.Reason = "BingX liquidation clearance changed; review the shared stop"
			}
		}
		if w.Reason != "" {
			bySymbol[w.Symbol] = w
		}
	}
	warnings := make([]ProtectionWarning, 0, len(bySymbol))
	for _, w := range bySymbol {
		warnings = append(warnings, w)
	}
	return warnings
}

func (c *Core) startProtectionCheck(ctx context.Context, v VenueID, check *protectionCheck) {
	check.nextMs = c.now() + protectionCheckInterval.Milliseconds()
	broker := c.brokers[v]
	if broker == nil {
		check.verified, check.failed = false, true
		return
	}
	check.inFlight = true
	revision := c.protectionRevision[v]
	observational := (!check.reconcileFlat && len(check.uncertainPositions) == 0 && !c.flattenNeedsBaseline(v)) ||
		!c.state.PositionsReady(v)
	go func() {
		queryCtx, cancel := context.WithTimeout(ctx, defaultRecoverSnapshotTimeout)
		defer cancel()
		account, positions, orders, err := broker.Snapshot(queryCtx)
		result := protectionCheckResult{venue: v, check: check, revision: revision, err: err,
			snapshot: BrokerSnapshot{V: v, Account: account, Positions: positions, Orders: orders, observational: observational}}
		select {
		case c.bevents <- result:
		case <-ctx.Done():
		}
	}()
}

func (c *Core) finishProtectionCheck(ctx context.Context, result protectionCheckResult) {
	check := c.protectionChecks[result.venue]
	if check == nil || check != result.check {
		return
	}
	check.inFlight = false
	check.nextMs = c.now() + protectionCheckInterval.Milliseconds()
	if result.err != nil || result.revision != c.protectionRevision[result.venue] {
		check.verified, check.failed = false, result.err != nil
		return
	}
	if result.snapshot.observational && c.state.PositionsReady(result.venue) && c.observedProtectedCycleClosed(result.snapshot) {
		// Keep an observational read from retiring orders or trailing state.
		check.verified, check.reconcileFlat = false, true
		c.startProtectionCheck(ctx, result.venue, check)
		return
	}
	if !result.snapshot.observational {
		check.reconcileFlat = false
	}
	// Reuse snapshot projection without the risk synchronization/activation path.
	c.handleBrokerEvent(ctx, result.snapshot)
	if err := c.confirmFlatRiskEntries(result.venue, ""); err != nil {
		check.verified, check.failed = false, true
		c.syslog("exec.protection", err.Error())
		return
	}
	check.verified, check.failed = true, false
	check.revision = c.protectionRevision[result.venue]
}

func (c *Core) observedProtectedCycleClosed(snapshot BrokerSnapshot) bool {
	positions := make(map[string]float64, len(snapshot.Positions))
	for _, p := range snapshot.Positions {
		positions[p.Symbol] = p.Qty
	}
	vs := c.state.Venue(snapshot.V)
	for _, order := range vs.Orders {
		if !order.Working() {
			continue
		}
		entry := c.riskOwner(order)
		if entry.RiskEntry != nil && c.riskFilledQty(entry) > 0 &&
			riskPosition(entry.Side, positions[entry.Symbol]) <= 0 {
			return true
		}
		if order.Held != nil && order.Held.Trail != nil && order.RiskEntryID == "" &&
			(!longward(order.Side) && positions[order.Symbol] <= 0 || longward(order.Side) && positions[order.Symbol] >= 0) {
			return true
		}
	}
	return false
}
