# End-to-End Tests

Run `npm run build` and then `node e2e/rth-performance.mjs` from `ui/`
to measure regular-hours performance with three workspaces and a local
synthetic WebSocket feed. Each scenario runs three times for 60 seconds.
The script reports JSON lines per window, drives the crosshair, pan, zoom
and click, and measures how long every chart takes to show the final test
candle. It also reconnects a workspace and verifies recovery from a fresh
history snapshot.
Use `--dist path/to/build` for a baseline bundle, `--scenario steady`
or `--seconds 8 --repeats 1` for a shorter run, and `--hud` to measure
with the performance overlay active. `--history-scale` and `--size-scale`
vary history depth and shares per print independently of the feed rate.
Use `--headed` to run Chromium with visible windows. In that mode, keep
all windows visible and interpret the reported quiet cadence for each one.
The default headless run measures Chromium's callback cadence.

`settings-redesign.spec.ts` covers the data-settings save/reopen path against
the demo engine. `serve.mjs` creates a temporary config so Settings tests do
not write the user's `~/.eTape/config.toml`.

`scanner-resize.spec.ts` drags the Chart/Scanner divider while deterministic
Scanner updates arrive, with Scanner Sync off and on. It checks movement in
both directions, chart symbol reassignment during the drag, and preservation
of the chosen width after more updates and a reload. Run with the independent
panel checks: `npx playwright test e2e/scanner-resize.spec.ts e2e/scanner-multipanel.spec.ts`.

`alert-navigation.spec.ts` injects synthetic alerts into the isolated demo
transport. It checks required panel colors, keyboard symbol activation, real
cross-window Link Group delivery, live panel color changes, and source fallback
after the other window closes. Narrow light/dark screenshots are retained in
the test output. Run on a spare port: `npx playwright test e2e/alert-navigation.spec.ts`.

Venue environment checks use intercepted demo status frames to verify LIVE
badges in the Top Bar, Account, and Order Ticket Panel Headers. They cover long
venue IDs, light/dark themes, narrow windows, and cross-window metadata updates;
the engine remains sim-only. Run with ticketless coverage on a spare port:
`npx playwright test e2e/ticketless-hotkeys.spec.ts e2e/venue-environment.spec.ts`.
Screenshots are retained in the test output directory.

Account scenarios cover compact columns and protection warning status frames.
Verified warnings remain visible across Account tabs, failed verification shows
unverified text, and a resolved exposure removes the warning. These fixtures use
the isolated demo server and intercepted WebSocket frames.
Sub-dollar fixtures cover price cells in all five Account tables at normal
and minimum column widths, assert that four-digit text fits, and retain
two-decimal total P&L. Screenshots are saved with the test output.

The chart layout regression verifies compact side-colored axis chips, hover
retention, separate BUY/SELL groups, same-side choosers and nearby-price spacing.
It also samples every browser frame of a fixed sub-dollar 5-minute chart with
Volume in light/dark themes, both idle and streaming, to catch price-axis width
feedback that shifts candles sideways faster than a screen recording captures.
Risk setup covers native tooltips without risk amounts, theme colors, axis
dragging, Enter submission and draft cancellation in light/dark and narrow
multi-pane charts. The candle-entry scenario exercises both preset hotkeys,
stationary hover on a forming candle, and click-to-arm in the production chart.
Candle-based and Immediate previews check the direction badge beside the stop
in the bottom readout, including an unresolved Auto preview, loss warnings and
the badge and price on a narrow chart. Screenshots are saved in `.report/`.

Price-label priority checks sample actual browser pixels where a resting order
pill overlaps the timer, native crosshair and colored preview. They cover hover,
keyboard focus, plot-line drag/cancel, matching graphic/control bounds and native
price-scale gestures outside controls. Risk previews stay at the candidate price
while resting pills retain their collision spacing. The fixture uses the same
free-moving crosshair mode as production and simulated order commands only.

Crosshair Sync's browser scenario opens two same-origin Trading workspaces and checks cursor delivery over candles, rendering in blank future space on a differently panned receiver, and clearing when the pointer leaves. ChartPanel tests cover toggle persistence and verify that receiver callbacks are not republished.

Playwright scenarios exercise the browser against controlled engine/demo state. Inputs: fixtures and built services; outputs: behavioral assertions/screenshots. Avoid live venues and nondeterministic external feeds. Run: `npm run e2e`. The chart-order layout regression uses fixed bars and sim-only order commands: `npm run e2e:chart-layout`. It tests both the order components with a real Lightweight Charts instance and production `PanelFrame` / `ChartPanel` inside the actual clipped panel body. It checks cursor-price alignment, viewport stability, time-axis visibility, LIMIT and STOP_LIMIT overlays, and cancel outcomes without a broker or engine connection. Sim E2E scenarios cover engine-held STOP_LIMIT custody and LIT activation into a single child LIMIT, including child cancellation and fill. Feed outage/reconnect and exact session-deadline behavior remain deterministic engine tests because the in-process demo feed has no outage control and the E2E engine uses the host clock. The isolated ticketless cross-window scenario uses the deterministic sim-only harness: `npm run e2e:ticketless`.

`volume-profile.spec.ts` intercepts the existing sim/demo server's transport with fixed chart bars, captured-profile DTOs and a live-mode UI fixture; no real archive or broker is accessed. It exercises production ChartPanel, placement settings, passive wheel zoom, range-wide Partial legend, subscription bypass, daily unavailability and demo unavailability. The live-mode onboarding dialog is dismissed locally. Run on a spare port: `$env:ETAPE_UIHUB_PORT='18687'; npx playwright test e2e/volume-profile.spec.ts`. A screenshot is retained under the test's output directory.
