# Put Turnover beside Volume in stock chart legends

## Goal and scope

Free one line in U.S. stock Chart Panel legends by placing the selected bar’s
Turnover beside `Vol`. Apply this to Main, Monitoring, and custom stock
workspaces. The layout and checkbox use the existing Dollar Turnover readout
for all stock timeframes. [Dollar Turnover plan](2026-12-28-chart-bar-turnover.md)

## Legend and settings

- Below `Float`, show `Vol 24.1K` and `Turnover 82.6K` on the same line when
  they fit. On narrower charts, wrap the Turnover label and amount together
  onto the next line. Keep the eye, gear, and remove controls on `Vol`.
- Hiding Volume with the eye leaves the muted `Vol` label and its controls in
  place. Enabled Turnover remains beside it when space permits. Removing Volume
  places enabled Turnover directly below `Float`.
- Add **Show turnover** to **Volume → Settings → Style**. When Volume is
  absent, put the same checkbox in **Chart Settings**, including when Turnover
  is off. Off removes the readout and frees its space. **Ok** applies the
  draft, **Cancel** discards it, and **Defaults** in Volume settings restores
  the checkbox to on in the draft.
- Save the choice per chart across reloads, layout export and import, and
  Volume removal and re-addition. New charts and layouts saved before the
  checkbox existed start with Turnover on.

## Implementation

1. Add `showTurnover` to normalized Chart Settings. Resolve a missing or
   invalid value to on and preserve explicit off through the existing settings
   projection. The layout export and import already carry panel settings.
   [Chart Settings](../../ui/src/chrome/panels/tv/ChartSettingsDialog.tsx) ·
   [Layout export and import](../../ui/src/chrome/backup.ts)
2. Let both dialogs edit the same chart preference. Gate the Volume Style
   checkbox to stock charts editing `VOLUME`, and show the Chart Settings
   checkbox on stock charts only when that instance is absent. Use ChartPanel’s
   existing settings state and ref so indicator changes preserve the latest
   choice. Save simultaneous Volume style and Turnover edits in one panel
   settings patch.
   [Volume dialog](../../ui/src/chrome/panels/tv/IndicatorSettingsDialog.tsx) ·
   [ChartPanel](../../ui/src/chrome/panels/ChartPanel.tsx)
3. Replace the separate Turnover row with a wrapping group under `Float`.
   Constrain the group to the available plot width and keep the Turnover pair
   intact. Keep hover actions reachable at widths where they cause a wrap.
   Omit empty space when both readouts are absent. Keep Turnover passive so
   crosshair interaction continues through it. Use the existing imperative
   legend updates and refresh on re-enable so the current bar amount appears
   on a quiet chart. The selected bar still supplies compact amounts, `0` for
   confirmed no-trade bars, and `—` for missing amounts.
   [Legend](../../ui/src/chrome/panels/tv/TVLegend.tsx) ·
   [Bar selection](../../ui/src/chrome/panels/tv/legendView.ts)
4. Update the chart and dialog guides with the layout, checkbox locations, and
   saved behavior. [Chart renderer guide](../../ui/src/render/chart/README.md) ·
   [Chart integration guide](../../ui/src/chrome/panels/tv/README.md)

## Verification

- Cover default-on and explicit-off settings, both dialog paths, cancel and
  reset behavior, and saving the checkbox alongside a Volume style edit. Open a
  saved layout that predates the setting, then round-trip a layout with an
  explicit off chart beside an on chart. Verify that the other panels and
  settings survive. [Chart panel tests](../../ui/src/chrome/panels/ChartPanel.test.tsx) ·
  [Layout export tests](../../ui/src/chrome/backup.test.ts)
- In a controlled browser fixture, resize a stock chart across the wrap point.
  Check the readouts share a line at wide widths, the whole Turnover pair wraps
  within the plot at narrow widths, and the Volume controls remain clickable.
  Toggle the eye and remove and re-add Volume with Turnover on and off. Verify
  the checkbox’s fallback location and the absence of Turnover on a perpetual
  chart. [Chart resize fixture](../../ui/e2e/chart-timeframes.spec.ts) ·
  [Legend tests](../../ui/src/chrome/panels/tv/TVLegend.test.tsx)
- Check a forming bar, local and linked crosshairs, and return to the latest
  displayed bar after clearing the crosshair. Re-enable Turnover with the feed
  quiet and confirm the amount appears immediately. Run the focused UI tests,
  type and build checks, and repository validation.
  [Crosshair fixture](../../ui/e2e/crosshair-sync.spec.ts) ·
  [Repository validation](../../AGENTS.md#validation)

## Rollout and rollback

Ship with the UI update. Older layouts pick up the new placement and default
visibility when opened. The main layout risk is clipping when the price axis
widens or Volume controls appear, so exercise both conditions in the browser
fixture. Reverting the UI change restores Turnover to its separate line. The
earlier UI ignores the added layout preference.
