# Size Immediate Chart Risk Entry from the last eligible trade

Approved for implementation on 2026-12-19.
[Immediate Chart Risk Entry specification](../../.scratch/immediate-chart-risk-entry/spec.md)

## Scope

Apply the sizing rule to new U.S. stock Immediate Chart Risk Entries from a
hotkey or Deck Button. Cover long and short entries, exact price and candle
selection, and same-side adds using the proposed shared stop.

## Share calculation and order prices

Today the chart and engine divide the risk budget by the adverse difference
between the two execution limits. The immediate market preview supplies the
trusted Last-Eligible Price for the selected symbol.
[Chart sizing](../../ui/src/chrome/exec/riskEntry.ts),
[engine admission](../../engine/internal/exec/risk_entry.go),
[market preview](../../engine/internal/exec/immediate_risk.go),
[glossary](../../CONTEXT.md#market-tape)

Use the Last-Eligible Price minus the Initial Stop Price for a long. Use the
Initial Stop Price minus the Last-Eligible Price for a short. Divide the risk
budget by that distance and apply the existing share precision, funding and
venue capacity rules. Reject a nonpositive distance or a quantity that rounds
to zero. For a long, reserve funds using the reviewed entry limit. For a
short, apply the venue's existing short capacity and valuation checks.

Set the entry limit from Ask for BUY and Bid for SHORT, with the configured
entry cushion or resolved Book level. Resolve percentage-of-stop-distance
cushions from the unadjusted quote and Initial Stop Price. Use the configured
protective pricing and Protection Mode for confirmed fills. For an add, use
the proposed shared stop for sizing and the protection owner's exit terms.

## Review and dispatch

While hovering, show the Last-Eligible Price used for sizing, the share count,
the estimated loss from that trade price to the selected stop, and the risk
budget. Show the entry limit, selected stop and protective execution terms.
Also show the estimated loss at the entry and protective limits. Highlight
when that estimate exceeds the budget and allow the one-click entry when its
existing admission checks pass.

For a protective exit priced only at trigger, including Book level or active
regular-hours market protection, show an estimate from the reviewed entry
limit to the selected stop. Label it as the estimate at the stop and show the
configured exit method.

Primary press captures the reviewed order terms and maximum share count. At
final admission, after any asynchronous eligibility or capacity checks, the
engine sizes again using its latest fresh Last-Eligible Price and current
funding and capacity. The reviewed share count is the ceiling. Apply the
existing 2,000 ms trade and 1,000 ms per-book-side freshness checks, and reject
a touched stop or an entry limit that is no longer marketable. Submit the
exact reviewed entry limit. After fills, use the actual average fill and
estimated protective execution for the existing stop-marker risk warning.

### Whole-share example

With Bid $10.00, Ask $10.02, Last-Eligible Price $10.01, a $100 budget, a $0.03
entry cushion and a $0.02 protection cushion, each direction sizes to 909
shares given sufficient funding and capacity.

| Side | Selected stop | Entry limit | Protective limit | Est. loss at last and stop | Est. loss at limits |
| --- | ---: | ---: | ---: | ---: | ---: |
| BUY | $9.90 | $10.05 | $9.88 | $99.99 | $154.53 |
| SHORT | $10.12 | $9.97 | $10.14 | $99.99 | $154.53 |

If a new $10.03 trade arrives before the BUY dispatch and the book still
permits the reviewed limit, reduce the order to at most 769 shares. A new
$10.00 trade would leave the reviewed ceiling at 909 shares.

## Implementation

1. Pass Last-Eligible Price as the sizing price and the reviewed limit as the
   funding price. Update the hover readout when the market preview changes.
   [Chart controller](../../ui/src/chrome/panels/tv/ChartRiskEntry.tsx),
   [sizing helper](../../ui/src/chrome/exec/riskEntry.ts)
2. Use the validated immediate market snapshot in stock admission. Apply the
   distance to the shared sizing path and the asynchronous remote short path.
   Use the command's `MaxQty` as the ceiling and the reviewed limit for order
   submission and capacity checks.
   [Immediate admission](../../engine/internal/exec/immediate_risk.go),
   [stock admission](../../engine/internal/exec/risk_entry.go),
   [shared sizing](../../engine/internal/exec/risk_short.go)
3. Document the implemented rule and examples in the specification, glossary
   and guides. [Glossary](../../CONTEXT.md#order-entry),
   [UI guide](../../ui/README.md),
   [chart guide](../../ui/src/chrome/panels/tv/README.md#immediate-chart-risk-entry)
   and [execution guide](../../engine/internal/exec/README.md#existing-execution-lifecycle)

## Verification and rollout

- Extend the engine and browser fixtures with the long and short examples.
  Change only the eligible trade while hovering, and
  again after the reviewed share count is captured. Verify the reviewed limit,
  the reduced quantity when the gap grows, and the ceiling when it narrows.
  [Engine fixtures](../../engine/internal/exec/immediate_risk_test.go),
  [browser chart fixture](../../ui/e2e/chart-order-layout.mjs)
- Cover whole and fractional longs, simulated and remote shorts, funding
  caps, adds, percentage and Book level pricing, and fixed and variable exit
  estimates. Verify the warning and successful click in the $154.53 example.
  Check a missing or stale eligible trade, a touched stop and a zero-rounded
  quantity. Run regression coverage for triggered and perpetual Chart Risk
  Entry callers of the shared sizing code.
- Use controlled market data and simulated orders. Run focused Go and UI
  tests, the execution race suite, the chart layout browser suite, and
  applicable install, build, type and lint checks. Verify hosted CI for the
  implementation. [CI workflow](../../.github/workflows/ci.yml)
- Ship the engine and UI together. To roll back, revert both sizing paths
  together for new entries. Manage working orders through the usual fill,
  cancellation and protection flows.
