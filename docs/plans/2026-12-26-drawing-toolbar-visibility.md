# Restore the drawing toolbar on existing charts

Approved for implementation.

## Goal

Make **Drawings** reveal a usable floating toolbar on the existing 1m and 10s
charts in Main. Preserve panel settings, dock placement, Link Groups, and saved
drawings. The Daily and 5m charts in Earl's screenshot provide working controls.
The fix is scoped to toolbar placement and visibility.

## Current behavior

- The screenshot shows the 1m and 10s charts rendering with a symbol and a
  Drawings header button, while the floating toolbar is missing. Daily and 5m
  both show their toolbars. Earl reports that toggling Drawings did not help.
- Each chart saves `drawingToolsVisible` and `drawingRailPos` separately.
  Showing the toolbar again reuses the saved pixel position. Dragging clamps
  the position to the current chart size, but mounting and resizing can leave
  that position outside the panel's clipped body. The render condition uses
  symbol and visibility, with no timeframe check. Main's saved layout confirmed
  clipping: both toolbars were enabled, with vertical offsets of 471–472 px in
  a 464 px dock row, before accounting for the chart headers.
  [Chart panel](../../ui/src/chrome/panels/ChartPanel.tsx),
  [drawing toolbar](../../ui/src/chrome/panels/tv/TVDrawingRail.tsx),
  [panel frame](../../ui/src/chrome/PanelFrame.tsx)
- **Add Panel → Chart** creates a new panel ID with fresh settings. After a
  symbol is assigned, it starts with the default toolbar position. That makes
  Earl's replacement idea a useful comparison and a possible workaround.
  [Workspace shell](../../ui/src/chrome/AppShell.tsx)

## Reproduce and recover

1. Before replacing anything, export **Main → Settings → General → Layout →
   Download JSON**. Record the symbol, Link Group, timeframe, chart settings,
   indicators and dock placement of the 1m and 10s panels. The layout export
   retains panel settings but omits symbol selections. Keep it local.
   [Layout export](../../ui/src/chrome/backup.ts)
2. In a controlled demo workspace, recreate the four-chart layout and the two
   affected panels' toolbar settings from the export. Reassign the same test
   symbol to all four charts. Toggle **Drawings** and inspect the header's
   pressed state, the toolbar's presence in the DOM, and its rectangle against
   the chart host and clipped panel body. If it is present but clipped, enlarge
   the pane or remove only `drawingRailPos` in the copied fixture and check
   whether the toolbar becomes clickable. If it is absent or already in bounds,
   trace the visibility state, render condition, or covering element before
   choosing a fix.
3. Add one spare Chart in the copy while keeping both originals. Test the spare
   at 1m and 10s with the same symbol and pane dimensions. Switch one affected
   panel to 5m and one working panel to 1m to see whether the symptom follows
   the panel or timeframe. If the spare works and immediate recovery is needed,
   configure and verify one replacement in Main before closing its original.
   Recreate its dock placement and settings, then repeat for the other panel.
   If recovery goes wrong, restore Main from the saved layout and reassign the
   recorded symbols. The backup can also reproduce the original toolbar state.

## Fix if clipping is confirmed

1. In [TVDrawingRail.tsx](../../ui/src/chrome/panels/tv/TVDrawingRail.tsx),
   validate saved coordinates and fall back to the default for malformed
   values. Calculate the displayed position from the mounted chart and toolbar
   dimensions. Clamp saved and default placement at first show and when either
   size changes. Recheck after a hidden tab becomes visible. If the toolbar is
   wider than a supported pane, make the controls reachable inside that pane.
   Use the shared dialog for Clear drawings so it remains reachable when the
   toolbar is against the chart edge.
2. Treat clamping on resize as display-only so the original position can return
   when there is room. Keep saving position only on a completed drag. Preserve
   the chart's existing Drawings visibility toggle and per-panel settings in
   [ChartPanel.tsx](../../ui/src/chrome/panels/ChartPanel.tsx). Keep the existing
   layout format so saved and exported layouts recover on load without edits.
3. Document placement and resize behavior in the [UI guide](../../ui/README.md).
   Rollback can revert the UI change while retaining the same saved layout.

## Verification

- Start with a failing Chromium regression using the existing
  [chart layout fixture pattern](../../ui/e2e/chart-timeframes.spec.ts). Load
  an older layout with a saved toolbar position outside a short or narrow pane.
  Check actual bounds and click a non-destructive tool such as **Measure**. A
  toolbar can be present in the DOM while clipped by its parent.
- Verify **Drawings** off and on, divider and window resizing, reopening a tab,
  timeframe switches, and reopening or importing the saved layout. Verify that
  a valid dragged position is restored when space permits and resize alone
  does not save a new position. Check the neighboring Daily and 5m charts and
  confirm the imported layout retains its unrelated panels and settings.
  Extend [ChartPanel tests](../../ui/src/chrome/panels/ChartPanel.test.tsx)
  only where a targeted check adds coverage beyond the browser regression.
- Run the focused UI tests, Chromium regression, UI lint, typecheck, and build.
  After implementation, verify that the original Main charts can toggle the
  toolbar and use Measure at their normal sizes. Track hosted CI according to
  the [repository guide](../../AGENTS.md#validation).
