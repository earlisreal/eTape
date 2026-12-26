# Use consistent precision for stock chart prices

Implemented on 2026-12-26.

## Expected behavior

On a U.S. stock Chart Panel, choose precision from each displayed price. The
main price-axis ticks and the Native Crosshair Price Label can show `0.9500`
and `1.050` on the same chart, regardless of the latest bar’s close. Use four
decimals for positive prices below $1 and three at $1 and above.

- Match the axis and cursor in Crosshair Sync over candles and in future space,
  the native after-hours `Post` tag, and the last-price tag with the Bar Close
  Timer on or off.
- Match the OHLC and EMA/SMA/VWAP legend values, Visible Extrema, and the
  Volume Profile POC, VAH, and VAL in both the legend and chart guides.
- Match **Copy price** to the cursor in both the menu text and the copied value.
- Match stock prices shown in Order Price Pills, the snapped order-drag
  cursor, Preview Price Labels, tooltips, and Chart Risk Entry and conditional
  order readouts. This includes stock trigger, limit, and Last-Eligible Price
  text in those readouts.

Choose precision before rounding and display trailing zeros, as with
[sub-dollar table prices](2026-10-16-sub-dollar-table-prices.md). Keep zero at
three decimals.

| Price | Display |
| --- | --- |
| `0` | `0.000` |
| `0.0001` | `0.0001` |
| `0.5` | `0.5000` |
| `0.9999` | `0.9999` |
| `0.99996` | `1.0000` |
| `1` | `1.000` |
| `1.25` | `1.250` |
| `1.2567` | `1.257` |

## Scope and non-goals

Keep current grid spacing, autoscale, and vertical zoom behavior. If adjacent
ticks round to the same three-decimal label at tight zoom, show the label once
and keep every grid line. The cursor still shows its price at every position.
During a working-order drag, keep the existing snapped cursor and temporary
native formatter behavior, then restore ordinary formatting on release or
cancel. Use the new precision on the displayed stock prices during the drag.

Preserve perpetual formatting, MACD and other separate indicator pane values,
drawing ruler measurements, percentages, volumes, quantities, and dollar
amounts such as risk and P&L. Stock price-alert chips and menu text already
match the display rule. Keep exact alert input, editing, and saved targets as
they are. Keep raw market prices, Volume Profile row prices and positions,
order tick sizes, price snapping, sizing, submitted values, and saved layouts
independent of the display strings.

## Current code

- [ChartController](../../ui/src/render/chart/ChartController.ts) sets a single
  native `precision` and `minMove` using the latest valid bar close. The main
  series uses three decimals when that close is at least $1. The same
  controller creates the `Post` line and draws the main series above EMA, SMA,
  and VWAP. Those overlays share its scale and can supply the library’s default
  two-decimal axis format. Volume and MACD use separate scales.
- Lightweight Charts 5.2.0 takes the native scale formatter from the series
  with the lowest draw order on that scale. A Chromium probe confirmed that
  a custom main-series formatter handles mixed axis and cursor prices, and
  that adding an unformatted shared-scale overlay can take over both labels.
  The probe also found a nominal `$1` tick generated slightly below `1` by
  floating-point subtraction, which rendered `1.0000` with a raw threshold.
  A tight-zoom Chromium probe confirmed that omitting duplicate label text
  preserved all grid and axis tick positions and the gutter width in the fixture.
  [UI dependency lockfile](../../ui/package-lock.json)
- [ChartPanel](../../ui/src/chrome/panels/ChartPanel.tsx) sets the native
  Crosshair Sync position over candles and uses a high-water minimum for the
  right gutter width. The Bar Close Timer tag already uses per-price stock
  precision. **Copy price** rounds the menu and clipboard to two decimals.
  The [future crosshair](../../ui/src/render/chart/futureCrosshair.ts) reads
  the main series formatter.
- [TVLegend](../../ui/src/chrome/panels/tv/TVLegend.tsx) uses two decimals for
  OHLC and EMA/SMA/VWAP and four for Volume Profile price levels.
  [Visible Extrema](../../ui/src/render/chart/visibleExtremaPrimitive.ts)
  formats both anchors with the controller’s latest-close precision.
  [Volume Profile guides](../../ui/src/render/chart/volumeProfilePrimitive.ts)
  use at least four decimals. Volume Profile computes raw bin centers and edges.
- The [Order Price Pill plan](2026-10-16-price-only-order-pills.md) specifies
  four decimals below $1 and two otherwise. The chart drag cursor and order
  previews use this convention too. The Risk Entry tooltip and Last-Eligible
  Price readout also have raw numeric interpolation. Stock
  [price-alert text](../../ui/src/chrome/alerts/price.ts) already uses the
  four-or-three-decimal rule, and the
  [alert editor](../../ui/src/chrome/alerts/PriceAlertEditor.tsx) takes an exact target.

## Implementation

1. Use one stock chart price formatter based on `quoteDecimals` and
   `formatPrice` in [format.ts](../../ui/src/render/format.ts). Keep the shared
   defaults and existing perpetual paths. In
   [ChartController](../../ui/src/render/chart/ChartController.ts), use a
   stock-only custom series price format for the main series and its
   same-scale EMA, SMA, and VWAP lines. In the native `tickmarksFormatter`,
   normalize floating-point residue only at nominal `$1` grid ticks. When
   ticks at $1 or above have the same rounded label, label the tick closest to
   the displayed price and supply empty labels for the others. Apply
   precision to actual cursor and tag prices before rounding.
2. Keep `minMove` independent of the label string. Preserve the main series’
   current `0.0001` or `0.001` step selected from the latest valid close, and
   the overlays’ current `0.01` step. Keep the current perpetual format and
   precision passed to perpetual `Visible Extrema` and `Volume Profile` paths.
   Apply market-specific options when series are created, rebuilt, or retained
   across a stock/perpetual switch, even when the numeric precision matches.
   Preserve draw order and avoid reapplying unchanged options on bar or cursor
   updates.
3. Use the same stock display formatter in the legend, Visible Extrema,
   Volume Profile guides, and both strings for **Copy price**. Pass the current
   market through the existing chart and imperative legend/primitive updates
   so symbol changes refresh the correct formatter even without a new bar.
   Preserve missing-value dashes, hidden rows, and coverage text. Keep Volume
   Profile guide grouping based on exact prices even when different guides
   render the same label. The timer already matches the new stock rule.
4. Use the stock display formatter for per-share prices in
   [ChartOrderMarkers](../../ui/src/chrome/panels/tv/ChartOrderMarkers.tsx),
   [ChartRiskEntry](../../ui/src/chrome/panels/tv/ChartRiskEntry.tsx), and
   [ChartConditionalOrderEntry](../../ui/src/chrome/panels/tv/ChartConditionalOrderEntry.tsx).
   Use it on the already-snapped stock price in
   [orderCrosshair](../../ui/src/render/chart/orderCrosshair.ts), using the
   current chart market and restoring normal formatting when a drag ends.
   Include hover and accessibility prices and retain pending placeholders.
   Keep numeric group keys, coordinate math, keyboard increments, and
   submission paths on their existing numeric values.
5. Check label fit before changing widths. Use the existing minimum-width
   policy if either cursor clips. Verify order pill layout, hit targets, and
   click/drag behavior at minimum panel widths. Record the new rule in the
   [chart renderer guide](../../ui/src/render/chart/README.md) and
   [chart UI guide](../../ui/src/chrome/panels/tv/README.md). Link the earlier
   Order Price Pill plan to the revised display policy and update the
   [plans index](README.md) when implemented.

## Verification

- Extend the [controller precision tests](../../ui/src/render/chart/ChartController.test.ts)
  with the display examples, native formatter selection, current grid steps,
  all four chart styles, stock/perpetual switches with retained overlays, and
  unchanged options during steady streaming. Check the generated nominal `$1`
  tick separately from the raw `0.99996` cursor and tag cases. Check that
  repeated labels select the closest tick and leave every tick position
  available for grid rendering.
- Extend the [chart layout browser fixture](../../ui/e2e/chart-order-layout.mjs)
  to seed a mixed-price stock range and record text drawn on the main right
  axis canvas. Check ticks and cursor on both sides of $1, including exactly
  $1, with the latest close on either side. Exercise historical panning, a
  forming bar crossing $1, EMA/SMA/VWAP, and a MACD pane. Include a tight
  range above $1 with a sub-dollar latest close so the native grid can draw
  ticks less than `0.001` apart. Verify grid positions and unique price labels.
  Switch the Bar Close Timer on and off to verify both last-price tags match
  and check the `Post` tag.
- Cover mixed OHLC, EMA/SMA/VWAP, and extrema prices in the existing legend
  and canvas tests. Verify Volume Profile guide and legend text agree, including
  distinct levels that round to the same string, while guide positions stay
  tied to the raw values. Test **Copy price** menu text and clipboard strings on
  both sides of $1. Check that perpetual displays, the MACD legend, and the
  drawing ruler keep their existing formats.
- In focused order tests and the simulated chart fixture, check order prices
  in resting and dragged pills, hover text, previews, and the snapped native
  cursor. Verify unchanged drag and keyboard snaps and numeric simulator
  payloads, and check ordinary formatting after releasing or cancelling a drag.
- Use the [Crosshair Sync browser scenario](../../ui/e2e/crosshair-sync.spec.ts)
  to verify native and future-space labels in linked windows. In a narrow
  chart and both themes, confirm that the longer labels fit and the gutter
  and candles stay steady as the cursor and live close move across $1.
- Run focused Vitest, `npm run e2e:chart-layout`, the focused Crosshair Sync
  Playwright spec, UI lint, typecheck and build, and the repository Markdown
  and whitespace checks. Follow [repo validation](../../AGENTS.md#validation)
  for the pushed implementation commit.

## Rollout and rollback

Ship as a UI-only change with no migration. The main risks are a shared-scale
overlay taking over formatting, a floating-point tick near `$1` showing the
wrong precision, and longer cursor text clipping in a narrow gutter. The
controlled browser cases cover these before release. Revert the implementation
commit to restore the prior display.
