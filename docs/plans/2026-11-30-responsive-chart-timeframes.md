# Responsive chart timeframe selection

Approved and implemented on 2026-11-30.

## Goal and scope

Keep every timeframe reachable as a chart pane resizes. The chart header chooses its presentation independently for each pane. Both presentations use the existing timeframe selection and workspace save path.

## Chart behavior

- Show the full row of buttons while all nine fit. Switch the whole row to the existing dropdown as soon as any button would be partly clipped. Restore the row as soon as all nine fit again.
- The dropdown shows the active timeframe and offers `10s`, `1m`, `5m`, `15m`, `30m`, `60m`, `D`, `W`, and `M` in the same order as the buttons. A resize keeps the active timeframe. When the selector has keyboard focus during a switch, move focus to the dropdown or to the active button in the restored row.
- Keep the existing width rule for the **Indicators** and **Drawings** text labels. At very narrow widths, reserve enough space for the full dropdown. Show the other chart tools in their existing order as space allows. If more room is needed, shorten the chart's displayed symbol with an ellipsis while keeping the link-group and close controls reachable. Keep the current range of docked chart widths.

## Current behavior and implementation

1. The previous 360 px toolbar container query switched the timeframe row and the tool labels together. The timeframe row could clip at wider toolbar widths because the other controls used part of that space. In the production chart fixture, the row was clipped with the dropdown still hidden at a pane width of 533 px. At 240 px, only 21 px of the 51 px dropdown was visible. [Toolbar styles](../../ui/src/global.css), [chart header controls](../../ui/src/chrome/panels/tv/ChartHeaderControls.tsx), [chart fixture](../../ui/e2e/chart-order-layout/main.tsx)
2. Separate timeframe fit from the tool-label query. Compare the rendered row's intrinsic width, including button gaps, with the room left for it after the other controls and spacing. Follow the panel title's layout measurement pattern. Measure before paint and observe the available slot and intrinsic content so the picker responds to pane resize, symbol changes, browser zoom, and font changes. Keep the full row measurable while the dropdown is showing. Keep the width used for the decision independent of which picker is visible so repeated measurements settle at the boundary. [Responsive panel title](../../ui/src/chrome/PanelFrame.tsx), [chart header controls](../../ui/src/chrome/panels/tv/ChartHeaderControls.tsx)
3. Give the native dropdown enough width for its label and arrow. Fit whole toolbar buttons into the remaining room, and remove concealed controls from pointer and keyboard interaction. Transfer focus only when the previously focused control becomes hidden. Apply symbol ellipsis only to the chart header where needed to fit the picker. [Panel header](../../ui/src/chrome/PanelFrame.tsx), [chart header controls](../../ui/src/chrome/panels/tv/ChartHeaderControls.tsx)
4. Route both presentations through the existing chart timeframe handler. Document how resizing changes the selector in the UI guide. [Chart panel](../../ui/src/chrome/panels/ChartPanel.tsx), [UI guide](../../ui/README.md)

## Verification

- In Chromium with controlled chart data, resize a docked chart while keeping the window width fixed. Check both sides of the measured fit boundary, including a width where the old rule clipped a button. Assert against actual control bounds so a partly clipped button fails the check. Repeatedly cross the boundary and confirm that the selector settles correctly each time.
- At a wide width, verify all nine buttons. At a narrow width, verify that the dropdown is fully visible, holds all nine choices, and can select `D`. Widen the chart and verify that `D` is active. Reopen the test workspace and verify that it saved `D`. Check that the visible picker remains keyboard-accessible and that focus follows it across the switch.
- Shrink to the docked minimum and use a long displayed symbol. Verify that the dropdown, link-group button, and close button stay reachable, that visible chart tools fit in full, and that concealed tools are skipped by Tab. Use a second chart at a different width to verify that each picker responds to its own pane. Confirm the Indicators and Drawings labels still follow their existing width rule. [Dock resize pattern](../../ui/e2e/scanner-resize.spec.ts), [production chart fixture](../../ui/e2e/chart-order-layout/main.tsx)
- Run the focused chart header and chart panel tests, the Chromium scenario, lint, typecheck, the UI build, and `git diff --check`. Verify hosted CI for the implementation on `main`. [Chromium scenario](../../ui/e2e/chart-timeframes.spec.ts), [chart header tests](../../ui/src/chrome/panels/tv/ChartHeaderControls.test.tsx), [chart panel tests](../../ui/src/chrome/panels/ChartPanel.test.tsx)

## Rollout and rollback

Ship with the normal UI rollout. The presentation is derived from the current pane size on each load, and the selected interval continues to use the existing workspace setting. Reverting the UI change restores the fixed-width switch. The browser checks cover the two main risks, clipped controls and repeated switching at the fit boundary.
