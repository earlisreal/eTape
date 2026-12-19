package exec

import (
	"context"
	"errors"
	"log/slog"
	"slices"
)

type flattenOutcome struct {
	venue     VenueID
	attemptID string
	err       error
}

func (flattenOutcome) isBrokerEvent() {}

type flattenReconcileResult struct {
	snapshot  BrokerSnapshot
	revision  uint64
	attemptID string
	attempt   int
	err       error
}

func (flattenReconcileResult) isBrokerEvent() {}

func (c *Core) flattenNeedsBaseline(venue VenueID) bool {
	vs := c.state.Venue(venue)
	return vs.PositionsReady && vs.FlattenPending && vs.flattenAllowResidual && !vs.flattenBaselineReady
}

func (c *Core) handleFlattenOutcome(ctx context.Context, result flattenOutcome) {
	vs := c.state.Venue(result.venue)
	if !vs.FlattenPending || vs.flattenAttemptID != result.attemptID {
		return
	}
	vs.flattenInFlight = false
	if result.err != nil {
		slog.Warn("exec: flatten failed", "venue", result.venue, "err", result.err)
	}
	if errors.Is(result.err, ErrFlattenRejected) {
		event := FlattenPendingChanged{V: result.venue, Pending: true, AllowResidual: true, AttemptID: result.attemptID, Ts: c.now()}
		if err := c.appendAndFold(event, SrcReconcile); err != nil {
			c.syslog("exec.flatten", err.Error())
		}
		if check := c.protectionChecks[result.venue]; check != nil {
			check.nextMs = c.now() + protectionCheckInterval.Milliseconds()
		}
	}
	// A position update can confirm flat while the close request is in flight.
	c.maybeClearFlattenPending(result.venue)
	if vs.FlattenPending {
		c.readFlattenSnapshot(ctx, result.venue, result.attemptID, 1)
	}
}

func (c *Core) readFlattenSnapshot(ctx context.Context, venue VenueID, attemptID string, attempt int) {
	b := c.brokers[venue]
	revision := c.protectionRevision[venue]
	go func() {
		queryCtx, cancel := context.WithTimeout(ctx, c.recoverSnapshotTimeout)
		defer cancel()
		account, positions, orders, err := b.Snapshot(queryCtx)
		result := flattenReconcileResult{
			snapshot: BrokerSnapshot{V: venue, Account: account, Positions: positions, Orders: orders},
			revision: revision, attemptID: attemptID, attempt: attempt, err: err,
		}
		select {
		case c.bevents <- result:
		case <-ctx.Done():
		}
	}()
}

func (c *Core) finishFlattenSnapshot(ctx context.Context, result flattenReconcileResult) {
	venue := result.snapshot.V
	vs := c.state.Venue(venue)
	if !vs.FlattenPending || vs.flattenAttemptID != result.attemptID {
		return
	}
	if result.err != nil {
		slog.Warn("exec: flatten reconciliation failed", "venue", venue, "err", result.err)
		return
	}
	staleOrders := slices.ContainsFunc(result.snapshot.Orders, func(remote Order) bool {
		local := c.order(remote.ID)
		return local.ID != "" && (remote.ExecutedQty < local.ExecutedQty || remote.Working() && !local.Working())
	})
	if result.revision != c.protectionRevision[venue] || staleOrders {
		if result.attempt < 3 {
			c.readFlattenSnapshot(ctx, venue, result.attemptID, result.attempt+1)
		}
		return
	}
	c.handleBrokerEvent(ctx, result.snapshot)
}
