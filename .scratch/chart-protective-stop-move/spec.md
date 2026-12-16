# Move a protective stop with a modifier and chart click

Status: ready-for-agent

## Problem Statement

When I see a better stop price on my chart, I have to find the existing
stop line or its Order Price Pill, grab it, and drag it back to the price
I was watching. Repeating that sequence takes my attention away from the
trade. If several orders are close together, I also have to check which
one I grabbed.

I want to point at a price and tighten the protection I already have. I
need to see which shares the move affects and whether it could trigger an
exit immediately, especially when the market moves while I click.

## Solution

Assign **Move protective stop** under **Settings → Orders & hotkeys**. Hold
the modifier over a linked U.S. stock Chart Panel. The current stop stays
visible while a side-colored line previews the price under the pointer.
For a long position the readout might say **Move SELL stop · $9.80 → $9.95
· 100 shares**.

Left-click to apply. Once eTape confirms $9.95, keep holding and click
$10.05 to tighten again. A click back at $9.90 leaves the stop at $10.05.
For a short position, each move lowers the COVER stop.

If the proposed price is already crossed, eTape warns that the click may
trigger an exit. If a new trade crosses the proposed stop between preview
and acceptance, the engine rejects the unwarned move. The chart shows the
warning and the trader can click again during the same hold. After
acceptance, a new trade can trigger the stop normally.

## User Stories

### Set up the shortcut

1. As a trader, I want the shortcut to start unbound, so that updating eTape leaves my existing chart controls familiar.
2. As a trader, I want to assign Ctrl, Alt, Shift or a pair of them in Orders & hotkeys, so that I can use a combination that fits my trading routine.
3. As a trader, I want Settings to flag a combination already used to place an order, so that one click has only one meaning.
4. As a trader, I want my saved binding to apply across workspace windows and survive a restart, so that I can use the same gesture on every linked chart.
5. As a trader, I want hotkey backups to carry the binding and warn about conflicting imports, so that restoring a backup cannot turn my stop move into a new order.
6. As a trader, I want to clear the binding without affecting open stops, so that I can return to dragging whenever I choose.

### Target the right protection

7. As a trader using multiple accounts, I want the chart under my pointer to supply the symbol and Execution Venue, so that a previously focused panel cannot redirect my click.
8. As a trader, I want a clear reason when the chart has no unique editable stop, so that I know why the click did nothing.
9. As a trader with a partial fill, I want to tighten protection from the first protected share, so that I can act before the rest of my entry fills.
10. As a trader waiting for an entry fill, I want the shortcut to leave my pending setup alone, so that I cannot accidentally change the planned quantity.
11. As a trader adding to a position, I want to move the one shared stop, so that all shares it protects use the same new trigger.
12. As a trader scaling out, I want the readout to follow the remaining protected shares, so that I can see how much of the position the stop still covers.
13. As a trader using a trailing Protection Mode, I want the shortcut to leave that rule intact, so that a click cannot replace it with a fixed price.
14. As a trader with trading locked, I want to keep managing existing protection, so that I can reduce exposure without unlocking new entries.

### Choose a price

15. As a long trader, I want to raise my SELL stop through breakeven, so that I can protect a favorable move.
16. As a short trader, I want to lower my COVER stop through breakeven, so that I can protect a favorable move in the other direction.
17. As a trader, I want the shortcut to ignore unchanged prices and explain a loosening move, so that a misplaced click cannot widen my risk.
18. As a trader, I want to click a price anywhere in the main plot, including empty space beyond the latest bar, so that I can choose a level independently of a candle.
19. As a trader in low-priced stocks, I want the preview and accepted trigger to use the same valid price increment, so that I know exactly which price I am choosing.
20. As a trader, I want to see the confirmed line, preview line, side, old price, new price and protected quantity together, so that I can check the move before clicking.
21. As a trader, I want the preview and warnings to update while my mouse is still, so that a new trade, fill or chart rescale is visible before I click.
22. As a trader using drawings and alerts, I want active chart tools and controls to keep their own input, so that using them cannot also change a stop.

### Repeat or cancel a move

23. As a trader, I want a valid left-click to apply without a dialog or Enter, so that I can tighten protection in one action.
24. As a trader, I want to make several confirmed moves during one hold, so that I can follow a fast move without repeatedly finding the stop.
25. As a trader, I want a visible pending state that discards intervening clicks, so that a delayed response cannot release a queue of old moves.
26. As a trader using several charts, I want a hold tied to one chart and one stop, so that moving my pointer cannot switch the order being edited.
27. As a trader, I want a stale click rejected if another window or an add changed the stop price, so that I can review the new price and click again during the same hold.
28. As a trader, I want to dismiss the preview with modifier release, Escape or right-click, so that I can abandon an unsent move immediately.
29. As a trader, I want the gesture to end when the chart loses its context or my position closes, so that the next position in that symbol cannot inherit the hold.
30. As a trader, I want to see a rejection reason and the confirmed price, so that I can correct a failed move without guessing where protection stands.
31. As a trader, I want an uncertain result to block further edits until resolved, so that I cannot unknowingly repeat a request.

### Understand when an exit could happen

32. As a trader, I want a visible warning when the proposed stop is already crossed, so that I can intentionally click to allow an immediate exit.
33. As a trader, I want a fresh click if the market crosses before acceptance without that warning, so that a price change during my click cannot silently authorize an immediate exit.
34. As a trader in a thinly traded stock, I want to tighten an editable stop when a fresh trade is unavailable, so that I can prepare for the next eligible trade.
35. As a trader with a pending add, I want a warning if my move could cancel the add at activation, so that I can prioritize current protection.
36. As a trader, I want an accepted move to retain my coverage, Limit Cushion, execution policy and expiry, so that only the protective trigger and its dependent pricing change.
37. As a trader, I want normal stop evaluation to continue while I preview a move, so that my original protection can still trigger.

## Implementation Decisions

### Binding and chart ownership

- Save one optional, exact modifier combination in the shared order configuration.
  Include it in Save, reset, hotkey export and import. Existing configurations
  and backups without the setting start unbound. Clear the binding to disable it.
- Reject a Save that duplicates a Stop-Limit or Limit-if-Touched Chart Order
  Gesture. If a loaded configuration or backup binds both actions to the same
  combination, disable every action on that combination and warn. Retain
  unrelated bindings and the Hotkey Deck layout.
- Use the focused window and the chart under the pointer. The chart's Link
  Group selects the Execution Venue. Bind the hold to the first previewed
  chart, group, venue, symbol, original Chart Risk Entry and protective stop.
  Never substitute another chart, account or order. An invalid move cannot
  fall through to order placement.
- Require one working fixed stop linked in both directions to its original
  Chart Risk Entry, with positive confirmed coverage. Include the first
  partial fill and shared protection after adds or partial exits. Dispatch
  of the entry alone does not establish coverage. Use the stop's remaining
  protected shares, including fractional quantities where supported.
- Require position data ready for the selected venue and an editable Waiting
  or Armed Held Phase. A pinned chart, missing or ambiguous protection,
  unresolved action, cancellation, pause, expiry or activation blocks the
  move with a reason. Existing locked-trading rules allow this reducing edit.

### Price and input

| Position | Order Preview Line and Preview Price Label | Strict tightening rule | Fresh trade can trigger when |
| --- | --- | --- | --- |
| Long | Red SELL | Proposed stop above current stop | Last-Eligible Price ≤ proposed stop |
| Short | Green COVER | Proposed stop below current stop | Last-Eligible Price ≥ proposed stop |

- Use the pointer's price across chart styles and timeframes. Round as for a
  dragged stop to $0.01 at or above $1 and $0.0001 below $1. Compare the
  rounded trigger to the confirmed stop. Send nothing for an unchanged
  price. Show **Tighten only** and send nothing for a looser price.
- Keep the confirmed line visible. Use a read-only Preview Price Label,
  retain vertical crosshair feedback and include **Shared** for shared
  protection. Keep the compact readout and warnings visible together.
  Coalesce pointer, scale, order and market updates through the chart
  controller and imperative stores.
- Accept a primary click inside the main price plot, including its Future
  Buffer. Exclude axes, separate panes and interactive controls. Respect
  active drawings, measurements, alert selection, risk drafts, order drags
  and choosers.
- Capture the displayed proposal and warning state at pointer press. Apply
  once on release with the same modifier and context and less than four
  pixels of movement. A held button, drag or double-click event generates
  no extra request. New-order gestures retain one order per modifier press.

### Warnings, acceptance and recovery

| Condition | Expected behavior |
| --- | --- |
| Fresh eligible trade meets the proposed stop | Show **May trigger immediately**. A click with this warning visible may activate the exit, including while trading is locked. |
| Engine sees a crossing that the click did not acknowledge | Reject the move before changing protection. Refresh the warning and require a fresh click. Keep the hold if the same stop is editable. |
| Missing or stale eligible trade | Show **No fresh trade · may trigger on next trade**. Allow an otherwise valid move. This warning cannot authorize a newly crossed price at acceptance. |
| Proposed stop conflicts with an undispatched add | Show **Pending add may cancel** and allow the move. At activation a long add cancels when the stop is at or above its execution limit. A short add cancels when the stop is at or below its limit. |

- Use the trusted Last-Eligible Price from the existing stop route preview.
  Refresh while the gesture is active. Discard late responses from previous
  contexts. A stop paused by a feed gap remains blocked until it resumes.
- Introduce a dedicated MoveProtectiveStop command carrying venue, symbol,
  original entry and stop identities, the reviewed prior price, the proposed
  trigger and whether the immediate-trigger warning was visible for this
  click. Define the contract in the Go WebSocket types and regenerate the
  TypeScript contract. An unsupported engine rejects the action. Never retry
  it as a general order replacement.
- In one serialized engine operation, verify ownership, eligibility, coverage,
  prior price, price increment, direction and the current crossing before
  writing. A warning covers only that click on that stop at that price.
  Distinguish a changed prior price from a newly crossed trigger so the
  chart can refresh the correct feedback.
- Reuse the existing post-fill replacement, persistence and activation rules.
  Preserve the original protection until acceptance. Keep the configured
  execution policy, Limit Cushion, expiry and actual coverage. Leave an add's
  saved prices alone. Its first fill applies the tighter of the current and
  saved stops. An exit can cancel remaining opening quantity. Normal price
  evidence and share availability checks still apply.
- Show **Moving…** across panels for the same venue and stop. Ignore clicks
  during an unresolved move. Reconcile the acknowledgement and authoritative
  order update in either arrival order. Resume from the confirmed price.
  A quantity-only update refreshes the readout. A different confirmed price
  invalidates an old click and allows a new one on the same stop.
- Report a rejection with the reason and confirmed price. Keep an uncertain
  result visible and block further edits pending reconciliation. Never queue,
  retry or replay a click automatically.
- End the hold on modifier release, Escape, right-click, pointer cancellation,
  focus loss, binding or chart context change, a switch to another chart,
  stop activation or the end of the Position Cycle. Require a fresh press
  before another target, even if the same symbol reopens. Cancellation
  only discards unsent input.

## Testing Decisions

Use two existing test boundaries. A good test observes what the trader
sees, which command leaves the chart, what protection the engine confirms
and which orders reach a simulated broker. Avoid assertions about component
state, helper calls or internal event ordering.

### Browser with controlled order updates

Extend the real Chart Panel and order layout scenarios used for modifier
previews and shared Chart Risk Entry protection. Follow the multi-window
Global Risk settings tests for saved configuration and cross-window updates.

- Set, save, reload, export, import and clear the binding. Check old backups,
  duplicate combinations, an unaffected Deck Button and a second workspace.
- Exercise SELL and COVER across breakeven and the $1 tick boundary. Check the
  confirmed line, preview label, protected shares, shared indicator and
  warnings as the scale or market changes under a stationary pointer.
- Verify that the immediate-trigger warning applies only to the click and
  price that displayed it. After a newly crossed rejection, show the warning
  and wait for a fresh click. Moving the cursor must refresh the warning.
- Click twice during one hold with a delayed first response. The busy click
  sends nothing, including after confirmation. A deliberate later click
  sends one move from the new baseline. Reverse the acknowledgement and
  order update sequence. Exercise rejection, uncertainty and recovery.
- Exercise empty future space, active tools, cancellation, window changes,
  another chart editing the same stop and a position closed and reopened in
  the same symbol. Verify that no click switches targets or places a new order.
  Check that existing placement gestures, dragging and arrow edits still work.

### Engine order commands with simulated trades and fills

Extend the existing Chart Risk Entry scenarios for stale drag edits, committed
shares, partial fills while locked, shared SELL stops and shared short COVER
stops. Use their controlled clock, eligible trades and simulated broker.

- Exercise both directions, equivalent rounded prices, loosening, invalid
  increments, pending entries, partial fills, adds, partial exits and stale
  owners. Verify the confirmed trigger, quantity, execution terms and expiry.
  Include paused, expired, trailing, wrong-venue and already-triggered stops.
- Start with a $9.80 SELL stop and a $10.10 eligible trade. Preview $10.00.
  Move the trade to $10.00 before the engine handles the unwarned click.
  Expect rejection, the original $9.80 stop and no exit submission. Repeat
  with the warning visible and sufficient shares. A qualifying trade can
  activate exactly one exit. Mirror the sequence for COVER.
- Test missing trades, a crossing after acceptance, a stale prior stop price,
  a feed gap, locked trading and shares already committed to another exit.
  Verify that rejected edits cause no protective change or broker submission.
  Confirm that a permitted move leaves a conflicting add's plan unchanged
  until activation and that a first add fill retains any tighter protection.

## Out of Scope

- Creating missing protection, choosing among multiple stops, changing
  entry sizing or changing the risk budget.
- Standalone orders, trailing protection including its fixed fallback,
  late-fill exit children, triggered working limits and perpetuals.
- Keyboard-only actions, hotkey-then-click modes, candle offsets, a Deck
  Button or automatic trailing.
- Changing the existing drag, arrow-key, trading lock, price qualification,
  recovery or order placement rules.

## Further Notes

The approved 2026-12-16 plan shares this title. Ship the UI and engine
together. Clearing the binding or rolling back the UI leaves accepted
stop changes in the order journal. Triggering an exit does not guarantee
a fill. Use simulated orders and controlled data for verification.
