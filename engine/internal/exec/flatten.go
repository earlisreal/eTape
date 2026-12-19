package exec

import (
	"context"
	"log/slog"
	"slices"
)

type flattenOutcome struct {
	venue VenueID
	err   error
}

func (flattenOutcome) isBrokerEvent() {}

type flattenReconcileResult struct {
	snapshot      BrokerSnapshot
	revision      uint64
	allowResidual bool
	attempt       int
	err           error
}

func (flattenReconcileResult) isBrokerEvent() {}

func (c *Core) readFlattenSnapshot(ctx context.Context, venue VenueID, allowResidual bool, attempt int) {
	b := c.brokers[venue]
	revision := c.protectionRevision[venue]
	go func() {
		queryCtx, cancel := context.WithTimeout(ctx, c.recoverSnapshotTimeout)
		defer cancel()
		account, positions, orders, err := b.Snapshot(queryCtx)
		result := flattenReconcileResult{
			snapshot: BrokerSnapshot{V: venue, Account: account, Positions: positions, Orders: orders},
			revision: revision, allowResidual: allowResidual, attempt: attempt, err: err,
		}
		select {
		case c.bevents <- result:
		case <-ctx.Done():
		}
	}()
}

func (c *Core) finishFlattenSnapshot(ctx context.Context, result flattenReconcileResult) {
	venue := result.snapshot.V
	if !c.state.Venue(venue).FlattenPending {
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
			c.readFlattenSnapshot(ctx, venue, result.allowResidual, result.attempt+1)
		}
		return
	}
	c.handleBrokerEvent(ctx, result.snapshot)
	if result.allowResidual && c.state.Venue(venue).FlattenPending && c.trailPositionChecks[venue] == nil {
		if err := c.appendAndFold(FlattenPendingChanged{V: venue, Pending: true, AllowResidual: true, Ts: c.now()}, SrcReconcile); err != nil {
			c.syslog("exec.flatten", err.Error())
		}
		c.maybeClearFlattenPending(venue)
	}
}
