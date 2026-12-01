# Order book depth pricing

Status **Approved**

## Goal and scope

Let Earl select a price level from the live U.S. stock order book for Limit
hotkeys and Deck Buttons, eTape-held Stop-Limit and Limit-if-Touched orders,
Chart Risk Entry, and standalone Trailing Stops with Quote Offset. Use the
selected level when the order is about to send its Limit child. Chart Order
Gestures are included through their existing Action Templates.

This release prices U.S. stock Limit orders on the supported immediate and
eTape-held routes. Perpetuals, broker-native conditional orders, and the global
extended-hours Market conversion buffer are outside this feature.

## What Earl sets and sees

| Order path | Setting | When the price is resolved |
| --- | --- | --- |
| Limit hotkey or Deck Button | Bid or Ask, Level 1–60, optional signed dollar or percentage Quote Offset | On keypress or click |
| Held Stop-Limit or Limit-if-Touched | **Book level** in Limit Cushion | At activation after the existing stop or touched-price condition qualifies |
| Stock Chart Risk Entry | **Book level** in the entry and protection Limit Cushion selectors, independently per leg | At activation of each leg that sends a Limit order |
| Standalone Trailing Stop with Quote Offset | Existing Bid or Ask choice, Level 1–60, and existing Quote Offset | At the confirmed trail crossing |

Bid and Ask levels count from the best price. A Limit hotkey with `Bid 5` and
zero offset sends at the fifth bid. `Bid 5 − $0.02` with a $9.88 fifth bid sends
at $9.86. Held Stop-Limit, Limit-if-Touched, and Chart Risk Entry choose **Ask**
for BUY and COVER and **Bid** for SELL and SHORT. Their trigger stays at the
price chosen in the template or drawn on the chart. A depth-priced child has
one resolved limit price for that submission.

If the requested level is absent from a usable book, use the closest
available level on the selected side. A request for Bid 10 with six bids
uses Bid 6. Show the requested level, the level used, and the resolved price
in order feedback. Count book price levels and exclude display-only ladder rows.

### When the selected side is unavailable

- An immediate Limit hotkey or Deck Button reports that the price is
  unavailable. The user can press it again once the book is ready.
- A held opening order skips the activation with a visible reason. A skipped
  opening order requires a new user action before it can submit.
- An already-armed protective exit uses the fresh qualifying trigger trade
  as its fallback limit. If that trade is unavailable or has aged out, it
  uses the saved stop price. This applies to opted-in fixed and trailing
  protection, including late-fill coverage. Show the fallback in order
  feedback. A fallback limit can rest unfilled.

Apply the existing position, venue, session, tick-size, and routing checks to
the resulting order. Eligibility for a protective fallback follows the
existing exit role and confirmed reducing quantity. Use the opening policy
for an activation without that protection role or an available reducing
quantity. Actual RTH Market on Trigger takes precedence for stock Chart Risk
Entry when enabled. During extended-hours Limit activations, apply the leg's
chosen pricing mode.

### Chart Risk Entry sizing

Keep **$**, **% of price**, and **% of stop distance** in the existing stock
Limit Cushion selectors. Add **Book level** to those options and preserve
saved choices, including Auto presets opened on a perpetual chart.

For a depth-priced leg, use its drawn trigger as its price for the size
preview and arm-time calculation. For a leg using an existing cushion mode,
use its calculated execution limit. Apply the usual buying-power, position,
and fractional-share rules. The live book level is allowed to be worse than
the sizing price. Keep the approved quantity ceiling and recheck the actual
child price against the normal execution gates when it triggers.

Label the preview as an estimated loss at the sizing prices whenever a leg
uses depth. With a $10.00 entry, a $9.80 stop, a $100 budget, and both legs
using depth, the estimate is $100 for 500 shares when funding permits. A
$10.05 entry fill and $9.75 exit fill would produce a $150 loss before fees.

When adding to an existing Chart Risk Entry position, inherit the shared
stop's pricing mode and use its proposed trigger for sizing if the shared
stop uses depth. A first fill can tighten shared protection under the
existing add rules. Keep the shared stop's pricing mode when tightening or
moving a trail, and use its current confirmed position coverage at trigger.

## Implementation

1. **Settings and saved templates.** In [Action Templates](../../ui/src/chrome/exec/actionTemplate.ts),
   [Orders & hotkeys](../../ui/src/chrome/exec/OrderSettingsSection.tsx), and the
   [Trail Editor](../../ui/src/chrome/exec/TrailEditor.tsx), add the opt-in
   level fields and validate integer levels from 1 through 60. Interpret an
   omitted setting as the template's existing pricing behavior. Verify
   backup import and export, linked window targeting, and previews for Auto
   presets on stock and perpetual charts.
2. **Execution book.** Extend the verified [market-data path](../../engine/internal/md/execution.go)
   to carry ordered bid and ask levels to execution. Subscribe through the
   existing quota-aware demand system for a depth-enabled hotkey target and
   each relevant held order. Share coverage with the DOM and other consumers
   and release it when the owner goes away. Require an acknowledged current
   subscription and a usable side from the current feed generation. Invalidate
   on disconnect, coverage loss, or a known delayed or invalid delivery.
   Follow the existing Quote Offset continuity rule for a quiet book on a
   healthy subscription. Use side clocks where OpenD provides them and keep
   first snapshots from a previous subscription out of execution. Surface
   warming or unavailable coverage and preserve the existing protective
   arming requirements.
   [OpenD feed](../../engine/internal/feed/opend/opendfeed.go) · [Held demand](../../engine/cmd/etape/main.go)
3. **Immediate and held order routing.** Use one engine-side depth resolver
   for a Limit hotkey, Deck Button, and held-order activation. Carry the
   requested level and offset through the immediate submit path so the
   engine can use the resolved price for price-dependent sizing and gate
   checks. Use one book snapshot for the whole decision. Preserve the Action
   Template's sizing rules and resolve depth independently of the UI's
   cached Bid and Ask. For held orders, use the existing trigger evaluation
   and resolve the limit once after the trigger qualifies. Preserve the price
   and reason in the activation record before broker dispatch so retry and
   recovery use the same child price. Use the current idempotent child
   identity and replay rules. Apply the existing price normalization for the
   venue.
   [Hotkey template resolver](../../ui/src/chrome/exec/resolveTemplate.ts) ·
   [Held activation](../../engine/internal/exec/held_lifecycle.go) ·
   [Trailing Stops](../../engine/internal/exec/trailing.go)
4. **Chart Risk Entry and protection.** Carry the per-leg pricing mode through
   preview, admission, trigger edits, shared stops, late fills, and recovery.
   Use the existing phase checks when a trigger edit races activation. Keep
   protective trigger validation and fallback pricing independent, so an
   ineligible print cannot become a price merely because the book is missing.
   Display each leg's mode and distinguish an estimated sizing price from a
   submitted limit in the chart and order state.
   [Sizing](../../ui/src/chrome/exec/riskEntry.ts) ·
   [Chart preview](../../ui/src/chrome/panels/tv/ChartRiskEntry.tsx) ·
   [Risk admission](../../engine/internal/exec/risk_entry.go) ·
   [Adds](../../engine/internal/exec/risk_add.go) ·
   [Protective price evidence](../../engine/internal/exec/protective_price.go)
5. **Contracts and guides.** Own command and order payload changes in
   [Go WebSocket types](../../engine/internal/uihub/wsmsg/payloads.go) and
   regenerate the [TypeScript contract](../../ui/src/gen/wsmsg.ts). Update the
   [user guide](../../README.md), [execution guide](../../engine/internal/exec/README.md),
   and [order-entry glossary](../../CONTEXT.md#order-entry) with the shipped
   settings, sizing estimates, and unavailable-book behavior.

## Acceptance and validation

- Use controlled book updates for Bid 5, Ask 10, an exact and a shallow book,
  irregular price spacing, $ and % offsets, empty sides, invalid prices,
  and a quote replaced during order preparation. Verify the user sees which
  level or fallback priced the actual child.
- Exercise both linked windows with different symbols, with and without a
  DOM ladder. Check shared subscriptions, a cold symbol, quota shortage,
  reconnect, a late frame from an old subscription, feed gaps, and replay
  of an already-resolved child.
- Test chart-selected and template-selected triggers, fixed and trailing
  protection, partial and late fills, same-side adds, both stock directions
  where supported, mixed cushion modes, existing saved workspaces, and
  regular-hours Market precedence. Verify that an opening order skipped for
  missing depth does not fire later and that a confirmed protective exit
  dispatches its fallback at the proper reducing size.
- Exercise the flow in the Simulator with controlled book data. Run focused
  engine and UI tests, race tests for subscription and activation lifecycle,
  `gen-ts-check`, lint, type, and build checks from the
  [Windows checklist](../../README.md#ci-equivalent-validation-on-windows),
  and full hosted CI on the pushed implementation commit.

## Rollout and rollback

Ship matching UI and engine builds. Depth pricing is opt-in and current
saved templates continue to load. Before downgrading the engine, resolve
armed depth-priced entries and working children, and review coverage for any
open positions protected by a depth-priced stop.
