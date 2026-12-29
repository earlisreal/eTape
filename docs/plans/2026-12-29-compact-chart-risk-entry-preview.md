# Compact stock Chart Risk Entry preview

## Goal and scope

Make the two-point U.S. stock Chart Risk Entry preview readable at a glance.
Apply the compact readout while drawing and editing a draft, including with
Auto-send enabled. Use the existing trigger prices, sizing result, status area,
and submission path.

## Current behavior

The text beside the drawing arrow repeats the Global Risk budget and may add
rows for sizing prices, Book levels, Limit Cushions, and market execution. The
Order Price Pills already display the selected trigger prices and provide
execution details on hover. The bottom status area shows blockers and
immediately crossed triggers. [Chart Risk Entry overlay](../../ui/src/chrome/panels/tv/ChartRiskEntry.tsx)

Stock sizing rounds the quantity within the selected budget and available
funding. When regular-hours market execution is enabled, the engine uses the
session at activation to choose market or limit execution. [Stock sizing](../../ui/src/chrome/exec/riskEntry.ts) ·
[Held order activation](../../engine/internal/exec/held_lifecycle.go)

## Approved design

- Once both prices produce a valid size, show **Long · 2,325 shares · Est. risk $10.00**
  beside the arrow. Include the side for both fixed-direction and Auto presets.
  Use the current share formatting and the quantity reviewed for submission.
- Show the active budget only as an over-budget cue if the estimate exceeds it
  by more than half a cent, consistent with the existing loss warning.
  [Existing budget warning](../../ui/src/chrome/panels/tv/ChartRiskEntry.tsx)
- Append **RTH market** when either leg is configured for market execution in
  regular hours. On an add, use the shared stop's execution policy for protection.
- For an add, show **Long +400 shares · Est. risk $100.00** and
  **500 total if filled**. Include **Stop 9.500 → 9.800 on first fill** when
  the add proposes a shared stop move.
- When sizing is blocked, omit the empty quantity and estimate and show the
  reason in the existing bottom status area. Keep **BUY WILL TRIGGER NOW**,
  **SHORT WILL TRIGGER NOW**, and submission status visible when applicable.

### Price details during manual review

Hover the existing Order Price Pill for each leg after selecting both prices.
For the example setup, the tooltips show the following execution policy.

| Price pill | Execution details |
| --- | --- |
| Entry `0.5324` | Market in regular hours. Book level 10 outside regular hours. |
| Stop `0.5281` | Market in regular hours. Book level 8 outside regular hours. |

Label a sizing price or calculated execution limit when it differs from the
trigger. A Book level uses the book at activation, so label the preview's
price as a sizing price when shown. For a market-enabled leg, explain that
slippage can exceed the estimate. Include the existing custody, expiry, and
keyboard hints. Auto-send uses the compact readout during selection and submits
on completion through the existing gesture.

## Implementation

1. In the two-point stock paint path, render the summary and its conditional
   cues from the existing size, selected side, and shared protection. Keep the
   summary passive and bounded to the price pane, with wrapping on narrow
   charts. Reuse the existing imperative paint cycle for pointer, price, and
   size updates. [Chart Risk Entry overlay](../../ui/src/chrome/panels/tv/ChartRiskEntry.tsx)
2. Update the per-leg Order Price Pill tooltips from the same sizing result and
   execution policy. Expose their text in the button's accessible description.
   Match any execution wording in the moving price preview to the same policy.
   [Chart Risk Entry overlay](../../ui/src/chrome/panels/tv/ChartRiskEntry.tsx)
3. Update the stock readout, Limit Cushion, and add descriptions in the UI
   guide and the chart overlay guide. [UI guide](../../ui/README.md) ·
   [Chart overlay guide](../../ui/src/chrome/panels/tv/README.md)

## Verification

- Update existing component assertions for Long and Short, whole and
  fractional shares, Global Risk, mixed Book level and calculated limits,
  market policy by leg, both shared-stop outcomes, and blocked or
  immediately crossed setups. Run the existing Candle, Stock Immediate,
  and perpetual cases in the same suite. [Chart Risk Entry tests](../../ui/src/chrome/panels/tv/ChartRiskEntry.test.tsx)
- Run `npm run e2e:chart-layout` from `ui/`. Exercise the summary during drag
  and manual review on light, dark, and narrow charts. Check the Book level
  and market policy on each price pill, the position-add readout, and that the
  pills still support drag and keyboard edits. Verify Auto-send and manual
  submission in the controlled fixture. [Browser fixture](../../ui/e2e/chart-order-layout.mjs) ·
  [Browser test guide](../../ui/e2e/README.md)
- Run the applicable UI lint and build checks and follow the repository
  validation and main CI workflow when implementing.
  [Repository validation](../../AGENTS.md#validation)

## Rollout and rollback

Ship with the UI update. Exercise small charts with close trigger prices to
catch readout wrapping and tooltip clipping. Revert the UI and guide changes
together to restore the previous presentation.
