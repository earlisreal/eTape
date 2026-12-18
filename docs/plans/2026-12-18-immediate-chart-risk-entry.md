# Immediate Chart Risk Entry

Design confirmed on 2026-12-18.
The [specification](../../.scratch/immediate-chart-risk-entry/spec.md)
defines the interaction, pricing examples and order outcomes.

## Goal and scope

Let a trader press a hotkey or use a Deck Button, select a protective
stop on a linked U.S. stock chart and send one risk-sized limit on click.
The click authorizes the displayed side, price, protection and maximum
quantity. If that order is no longer valid, reject it immediately.

Keep existing two-point and [candle entries](../specs/2026-12-09-bar-based-chart-risk-entry.md),
ordinary limit hotkeys, perpetuals, broker capabilities and trading
sessions unchanged. No price chasing, market entry, new broker order type
or extra confirmation. This change adds no live testing requirement.

## Current behavior and design decisions

| Current code | Required change |
| --- | --- |
| [ChartRiskEntry](../../ui/src/chrome/panels/tv/ChartRiskEntry.tsx) submits two triggers, including for one-click candle selection. [Stock admission](../../engine/internal/exec/risk_entry.go) can leave the opening trigger waiting for a print. | Use an explicit immediate command that dispatches a limit or rejects. A synthetic crossed trigger could fire long after the click. |
| [Stock chart demand](../../engine/internal/feed/feed.go) requests tickers and bars. [Hotkeys](../../ui/src/chrome/exec/useHotkeys.ts) and [Deck demand](../../ui/src/chrome/PanelFrame.tsx) request depth for ordinary Book level limits. | All immediate presets need both sides of the book, even for dollar cushions and with no ladder or ticket open. |
| [The wire book](../../engine/internal/uihub/wsmsg/payloads.go) carries one timestamp. [Execution books](../../engine/internal/exec/trailing.go) track separate receipt ages. [Book pricing](../../engine/internal/exec/book_price.go) resolves depth without a general one-second rule. | Apply the new entry freshness rule in the engine and expose the evidence needed for hover. Scope the rule to this mode. |
| [Held activation](../../engine/internal/exec/held_lifecycle.go) can switch either risk leg to market in RTH and resolve Book level at activation. | Preserve the reviewed opening limit. Apply the optional market policy only to protection. |
| [Protective evidence](../../engine/internal/exec/protective_price.go) excludes zero-quantity stops. [Add handling](../../engine/internal/exec/risk_add.go) normally applies the proposed shared stop on first fill. | Monitor a pending opening for a breach before its first fill. An invalidated add needs separate accounting for late shares. |

## Implementation sequence

### 1. Define the immediate command and its pricing contract

- Add a dedicated `SubmitImmediateRiskEntry` command in the
  [execution core](../../engine/internal/exec/core.go) and a focused stock
  handler beside [risk_entry.go](../../engine/internal/exec/risk_entry.go).
  Define argument and projection types in [wsmsg](../../engine/internal/uihub/wsmsg/payloads.go).
  Validate and map them in [commands.go](../../engine/internal/uihub/commands.go)
  and [map.go](../../engine/internal/uihub/map.go). Reject an unsupported
  command without falling back to ordinary limit or triggered submission.
- Carry the venue, symbol, explicit BUY or SHORT side, expected session,
  protection owner for an add, reviewed quote, resolved depth when used,
  entry limit, Initial Stop Price, cushion recipes, budget mode and value,
  quantity ceiling, Protection Mode, exit policy and optional cancel
  duration. The engine resolves the account and verifies the reviewed
  calculation. Reject malformed, contradictory or nonfinite values.
- Share stock rounding, percentage-of-distance resolution, funding
  limits and [short capacity](../../engine/internal/exec/risk_short.go).
  Use the unadjusted Ask or Bid for the gap. Size Book level openings at
  the displayed resolved price. For protective depth, use the initial
  trigger estimate and retain the dynamic exit recipe. Keep the reviewed
  opening limit fixed through subsequent validations.
- Add matching cases to the [UI sizing code](../../ui/src/chrome/exec/riskEntry.ts)
  and Go tests. Include different units per leg, the $1 increment change,
  percentage rounding, fractional eligibility and the whole-share examples
  in the specification. Generate [TypeScript](../../ui/src/gen/wsmsg.ts)
  with `mingw32-make -C engine gen-ts` after changing Go types.

### 2. Supply a current market preview

- Acquire a scoped U.S. stock `book` lease through
  [DemandRegistry](../../ui/src/wire/DemandRegistry.ts) for the active
  chart using the preset. Reuse the existing ticker demand and account
  polling. Handle quota failure, cancellation, chart switches, reconnect
  and release without dropping other panels' subscriptions. Keep execution
  leases independent of chart lifetime after dispatch.
- Extend the read-only preview path in [query.go](../../engine/internal/uihub/query.go)
  and the core's serialized preview reader. Supply both prices, receipt
  ages, usable depth for the configured level, current coverage and the
  symbol's trusted eligible trade. Reuse the route and eligibility checks
  separately from rapid price updates. Do not run broker lookups per frame.
- Use [BookStore](../../ui/src/data/BookStore.ts) symbol revisions and
  eligible trade updates to invalidate the market preview. Coalesce reads,
  bound outstanding work and discard stale responses by context and revision.
  Expire unchanged data on time even when no new event arrives. Keep pointer
  and feed updates in the imperative chart controller. Repaint once per frame.
- Recheck both positive sides independently at dispatch, including the
  1,000 ms boundary, valid clocks, feed generation, coverage, loss and
  Bid ≤ Ask. Repeated side timestamps cannot refresh that side. Require a
  trusted same-symbol trade received within 2,000 ms. Keep the stricter
  book checks for corroborating protective prints separate.

### 3. Admit and dispatch one linked limit

- Reuse stock admission for PRE/RTH/POST, live acknowledgement, arming,
  fresh account and position state, open-order gates, fractional session,
  short eligibility and add ownership. Acquire required execution demand.
  Keep the execution loop responsive to trades, books and deadlines during
  slow checks such as broker short capacity. Finish admission on the
  serialized writer with the latest market, stop, owner, capacity, session
  and deadline. Release newly acquired leases on failure.
- Reject BUY if Ask exceeds the displayed limit or the stop is at or above
  Bid or the latest eligible trade. Mirror this for SHORT. A still-marketable
  reviewed limit stays unchanged. Recompute capacity with the reviewed
  quantity as a ceiling. Never wait for a future crossing or reprice on
  dispatch. Preserve the existing order owner's exit terms on an add.
- Use the existing [journal event](../../engine/internal/exec/events.go)
  and [state fold](../../engine/internal/exec/state.go) to persist the
  immediate opening, its stable client ID, dispatch intent and linked
  zero-quantity stop or existing stop reference before broker I/O. Record
  immediate mode explicitly. Bypass the waiting entry phases and use the
  existing child submission and reconciliation path for a DAY LIMIT.
  A failed append sends nothing. Never replay an uncertain submission.
- Keep the opening cancelable and reject price or quantity replacements
  in the engine, including generic replace paths. Leave filled protection
  manageable. Project the actual working limit, remaining shares, cancel
  state and protection through existing order updates.

### 4. Handle cancellation, breaches and late fills

- Persist an optional absolute cancel time from dispatch separately from
  the session deadline. Schedule it in `Core.Run` using the execution clock
  and the next-deadline pattern used by `protectionDeadline`. Keep one
  deadline across partial fills. Request cancellation only for a working
  remainder. If acceptance is pending, persist the request and let
  `recordHeldAcceptance` send it when possible. Coalesce concurrent manual,
  timeout, protection-loss and stop-driven requests.
- Reuse protective validation, including the existing 100 ms treatment of
  suspicious prints. Track the selected stop for each still-unfilled
  opening independently of the zero-share exit or current shared stop.
  A confirmed breach records the reason durably and requests cancellation
  even if the timer is disabled. Carry unresolved price evidence across a
  racing first fill. Never send a zero-share exit.
- In `syncRiskProtection`, ordinary partial fills grow coverage. After a
  confirmed breach, reserve and exit only newly uncovered fills, even
  after a rebound. Keep tracking an opening through cancellation. A
  timeout or manual cancellation alone leaves normal fill protection in
  force. A protection interruption also requests cancellation of remaining
  opening shares.
- For an add invalidated before its first fill, skip `applyRiskAddStops`
  for that add. Keep its late shares separate from normal shared coverage
  and retirement. Account for each reserved, filled and outstanding exit
  across the add and owner so a shared-stop crossing cannot double-sell
  or double-cover. An ordinary first fill still applies the tighter stop.
- Preserve existing reduction, position attribution, session and
  [trailing lifetime](../adr/0009-trailing-stop-position-and-engine-lifetime.md)
  checks. Reconcile pending submissions, cancellations and late fills on
  recovery. Keep ambiguous actions blocked, honor expired cancel deadlines
  for confirmed working remainder and never submit an opening again.
  Surface uncovered shares in [protection warnings](../../engine/internal/exec/protection_warnings.go)
  if the engine cannot safely submit an exit. Retain manual Resume where
  existing recovery requires it.

### 5. Add the preset and one-click chart interaction

- Extend [RiskEntryTemplate](../../ui/src/chrome/exec/actionTemplate.ts)
  with a distinct stock immediate variant. Keep its Auto direction
  independent of the existing cross-instrument Auto preset. In
  [Order Settings](../../ui/src/chrome/exec/OrderSettingsSection.tsx),
  implement the controls in the specification. Reuse Global Risk and
  preset budgets, independent cushions and all stock Protection Modes.
  Clearly label the one-click behavior and exit-only RTH market setting.
  Validate and normalize saved values, including disabled timeout, on
  load, [import](../../ui/src/chrome/backup.ts) and
  [cross-window sync](../../ui/src/chrome/exec/useOrderConfig.tsx).
- Route the hotkey and [Deck Button](../../ui/src/chrome/exec/fireTemplate.ts)
  through the active linked [Chart Panel](../../ui/src/chrome/panels/ChartPanel.tsx).
  Reuse the existing main-plot price mapping and Reference Candle lookup.
  Capture the preset and risk source at activation. Compute direction,
  wick or exact stop, entry reference, both limits, risk and shares in
  one preview. Show two price guides, a side label and bottom readout.
  Keep the protective execution price in the readout.
- In the chart risk controller, keep Auto invalid after a stationary
  reversal until pointer movement. Freeze the rendered proposal on
  primary press. Submit once on valid release, including with Auto-send
  disabled. Consume the click so no other tool acts on it. Clear unsent
  input on cancellation or context changes. Keep a locally invalid
  selection correctable. End the gesture on any attempted submission,
  suppress repeat sends and use the existing rejection and unknown-result
  handling.
- Update [order markers](../../ui/src/chrome/panels/tv/ChartOrderMarkers.tsx)
  and [their price model](../../ui/src/render/chart/orderMarkers.ts) to
  show a working limit with cancellation and no opening drag or arrow
  edit. Retain normal protective editing, filled-share risk warnings,
  pending cancellation and blocked recovery feedback.

## Verification

Use controlled market data and simulated orders. Verify externally visible
commands, working orders, fills and account coverage.

| Boundary | Cases and expected results |
| --- | --- |
| [Stock engine tests](../../engine/internal/exec/risk_entry_test.go) | Mirror longs and shorts across all cushion units, exact and shallow books, fractional and whole-share routes. Exercise PRE, RTH, POST, scheduled close and missing capacity. Verify one DAY limit, exit-only RTH market policy, session expiry and no deferred entry. |
| Data at dispatch | Test 1,000/1,001 ms per side and 2,000/2,001 ms per trade. Include stale one-sided updates, missing data, crossed or locked books, feed loss, changed owner, delays acquiring subscriptions or capacity, a newly touched stop and a quote moving inside or beyond the limit. Rejections send nothing and leave prior protection intact. |
| [Lifecycle](../../engine/internal/exec/held_lifecycle_test.go) | Advance a controlled clock before, at and after expiry, including before acknowledgement. Race partial fills, cancellation, breach, rebound, rejection, disconnection and restart. Verify single cancellation intent, no replay, preserved fills and no duplicate exits. Repeat with the timer disabled. |
| [Adds](../../engine/internal/exec/risk_add_test.go) | Exercise the specification's 500-share case, fill before breach, breach before fill, shared stop also crossed, tighter existing trail, partial reductions, late execution reports and broker position updates in either order. Check owner quantity, stop and total exit reservations after each event. |
| Wire and settings | Test decoding, unsupported command, snapshots and deltas, old journals, saved presets, hotkey export/import, Deck layout, unrelated panels, reset, both risk sources and two open workspaces. Existing orders and presets retain prior semantics. |
| [Browser fixture](../../ui/e2e/chart-order-layout/main.tsx) | Run the specification examples in the real chart with controlled book, trade, candle and order updates. Include no open ladder, a stationary pointer, both Auto directions on one candle, fixed direction, invalid clicks, stale responses, cancellation, double-click, lost focus, another venue and delayed results. Assert the exact command count, reviewed limits, preview updates and locked opening marker. |

During implementation run focused Go tests for `./internal/exec`,
`./internal/uihub/...` and affected feed wiring, plus `go test -race -short`
for those packages, vet, lint and `go build ./cmd/etape` from `engine`.
Run `mingw32-make -C engine gen-ts-check` from the root. From `ui` run
`npm ci`, the affected unit tests, `npm run lint`, `npm run typecheck`,
`npm run build`, `npm run e2e:chart-layout` and `npm run e2e:ticketless`.
Check Markdown links and `git diff --check`. Verify the full
[hosted workflow](../../.github/workflows/ci.yml) on the pushed main commit.

## Rollout and rollback

Update the [glossary](../../CONTEXT.md#order-entry), [UI guide](../../ui/README.md),
[chart controls](../../ui/src/chrome/panels/tv/README.md) and
[execution guide](../../engine/internal/exec/README.md) with the implemented
behavior. Ship the engine and UI together. Verify hotkey and Deck selection
on Simulator with no default binding or changes to existing presets.

Removing the preset prevents new attempts. It does not withdraw working
orders or remove protection. Before downgrading, reconcile all immediate
entries, cancellations, linked protection and late exits with the compatible
engine. Verify journal replay compatibility before opening that journal with
an older build. An older engine may ignore the cancel deadline or the
recorded breach.
