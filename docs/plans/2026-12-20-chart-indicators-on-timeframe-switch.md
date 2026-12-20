# Restore chart indicators after a timeframe change

Approved for implementation.

## Expected chart behavior

When Earl switches from **1m** to **5m**, show the 5m candles and Volume as soon
as they are available. Use the existing legend dashes while each indicator
loads. Then plot its 5m history and update its legend, even if no new trade or
candle arrives. Apply the same behavior to other intervals and to symbol
changes, where the same loading sequence can display values from the old symbol.

Keep each chart's indicator list, periods, styles, visibility and collapsed
panes. Use the existing VWAP, EMA, SMA and MACD calculations for the selected
candles. A series with insufficient eligible history stays blank until it has a
value. Volume follows the candles and Volume Profile follows its captured-print
query. [Chart renderer guide](../../ui/src/render/chart/README.md)

## Reproduction and cause

- In headless Chromium against the existing production bundle and a synthetic
  WebSocket feed, the 1m chart displayed VWAP, EMA 9 and MACD. Clicking **5m**
  loaded its candles and turned all three indicator readouts into dashes.
  The browser sent two subscriptions per indicator, received their ready
  events and made one 5m history request with zero indicator series keys.
- In the same fixture, a linked chart switched correctly from SNDK to NVDA
  when NVDA's indicator history was ready first. When NVDA's candles became
  ready first, they displayed alongside SNDK's indicator values. The old values
  stayed after the NVDA indicator-ready events arrived.
- The timeframe handler resets and subscribes through both `setTimeframe`
  and `setSymbol`. The immediate candles request omits indicator keys while
  the reset is pending, and the switch registers no follow-up indicator loads.
  On a symbol switch, the candle request can read the reused instance keys
  while they still hold the old symbol's points. The hub stores indicator
  history and sends a ready event, so the browser needs to pull that history
  for the right subscription. [Chart panel](../../ui/src/chrome/panels/ChartPanel.tsx),
  [chart controller](../../ui/src/render/chart/ChartController.ts),
  [engine hub](../../engine/internal/uihub/hub.go)

## Implementation

1. **Reset once per chart change.** Have the chart panel and controller apply
   the target symbol and timeframe together. Clear old indicator points and
   plots once and keep the existing chart canvas. Treat repeated events for an
   already loaded selection as no-ops. Load timeframe candles immediately for
   an already prepared symbol. Use the existing `chart-ready` event for symbol
   preparation, including a timeframe click while a new symbol is opening.
   Preserve the current Live View behavior on a selection change and the user's
   viewport when indicator history arrives or the socket reconnects.
   [Chart panel](../../ui/src/chrome/panels/ChartPanel.tsx),
   [chart controller](../../ui/src/render/chart/ChartController.ts)
2. **Identify each active engine subscription.** Use a fresh runtime instance ID
   for a changed symbol, timeframe, calculation input or socket. Keep the saved
   indicator IDs and use the existing wire fields. Register each runtime series
   key before subscribing, and map it to the chart's own series, including
   MACD's line, signal and histogram. Accept live points only for active keys.
   Retire the old keys and their data on a change, removal or panel close.
   Release each retired engine subscription on its open socket, and rely on
   connection cleanup when that socket closes. Style, visibility and pane
   changes continue to update the existing series in place.
   [Series definitions](../../ui/src/render/chart/indicatorSeries.ts),
   [indicator store](../../ui/src/data/IndicatorStore.ts),
   [message routing](../../ui/src/data/registry.ts),
   [wire conventions](../../ui/src/wire/contract.ts)
3. **Load and apply current history.** Once both the target candle window and
   an active indicator's `indicator-ready` have arrived, fetch all of that
   indicator's series for the loaded candle range with `QueryChartWindow` and
   `skipBars`. Either event can arrive first. If the window opens empty, the
   first target candle can start the pending load. Apply the response only to
   the active chart selection and subscription, preserving newer live values
   for overlapping timestamps. Use the existing bounded retry and reconnect
   paths. Keep history and streaming updates in the imperative store and
   controller. Document this lifecycle in the renderer guide.
   [Chart panel](../../ui/src/chrome/panels/ChartPanel.tsx),
   [indicator store](../../ui/src/data/IndicatorStore.ts),
   [chart renderer guide](../../ui/src/render/chart/README.md)

## Verification

- Drive **1m → 5m → 1m** through the chart controls in Chromium with deliberately
  different values on overlapping timestamps. Delay the target indicator
  history, assert that candles and Volume arrive first, then verify plotted
  history and numeric legend values on multiple candles before sending any live
  bar or indicator updates. Include all three MACD series and verify a forming
  candle update afterward. Repeat the delayed SNDK → NVDA case and assert that
  only NVDA's indicator values appear alongside its candles.
  [Live indicator browser tests](../../ui/e2e/live-indicators.spec.ts),
  [timeframe controls browser test](../../ui/e2e/chart-timeframes.spec.ts)
- Exercise both readiness orders, an initially empty candle window, rapid
  **1m → 5m → 1m** with delayed replies and points from retired subscriptions,
  and a repeated `chart-ready`. Cover parameter edits, reconnect, and panel
  close with a request still in flight. Check a saved layout created before the
  change with custom styles, a hidden indicator, a collapsed MACD pane and a
  second chart. Switch and reopen it to verify its indicators and layout.
  [Chart panel tests](../../ui/src/chrome/panels/ChartPanel.test.tsx),
  [controller tests](../../ui/src/render/chart/ChartController.test.ts),
  [indicator store tests](../../ui/src/data/IndicatorStore.test.ts)
- Run the focused tests, controlled Chromium cases, UI lint, typecheck and
  production build. The existing Go tests for seeded 5m VWAP, MACD keys and the
  hub's indicator-ready and indicator-only query behavior passed during
  investigation. Verify hosted CI for the implemented commit on `main`.
  [Engine indicator tests](../../engine/internal/md/indicator_test.go),
  [hub tests](../../engine/internal/uihub/hub_test.go),
  [repository validation](../../AGENTS.md#validation)

## Rollout and rollback

Ship in the regular release. The fix uses the current workspace schema and
wire fields, so reverting the implementation restores the previous UI behavior
without a layout conversion. Watch for unreleased subscriptions after repeated
switches and for candle or viewport movement when studies load. The browser
and lifecycle tests cover both risks before shipping.
