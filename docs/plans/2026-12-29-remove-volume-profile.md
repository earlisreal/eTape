# Remove Volume Profile

Status: Implemented

## Goal

Retire the Visible Range Volume Profile Chart Indicator and eliminate its archive scans, polling, and rendering. Existing workspaces and layout backups should open with their other panels, indicators, and settings intact. Keep the ordinary Volume indicator, stock candle Turnover, tick recording, and one-second stock history recovery.

## Previous behavior

- An enabled profile on a visible live intraday chart waits for chart bars, then uses the viewport to issue `QueryVolumeProfile`. The profile controller coalesces selection changes for 50 ms and refreshes about once per second. The engine query can spend up to two seconds reading and calculating a result. Removing these calls eliminates the profile workload for affected charts. The reader's construction performs no disk I/O, so a faster application launch has not been established.
- The [archive reader](../../engine/internal/tickstore/archive_reader.go) also backs [one-second stock history](../../engine/internal/uihub/second_history.go), including candle turnover recovery. [ADR 0010](../adr/0010-reconstruct-one-second-stock-history.md) requires the tick archive for this recovery.
- [Chart indicator normalization](../../ui/src/render/chart/indicatorSeries.ts) filters by catalog membership before it checks whether settings changed. Dropping the catalog entry alone would hide the profile while leaving it in a current-version saved layout.

## Implementation

1. Strip saved indicator entries with `type: "VOLUME_PROFILE"` from Chart Panel settings when a supported workspace is loaded or imported. Share the cleanup between [workspace load](../../ui/src/chrome/workspace.ts) and [layout import](../../ui/src/chrome/backup.ts) so it applies before panel mount, including to charts in inactive tabs. Preserve indicator order and settings, panel IDs, dock layout, Link Groups, and workspace and indicator model versions. Imports and subsequent normal workspace saves and exports use the cleaned settings. Existing backup files remain usable with their original contents.
2. Remove the indicator catalog entry and its picker, settings, legend, controller, primitive, viewport selection helper, polling and session hooks, and profile-only palette values. Keep the ordinary Volume series and legend, Turnover, Visible Extrema, and chart viewport behavior. Replace the profile browser test with a [legacy-layout regression](../../ui/e2e/legacy-chart-indicators.spec.ts) and remove obsolete feature tests and test-runner entries.
3. Remove the `QueryVolumeProfile` router dispatch and concurrency slots, Go payloads, projection handler, and market-data profile calculator. Regenerate the TypeScript WebSocket contract from [payloads.go](../../engine/internal/uihub/wsmsg/payloads.go). Retain standard unknown-query handling. Keep Scanner Relative Volume and its independent calculation.
4. Remove the raw profile read and whole-exchange-date scan path. Rename the surviving archive reader and its engine wiring to describe their current use. Keep `ReadStockSeconds`, its report limits and timeouts, and the reader's shared owner coordination, committed bounds, sealed-segment validation, and retention behavior. Move limits and errors used by one-second recovery into tickstore before deleting the profile calculator. Keep existing capture formats and archive files. Retain recorder capacity coverage and exercise the surviving reader during rotation and pruning.
5. Update the [UI](../../ui/README.md), [engine](../../engine/README.md), and [tickstore](../../engine/internal/tickstore/README.md) guides and their affected subsystems. Remove the feature from Settings copy and the [glossary](../../CONTEXT.md). Record the retirement in the [original profile plan](2026-10-10-volume-profile-indicator.md) and label its [performance results](../performance.md#captured-volume-profile-2026-10-10-windows) as historical. Repair historical links to removed or renamed files.

## Verification

- Load a saved workspace and import a supported backup containing visible and hidden profiles, other styled indicators, a hidden or deliberately removed ordinary Volume indicator, and unrelated panels. Check that the profile cleanup removes only the retired entries and that save, reload, and export keep the cleaned layout. Cover both an active chart and an inactive dock tab.
- With controlled browser data, open a legacy live intraday chart, pan and zoom, and switch symbols and timeframes. Verify that Volume Profile is absent from the picker and legend and that the WebSocket sends zero `QueryVolumeProfile` requests. Check the regular Volume and Turnover legend behavior with known candle data.
- Exercise one-second recovery from active and sealed archives, including after recorder shutdown. Verify turnover, gap and partial-history behavior, cancellation, and shared read and maintenance coordination. Run focused Go tests and race checks for tickstore and UI hub, UI unit and browser tests, and the applicable install, lint, type, build, generated-contract, and documentation checks. Require full hosted CI success for the pushed implementation commit.

## Upgrade and rollback

Ship the engine and UI together. Relaunch eTape to load the updated UI in every workspace window. To roll back, run the previous engine and UI together. A pre-upgrade layout backup can restore the profile settings after the upgraded app saves a cleaned layout. The tick archive is shared by both versions.
