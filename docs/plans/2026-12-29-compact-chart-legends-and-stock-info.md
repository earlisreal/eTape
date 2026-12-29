# Compact chart legends and Stock Info

Approved on 2026-12-29.

## Goal and scope

Start chart legends with candle data and put stock borrow status and company
fundamentals in Stock Info. Apply the chart layout in Main, Monitoring, and
custom workspaces. Keep the chart’s optional Float readout available.

This is a display change plus retirement of the Stock Info margin query.
The existing OpenD fundamentals, Alpaca borrow classification, execution
checks, and SSR displays outside Stock Info stay in use.

## Chart legend

- Start the first row with **O H L C** and the candle’s percentage change on
  stock and perpetual charts. Keep the ticker and active timeframe in the
  chart header, and remove symbol, timeframe, and borrow status from the legend.
- Put **Vol** and enabled **Turnover** directly below OHLC. Preserve their
  existing wrap, crosshair, and visibility behavior. The Volume eye still hides
  Turnover along with the histogram. If Volume is removed, enabled Turnover
  remains visible on its own.
- Put **Float** below the Volume and Turnover group and above the overlay
  indicator rows. If neither readout is shown, Float follows OHLC directly.
  **Chart Settings → Show Float** keeps its saved per-chart value and defaults
  to on for new and older stock layouts without a value. Perpetual charts skip
  the Float readout. Stock charts retain `Float —` for missing data and `Float 0`
  for an explicit zero.

## Stock Info

The panel header reads `POAS Phaos Technology (Cayman) · ETB · 10M Float`.
Keep **Stock Info** as the tab label. Use the panel’s current linked or pinned
symbol for both the header and the body. Show the ticker immediately on symbol
change and fill in data for that symbol as it arrives. Omit the `**` SSR marker
from this header.

- Show `ETB` or `HTB` when Alpaca provides a recognized borrow classification.
  This is the existing startup-directory value. Identify Alpaca as the source
  in the tooltip. Omit the suffix when the classification is unavailable.
- Show compact free-float shares followed by `Float`. Use the chart’s existing
  share formatter, including `0` for an explicit zero. Omit the suffix when
  float is unavailable. Keep the ticker and borrow status visible as width
  shrinks. Ellipsize the company name first, then hide Float if the ticker and
  both suffixes still cannot fit. Expose the full header on hover.
- Replace the collapsible quote and details area with a compact fundamentals
  strip. Use centered dots between fields in this order.

  ```text
  NASDAQ · United States · Biotechnology · Healthcare · $24.6M Mkt Cap
  ```

  Use one line when it fits and wrap between fields onto a second line as
  needed. Keep the market-cap value and label together. At narrower widths,
  ellipsize the overflow and expose the full strip on hover. Omit unavailable
  classifications and show `— Mkt Cap` when the stock snapshot lacks total
  market cap. Use the existing total market cap, with a dollar sign and compact
  units. Keep the news and **Catalysts only** control below the strip.
- Remove the expander, quote price and change, and Alpaca Live and Paper margin.
  Older workspace layouts can carry `detailsCollapsed` as an unused setting.
  Preserve saved panel IDs, symbols, link groups, and news settings.

## Implementation

1. Remove the identity and borrow markup from [TVLegend](../../ui/src/chrome/panels/tv/TVLegend.tsx)
   and its timeframe and borrow props from [ChartPanel](../../ui/src/chrome/panels/ChartPanel.tsx).
   Move the Float row below the Volume group and limit it to stock charts.
   Keep the existing imperative candle updates, stock price formatting, and
   saved [chart settings](../../ui/src/chrome/panels/tv/ChartSettingsDialog.tsx).
2. Use [PanelFrame](../../ui/src/chrome/PanelFrame.tsx) and the shared
   [panel registry definition](../../ui/src/chrome/panels/registry.tsx) to apply
   the header to both `stock-info` and the saved `news` alias. Read the current
   symbol’s detail through [StockDetailStore](../../ui/src/data/StockDetailStore.ts).
   Keep header typography and truncation clear of the link-group control,
   type-to-load prompt, and close button. In the
   [Stock Info body](../../ui/src/chrome/panels/StockInfoPanel.tsx), render the
   strip from the existing [Stock Detail payload](../../engine/internal/uihub/wsmsg/payloads.go).
3. Remove the Stock Info margin fetch and timer and retire `QueryAlpacaStockMargin`
   from the [query router](../../engine/internal/uihub/query.go),
   [API configuration](../../engine/internal/uihub/api.go),
   [startup reader](../../engine/cmd/etape/boot.go), and
   [engine wiring](../../engine/cmd/etape/main.go). Remove the query’s Go wire
   types and the margin-specific cache and parsing from the
   [Alpaca adapter](../../engine/internal/broker/alpaca/alpaca.go).
   Preserve the shared asset lookup and decoder used by
   [short capacity](../../engine/internal/broker/alpaca/stock_short.go) and
   [top-bar eligibility](../../engine/internal/broker/alpaca/top_bar.go), as well
   as the startup asset directory that seeds borrow status. Regenerate the
   TypeScript wire types from Go.
4. Update the [chart renderer](../../ui/src/render/chart/README.md),
   [chart integration](../../ui/src/chrome/panels/tv/README.md),
   [Stock Info](../../engine/internal/stockinfo/README.md),
   [Alpaca](../../engine/internal/broker/alpaca/README.md), and
   [external API](../external-apis.md) guides.

## Verification

- In a controlled stock chart at wide and narrow widths, verify row order,
  Volume controls, Turnover wrapping, and Float on and off. Exercise the Volume
  eye and removal, both a hovered candle and the latest candle, and a perpetual
  chart. Extend the existing [chart fixture](../../ui/e2e/chart-timeframes.spec.ts).
- Exercise the [Stock Info browser fixture](../../ui/e2e/stock-info.spec.ts).
  Switch symbols in linked and pinned panels while
  details arrive, verify `ETB`, `HTB`, missing values and zero float, and resize
  through the header truncation and strip wrapping points. Check the type-to-load
  prompt, Catalyst filter, and close and link controls. Verify SSR on another
  panel for a restricted symbol.
- Open an older layout with the `news` alias, a saved collapse preference, and
  stock charts with Float on and off. Export and reimport it and check that
  unrelated panels and saved settings survive. Cover stock-info rendering and
  header updates in the focused unit tests.
- Run focused UI and engine tests, including Alpaca short capacity and top-bar
  eligibility, race tests for the affected engine packages, UI type and build
  checks, `gen-ts-check`, and the repository’s diff and hosted CI checks.

## Rollout and rollback

Ship the UI and engine changes together so the UI stops calling the retired
query when the engine removes it. Saved layouts open without migration. The
main risks are clipping on narrow panels, carrying the prior symbol’s details
into the new header, and accidentally removing a shared Alpaca asset path.
Revert the UI and engine changes together to restore the old layout and query.
