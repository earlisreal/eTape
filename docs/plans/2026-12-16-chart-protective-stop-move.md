# Move a protective stop with a modifier and chart click

Approved on 2026-12-16. Implementation is pending.

## Trading workflow

In **Settings → Orders & hotkeys**, assign **Move protective stop** to Ctrl,
Alt, Shift, or a pair of those keys. The setting starts unbound. Hold the
exact combination over a linked U.S. stock chart and left-click the price
plot to tighten the existing fixed Chart Risk Entry stop.

For example, with 100 long shares protected at $9.80, hover at $9.95. Keep
the confirmed line visible and show a red preview line, a read-only price
label and **Move SELL stop · $9.80 → $9.95 · 100 shares**. Click to apply.
When $9.95 is confirmed, keep holding and click $10.05 to tighten again.
Clicking back at $9.90 leaves the stop at $10.05.

| Position | Preview | Valid move | Immediate trigger possible |
| --- | --- | --- | --- |
| Long | Red SELL | Above current stop | Last-Eligible Price ≤ proposed stop |
| Short | Green COVER | Below current stop | Last-Eligible Price ≥ proposed stop |

Use the cursor's price anywhere in the main plot, including empty future
space, across chart styles and timeframes. Round to the same increments as
a dragged stop, $0.01 at or above $1 and $0.0001 below. Moving through
breakeven is allowed. Show **Tighten only** if the price would loosen the
stop. A looser or unchanged price sends nothing.
The chart's existing drag and arrow-key controls keep their current rules.

## Which stop moves

- Use the chart under the pointer in the focused window and its
  [Link Group's selected Execution Venue](../adr/0005-link-group-owned-execution-venue.md).
  Require exactly one eligible linked stop for that symbol and venue. A pinned
  chart, unavailable position data or an ambiguous target blocks the gesture.
  Show the reason. Never create a stop or pass the click to order placement.
- Start with the first confirmed fill that has positive remaining protected
  shares. Include partial fills, adds and partial exits. Show **Shared** for
  a shared stop and update the share count as coverage changes. A move keeps
  the remaining coverage, Limit Cushion, execution policy and expiry intact.
- Allow moves while trading is locked, as for drag edits. A crossed move can
  still trigger a reducing exit. Existing pause, recovery and expiry rules apply.
- Exclude pending entry sizing, standalone orders, trailing protection
  including its fixed fallback, late-fill exit children, triggered limits,
  perpetuals and unavailable or canceled protection. The gesture has no
  keyboard-only, candle-selection or Deck Button action.

## One hold and repeated clicks

1. Bind the hold to the first previewed chart, Link Group, venue, symbol,
   protection owner and stop. Refresh feedback as the pointer, price scale,
   eligible trade or order changes, even with a stationary pointer. Keep
   normal vertical crosshair feedback. Exclude axes, separate indicator
   panes and interactive controls. Respect active drawings, measurements,
   alerts, risk drafts, order drags and choosers.
2. Capture the displayed price and warnings on primary press. Apply once on
   release with the same modifier and context and less than four pixels of
   movement. Dragging, holding the mouse down and double-click events never
   generate extra requests. A valid click needs no dialog or Enter.
3. Show **Moving…** and ignore further clicks until confirmation. Never queue
   or replay a click. Once confirmed, use the new price as the baseline for
   the next click in the same hold. If another window or an add changes that
   stop's price, reject any stale click, refresh and allow another click.
   A share-count change alone refreshes the same stop.
4. A rejection shows the reason and current confirmed stop. An uncertain
   outcome blocks more edits until authoritative order state resolves it.
   Releasing the modifier clears the preview without undoing a sent request.
5. End the hold on Escape, right-click, pointer cancellation, focus loss,
   a binding or chart context change, a switch to another chart, a triggered
   stop or the end of the original position. Require a fresh modifier press
   before targeting another stop, including a reopened position in the same
   symbol.

## Warnings and timing

| Situation | Result |
| --- | --- |
| A fresh eligible trade already meets the proposed trigger | Show **May trigger immediately**. A click with that warning visible may activate the exit through normal protection checks. |
| The engine sees a crossing the preview did not show | Reject the move, refresh the warning and require another click. Keep the hold active while the same stop remains editable. |
| No fresh eligible trade | Show **No fresh trade · may trigger on next trade**. Allow the edit if the stop is editable. If a fresh crossing arrives before acceptance, require the immediate-trigger warning and another click. |
| The move conflicts with an undispatched add | Show **Pending add may cancel** and allow the move. Keep the add's saved prices. At activation the add cancels if the long stop is at or above its execution limit, or the short stop at or below it. |

An immediate-trigger warning applies only to the reviewed stop and proposed
price on that click. The original stop remains active while a move is under
review. A later market trade can trigger an accepted stop normally.
The existing protective price and available-share checks still govern dispatch.
An exit can cancel remaining entry or add quantity. Triggering does not guarantee
a fill. On an add's first fill, apply the tighter of its saved stop and the
current stop.

## Implementation

1. **Guard the move in the engine.** Existing
   [stock replacements](../../engine/internal/exec/risk_entry.go) check held
   and entry phases, but another move can change the price within a phase.
   Add a dedicated `MoveProtectiveStop` command in
   [the execution core](../../engine/internal/exec/core.go). Within one
   serialized operation, validate the venue, symbol, original owner and
   stop IDs, expected prior price, fixed mode, positive coverage, position
   readiness, deadline and editable WAITING or ARMED phase. Reject a pending
   cancellation, unresolved action, invalid tick or non-tightening price.
   Recheck the [trigger](../../engine/internal/exec/held_route.go) against
   the current fresh eligible trade and the per-click warning flag before
   any write. Reuse `replaceRisk` with activated entry and preserved quantity
   for persistence, cushion pricing and [protected activation](../../engine/internal/exec/protective_price.go).
   Preserve [shared ownership](../../engine/internal/exec/risk_add.go) and
   [add activation](../../engine/internal/exec/held_lifecycle.go).
2. **Carry the reviewed move over the wire.** Define the arguments in
   [wsmsg](../../engine/internal/uihub/wsmsg/payloads.go) and dispatch in
   [commands.go](../../engine/internal/uihub/commands.go). Include the
   reviewed identity, previous and proposed trigger prices and whether the
   immediate-trigger warning was displayed. Distinguish stale-price and
   newly crossed rejections so the UI can refresh without retrying. Regenerate
   [TypeScript](../../ui/src/gen/wsmsg.ts) with `mingw32-make -C engine gen-ts`.
   An older engine must reject the command. Never fall back to `ReplaceOrder`.
3. **Save the binding.** Add one optional `ChartBinding` to
   [OrderConfig](../../ui/src/chrome/exec/actionTemplate.ts). Include it in
   [Settings](../../ui/src/chrome/exec/OrderSettingsSection.tsx), reset,
   [cross-window updates](../../ui/src/chrome/exec/useOrderConfig.tsx) and
   [hotkey backups](../../ui/src/chrome/backup.ts). Reject conflicts with
   Stop-Limit or LIT bindings on Save. On a conflicting load or
   [import](../../ui/src/chrome/BackupPanel.tsx), disable both actions on
   that combination and warn. Preserve unrelated bindings and deck layout.
4. **Route the gesture.** Share modifier matching and input ownership with
   [chart order entry](../../ui/src/chrome/panels/tv/ChartConditionalOrderEntry.tsx)
   in [ChartPanel](../../ui/src/chrome/panels/ChartPanel.tsx). Keep the
   one-order-per-press rule for new orders. Resolve the linked owner and
   stop from [order markers](../../ui/src/render/chart/orderMarkers.ts)
   and confirmed orders. Match the stop's `riskEntryId` to the original
   entry and the entry's `riskEntry.stopId` to the stop.
   Use the existing [eligible trade preview](../../engine/internal/uihub/query.go)
   from `QueryStopLimitRoute` with the symbol, TIF and session. Omit venue
   for this price-only query. Coalesce refreshes, discard late responses
   for old contexts and show the no-fresh-trade warning for expired or
   absent data. Only a visible immediate-trigger warning for this click
   can authorize an already-crossed move.
5. **Render and reconcile.** Reuse the [order overlay](../../ui/src/chrome/panels/tv/ChartOrderMarkers.tsx)
   and [preview crosshair](../../ui/src/render/chart/orderCrosshair.ts).
   Keep pointer and market updates imperative and coalesce paints. Share
   in-flight edit state by venue and order across panels using the
   [execution store](../../ui/src/data/ExecStore.ts). Handle the command
   acknowledgement and confirmed order update in either order, including
   immediate activation or retirement. Keep an uncertain outcome visible.
6. Update the [UI guide](../../ui/README.md), [chart interactions](../../ui/src/chrome/panels/tv/README.md),
   [execution guide](../../engine/internal/exec/README.md) and
   [glossary](../../CONTEXT.md#order-entry) during implementation. Distinguish
   repeatable stop edits from gestures that create a new order.

## Verification

- Test long and short moves, equality, both sides of $1, breakeven, first
  partial fills, shared protection, partial exits, pending adds, locked
  trading, stale prices, deadlines, unavailable protection and wrong targets.
  Assert that blocked requests leave protection intact and that accepted
  moves preserve quantity and pricing policy.
- Simulate a trade crossing between preview and engine acceptance. Verify
  zero writes on the first click and at most one activation on the warned
  click. Cover missing trades, delayed price confirmation, insufficient
  shares and a trade arriving just after acceptance.
- Extend the [chart fixture](../../ui/e2e/chart-order-layout/main.tsx) with
  delayed, rejected and unknown results. Exercise repeated clicks, stationary
  hover, release, cancellation, input conflicts and a stop changed in another
  window. Verify no queued requests, new entry orders or accidental retargeting.
  Test old settings and backups, conflict recovery and cross-window saves.
- Run focused execution and UI hub tests, race tests, `gen-ts-check`, UI
  tests, `npm run e2e:chart-layout`, applicable lint, type and build checks,
  Markdown link checks, `git diff --check` and full hosted CI on main.
  Verify the trading workflow with Simulator or controlled fixtures.

## Rollout and rollback

Ship engine and UI together. Existing installations and backups without the
setting start unbound. Verify a long and short in Simulator before enabling
the binding in a trading workspace. To disable the shortcut, clear its
binding and save. A rollback restores the prior chart controls. Accepted
stop moves remain in the existing order journal and retain their last
confirmed prices.
