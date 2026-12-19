# Retire protective stops when a Position Cycle closes

Implemented. See the [execution guide](../../engine/internal/exec/README.md)
and [order workflow guide](../../ui/src/chrome/exec/README.md).

## Trading workflow

Cancel protection attached to a [Position Cycle](../../CONTEXT.md#positions)
when the broker confirms that its symbol is flat at its original Execution
Venue. A confirmed reversal also ends the old cycle.

Flatten includes a manual SELL or COVER for all shares, a 100% position
hotkey or Deck Button, the Account row's **Flatten** button, several separate
fills that collectively close the position, and a close made at the broker.
Apply the same rule to a close discovered on reconnect or restart. The final
confirmed position determines cleanup. A submitted order, its acknowledgement,
or the displayed 100% sizing alone can still leave shares open.

For example, a SELL closes 40 of 100 shares. The existing stop continues to
cover the remaining owned shares. A subsequent SELL hotkey closes the
remaining 60. Once eTape confirms zero, the old stop leaves Working Orders and
the chart after cancellation is confirmed. Closed Orders retains its history.

## Scope

- Stock Chart Risk Entry includes price-triggered, bar-based, and immediate
  entries, long and short, Fixed and Trailing protection, and shared stops
  covering adds.
- Perpetual Chart Risk Entry includes MEXC Simulator and Live, and BingX
  Virtual and Live. Use the original exchange position ID and account
  identity where the adapter supplies them. A confirmed replacement of that
  position ID ends the old cycle.
- Include standalone stops eTape already binds to the Position Cycle, such as
  standalone Trailing Stops. Ordinary ticket stops, independent Position-%
  SELL stop templates, and orders placed at the broker have independent order
  lifecycles. The plan uses the current stop placement and attachment surfaces.

## Current behavior

- Account row Flatten submits a regular reducing order. Hotkeys and Deck
  Buttons resolve their sizing and submit through the existing order commands.
  The execution core can apply one closure rule to all these paths. [Account
  panel](../../ui/src/chrome/panels/AccountPanel.tsx) · [Action Template
  dispatch](../../ui/src/chrome/exec/fireTemplate.ts)
- The stock core already maintains owned quantities during partial reductions.
  The shared entry path retires its untriggered stop on a confirmed manual
  flat. A single filled Fixed-mode entry can leave a working zero-share stop
  with “awaiting entry fills.” That order can remain on the chart and block the
  next Chart Risk Entry. The flat warning boundary already records the
  cumulative filled quantity. [Stock ownership](../../engine/internal/exec/trailing_ownership.go)
  · [Stock risk synchronization](../../engine/internal/exec/risk_entry.go)
  · [Protection warnings](../../engine/internal/exec/protection_warnings.go)
- Standalone trailing and perpetual paths already retire untriggered
  protection under their position binding rules. Submitted children use
  their broker or exchange order lifecycle. The separate venue-wide
  `Flatten` engine command currently starts canceling stock risk protection
  before checking whether it can flatten. [Trailing retirement](../../engine/internal/exec/trailing.go)
  · [Perpetual protection](../../engine/internal/exec/perpetual_protection.go)
  · [Venue-wide Flatten](../../engine/internal/exec/core.go)

## Lifecycle rules

| Situation | Behavior |
| --- | --- |
| Initial entry is working with zero fills and has yet to establish a Position Cycle | Keep contingent protection. |
| Original exposure remains after a working, partial, rejected, or canceled close | Keep protection for the remaining owned exposure. Existing reducing-order reservations govern any new exit. |
| Valid broker position evidence confirms zero or a reversal | Retire old-cycle protection and request cancellation of any working entry remainder and linked adds. A terminal fill retains its recorded status. |
| A linked exit was sent to the broker | Reconcile its exact order and request cancellation of any remaining working quantity. Keep its pending or uncertain status visible until the broker establishes the outcome. |
| Fixed protection reconnects to a same-side position with unclear continuity | Keep the stop paused for review. Resume requires a verified link to the current Position Cycle. Preserve the separate run-bound lifetime of Trailing Stops. |
| A linked entry fills after the cycle closes and eTape requests cancellation | Use the existing linked exit for only the additional, still-open quantity that can be attributed to that fill. Apply current position, reservation, and session checks. When attribution or order state is uncertain, pause automatic action and surface the need for review in Account. |

Use a current, authoritative exact-symbol position update, a deduplicated
confirmed fill applied to a ready position baseline, or a complete
reconciliation snapshot. Compare actual venue quantities, including
fractional shares, and verify account identity. Require a successful complete
positions result before treating an omitted symbol as flat. Stale, failed,
or incomplete updates leave closure unconfirmed. Route any flat result
discovered by a warning-only read through ordinary position and order
reconciliation before cleanup.

## Implementation

1. Add the closure check to [execution reconciliation](../../engine/internal/exec/core.go)
   and [stock ownership accounting](../../engine/internal/exec/trailing_ownership.go).
   Apply it after position and fill deduplication and before reevaluating
   protection for that symbol, including during recovery. Extend the existing
   [order and position attribution check](../../engine/internal/exec/trailing_reconciliation.go)
   to handle zero or reversal updates that arrive before a working linked
   exit's fill. Confirm exact order outcomes separately from position closure.
2. In [stock risk synchronization](../../engine/internal/exec/risk_entry.go)
   and [add handling](../../engine/internal/exec/risk_add.go), persist the
   old owners and per-entry cumulative fill boundary before requesting
   cancellations. Retire never-submitted stops durably and release their
   market-data demand. Reuse the
   [held-order cancel lifecycle](../../engine/internal/exec/held_lifecycle.go)
   for broker-bound orders, including cancellation during activation.
   Treat expected cancellations as closure outcomes. Preserve the ability to
   account for and exit late fills without rearming the retired stop.
   Recovery must handle older persisted orders, duplicate events, and a
   restart between cancellation intent and broker confirmation.
3. Keep the standalone [Trailing Stop lifecycle](../../engine/internal/exec/trailing.go)
   and its [Position Cycle and engine lifetime](../adr/0009-trailing-stop-position-and-engine-lifetime.md).
   In [perpetual reconciliation](../../engine/internal/exec/perpetual_protection.go)
   and the [MEXC Simulator ledger](../../engine/internal/broker/sim/perpetual.go),
   verify old-position retirement, linked remainder cancellation, and
   submitted-child reconciliation. Extend the existing paths where coverage
   differs. Validate that unavailable positions data cannot masquerade as a
   successful empty result.
4. Validate the venue-wide `Flatten` command before changing any orders.
   Keep its existing reducing-order guard. If a protective exit is already
   working at the broker, require it to resolve before accepting an
   overlapping full close. Guard against overlapping sends while a venue
   close is in flight, and use each symbol's confirmed outcome to decide
   retirement. A failed or partial venue-wide close preserves protection for
   remaining exposure, subject to the existing continuity rules.
5. Use terminal order updates to clear chart markers and Working Orders.
   Use the existing Account pending and failure states for unconfirmed
   cancellations. Update the
   [execution guide](../../engine/internal/exec/README.md) and
   [order workflow guide](../../ui/src/chrome/exec/README.md) with the final
   behavior.

## Verification

- Exercise a single Fixed-mode stock entry, both long and short, through a
  partial manual exit and a final SELL or COVER. Verify retirement after the
  final fill and successful admission of a new Chart Risk Entry afterward.
  Cover price-triggered, bar-based, and immediate entries through their normal
  execution paths. Verify shared adds and standalone Trailing Stops.
- Cover Account row Flatten, a 100% hotkey, broker-side close, protective exit
  fill, confirmed reversal, and flat startup/reconnect snapshots. Check
  that the same symbol at another Execution Venue retains protection and
  that cleanup leaves independent stops outside the closed cycle alone.
- Exercise zero-fill openings, small fractional residuals, partial or
  rejected closes, stale and incomplete snapshots, an uncertain same-side
  reconnect, and venue-wide Flatten with a working reducing order.
- Race final position updates with broker acknowledgements and fills.
  Verify a cancel acknowledged after activation, unknown cancel outcome,
  duplicate events, and restart during cleanup. A late fill gets at most
  one linked exit for its attributable exposure. Include a late fill when a
  new trade already exists and ownership is uncertain.
- Run perpetual simulator and broker fixtures, including empty versus
  unavailable positions results and a replaced exchange position ID. Run
  focused engine tests, lifecycle race tests, and applicable build and CI
  checks. Run `gen-ts-check` for any WebSocket contract change.
- In Simulator or a controlled UI fixture, open a protected position, sell or
  cover part of it manually, then use a 100% hotkey. Check the stop after each
  fill in the chart and Account Working Orders, then verify the canceled
  stop in Closed Orders. Repeat with the Account row button.

## Rollout and rollback

Verify locally with Simulator and controlled broker fixtures before rollout.
The main risks are out-of-order position and order events and a broker child
that remains working after the cycle closes. Resolve pending broker cancels
and late fills before reverting the implementation. Confirm active
protection on any still-open position before resuming trading after rollback.
