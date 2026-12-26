# Preserve close times in Closed Orders

Implemented. See the [Account panel guide](../../ui/src/chrome/panels/README.md).

## Expected behavior

In Account → Closed Orders, **TIME** shows when each order leg filled,
canceled, expired, was rejected or blocked, or was replaced. An entry that
already filled keeps its own close time when its protective stop changes or
its Position Cycle ends. Use that time for sorting and for the existing
20:00 ET startup history cutoff. Scope the fix to the Closed Orders view built
from the execution journal.

## Reproduction and cause

- A journal replay reproduced the discrepancy. One buy filled in three
  parts. The final sell came later, and recording the flat Position Cycle
  moved the buy row to the time of that exit. Fills showed the recorded
  execution times.
- When protection is updated, `persistRisk` sets the entry’s `UpdatedMs` to
  the time of the risk-state update. `RiskEntryChanged` then replaces the
  Closed Orders row with that snapshot, even when the entry is already
  filled. [Flat Position Cycle handling](../../engine/internal/exec/risk_flat.go)
  · [Risk persistence](../../engine/internal/exec/risk_entry.go)
  · [Closed Orders projection](../../engine/internal/exec/closed.go)
- The wire mapping forwards that value as `updatedMs`. The Account panel
  already uses it for the TIME cell, its tooltip, and sorting.
  [Wire mapping](../../engine/internal/uihub/map.go)
  · [Account panel](../../ui/src/chrome/panels/AccountPanel.tsx)

## Implementation

1. Write the regression with synthetic journal events before changing the
   projection. Fill a Chart Risk Entry in parts, reduce the position, and fill
   the linked stop. Record flatness through `RiskEntryChanged`. Assert the
   entry and stop rows each carry the timestamp of their own terminal fill.
   Check both emitted `ClosedOrderUpdate` events and rows rebuilt by
   `Recover` from a journal written by the current version.
   [Execution tests](../../engine/internal/exec/closed_test.go)
2. In the [Closed Orders projection](../../engine/internal/exec/closed.go),
   use the timestamp of the event that makes the order leg terminal. When a
   later risk snapshot describes the same terminal status for the same order
   and Execution Venue, refresh the displayed details and retain the recorded
   close time. A leg that returns to working and closes again takes its new
   close time. Replaced legs keep their individual row IDs and times. If a
   late partial fill leaves a leg canceled, update its execution totals and
   retain its cancellation time.
3. Carry the close time in the existing closed-order `updatedMs` field.
   Replay histories in journal sequence because broker timestamps can arrive
   out of order. Use the first available terminal snapshot for an older leg
   whose closing event is missing. Apply the existing startup cutoff to
   that derived close time. Check both replay and Closed Orders updates
   emitted during startup reconciliation so a late risk update cannot
   insert an older leg into that startup view.
   [Recovery](../../engine/internal/exec/core.go)
   · [Journal query](../../engine/internal/store/exec.go)
4. Document the TIME rule in the [Account panel guide](../../ui/src/chrome/panels/README.md).
   Describe how the closed view uses `UpdatedMs` in the
   [execution guide](../../engine/internal/exec/README.md).

## Verification

- Test the historical row cutoff with a buy that closes just before 20:00 ET
  and a linked exit after it. On restart, expect the exit in Closed Orders.
  Check that the buy’s later risk snapshot does not bring its row into the
  startup view. Exercise a genuine new close after reopening and a late fill
  on a canceled leg to verify the timestamp and filled quantity together.
- Use controlled demo data to open Account → Closed Orders. Sort by TIME in
  both directions, then deliver the linked exit and flat-state update. Check
  that the exit sorts by its own time and the entry stays at the time shown
  in Fills. Reload the history and check the two times again.
  [Account browser fixtures](../../ui/e2e/account-columns.spec.ts)
- From `engine`, run `go test ./internal/exec ./internal/store ./internal/uihub`
  and the focused race tests for live updates and recovery. From `ui`, run
  the focused Account panel tests and the browser check above. Follow the
  repository’s [validation and hosted CI requirements](../../AGENTS.md#validation).

## Rollout and rollback

After shipping, restart eTape to rebuild the current Closed Orders history
from the existing journal. Older records can recover only the terminal time
available in their events. Roll back by reverting the projection fix and
restarting against the same journal.
