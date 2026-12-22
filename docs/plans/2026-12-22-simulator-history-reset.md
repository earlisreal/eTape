# Simplify stock Simulator history and clear it on reset

Approved and implemented on 2026-12-22. Applies to eTape’s persistent built-in U.S. stock
Simulator and the Execution Venue selected for reset.

## Account and Settings

- In **Trade History**, show each symbol as plain text. Remove the action that
  opens a trade’s fills. Double-click an open position in **Positions** to
  focus its symbol in linked panels.
- Remove the trading-period picker, including **Current period**, dated
  archives, and **Legacy history**. **Trade History**, **Fills**, and **Export**
  cover activity since initial funding or the most recent reset, including
  trades and fills recorded before an engine restart. Keep pagination and the
  simulator execution details in Fills and CSV exports.
- On upgrade, load the existing active account and its history. Older archived
  and legacy records become inaccessible in eTape and stay on disk until the
  first confirmed reset for that venue.
- **Reset balance** shows the venue, the running starting balance, and the
  positions to be cleared. It says that confirming cancels working orders and
  protection and permanently deletes all order, trade, and fill history for
  that Simulator, including older records.
- A successful reset starts with the configured funding amount, zero Day P&L
  and Total P&L, and no positions, orders, trades, fills, or chart execution
  markers in any window. Use **Flatten** or **Flatten All** to close positions
  and keep the resulting executions.

## Engine and storage

1. The current [Simulator reset](../../engine/internal/broker/sim/stock.go)
   creates closing executions and cancellation events and passes the old
   checkpoint to [CommitPaper](../../engine/internal/store/paper.go) to archive.
   Give reset its own transaction path through the SQLite writer. Compare the
   expected account period, delete the outgoing history, and insert a fresh
   funded checkpoint in one transaction. A reset clears exposure directly
   without consuming book liquidity or creating liquidation fills.
2. Delete the selected venue’s paper trade and execution rows before their
   referenced periods and execution events. Include the venue’s fills,
   including legacy fills without period tags, and the execution journal rows
   that reconstruct orders and protection. Clear the venue’s cycle checkpoint
   so restart cannot restore carried quantities. Apply the same venue scope to
   every delete and keep the existing monotonic database sequences.
   [Schema](../../engine/internal/store/schema.go) · [Recovery](../../engine/internal/exec/core.go)
3. Keep the period ID as the internal account identity used by reset
   confirmations, order dispatch, and history requests. Coordinate the reset
   with the stock broker mutex and the core’s per-venue dispatch ordering.
   Once the transaction commits, retire working orders, held entries, and
   protection, and release their subscription demand. Replace the venue’s
   account and clear its order indexes, Closed Orders, position cycles, and
   in-memory history.
   Fence queued work and delayed results from the previous period so it cannot
   append to the journal or recreate a position. On storage failure, the old
   account and history remain authoritative. Confirm success only after the
   commit. If the response is lost after commit, reject a retry that uses the
   old confirmation.
   [Core](../../engine/internal/exec/core.go) · [Paper broker contract](../../engine/internal/exec/paper.go)

## Queries and windows

1. Remove `QueryPaperPeriods` and the archived, legacy, and individual
   trade-fill query branches. Scope paper history and export to the active
   account in the database query. A supplied period must match that account.
   An export without a period for a stock Simulator still uses the active
   account. Check other fill queries used by charts and the generic export so
   older records stay inaccessible while awaiting the first reset.
   [Query routing](../../engine/internal/uihub/query.go) · [Paper queries](../../engine/internal/uihub/paper.go)
2. Publish the committed reset and replace the venue’s history in the hub and
   every connected client. Clear Open and Closed Orders, optimistic orders,
   fills and their chart markers, and closed trades. Reconnect snapshots must
   reflect the new account. Apply the cutover before ingesting executions from
   the new period, including when a window reconnects during reset.
   [Hub mirror](../../engine/internal/uihub/mirror.go) · [Client stores](../../ui/src/data/registry.ts)
3. Key Account history and pending exports to the selected venue and active
   period. Ignore a late history page or download when either changes. Remove
   the picker and trade drill-down, and update the reset confirmation and the
   interrupted-response message. Regenerate the TypeScript WebSocket types
   from Go for contract changes.
   [Account panel](../../ui/src/chrome/panels/AccountPanel.tsx) · [Trade History table](../../ui/src/chrome/panels/TradeHistoryTable.tsx) · [Export](../../ui/src/chrome/panels/ExportTradesPopover.tsx) · [Reset confirmation](../../ui/src/chrome/exec/VenuesSection.tsx)

## Verification and rollout

- Open a fixture database with current, archived, and untagged Simulator
  records, working orders, and an open position. Seed a second simulator and
  a broker venue with the same symbol. Check the upgrade, a restart before
  reset, and every history and export query, including stale period IDs. Load a
  saved Account layout and verify the selected tab, sorting, and column widths.
- Reset the first venue during an active order or fill. Check empty history
  and positions, zero P&L, and exact funding in two windows, then reconnect
  and restart. Confirm the second simulator and broker venue retain their
  records. Place a new simulated trade and verify normal history and export.
- Force the transaction to fail after a delete statement, then confirm the
  previous balance, positions, orders, and history are recoverable. Retry and
  confirm the reset succeeds once. Exercise stale confirmations, queued
  order results, and late history and export responses. Run focused engine and
  UI tests, race tests for the reset paths, `gen-ts-check`, and controlled
  multi-window verification under the [repo workflow](../../AGENTS.md#validation).
- Use the existing schema so upgrade has no deletion step. Legacy rows use the
  stored Execution Venue ID as their ownership key. Check any evidence of
  historical ID reuse before deleting untagged rows. Rolling back the app can
  reopen archives still on disk. Recovering rows deleted by reset requires a
  database backup from before the reset.
- Update the [user guide](../../README.md#built-in-stock-simulator),
  [glossary](../../CONTEXT.md), [store guide](../../engine/internal/store/README.md),
  and [panel guide](../../ui/src/chrome/panels/README.md) with implementation.
  Supersede the reset and history sections of the
  [persistent Simulator plan](2026-12-20-stock-paper-simulator.md).
