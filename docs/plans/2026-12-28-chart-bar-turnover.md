# Dollar Turnover in stock chart legends

Show the Dollar Turnover of the selected bar in every U.S. stock Chart Panel,
from 1s through monthly. Turnover is the dollar value of shares traded during
the bar. For example, 100 shares at $2 and 200 shares at $3 contribute $800.

## Chart behavior

- Add an independent `Turnover` line below `Vol`, or below `Float` when the
  Volume Indicator is removed. Keep it visible when Volume is hidden. Use
  compact USD values such as `$800` and `$12.5M`. Show a positive value below
  one cent as `<$0.01` so it is distinguishable from zero.
- Use the same bar as OHLC for local and synced crosshairs. Return to the latest
  displayed bar when the crosshair clears. A forming bar with reliable data
  shows its running total. A Volume-Only Bar can have turnover even when its
  price is flat.
- Show `$0` for a confirmed No-Trade Bar. Show `—` when the amount is missing or
  incomplete, including a Data Gap, a known interruption within a tick-derived
  bar, or a saved candle whose amount has yet to be recovered.

## Data by timeframe

| Timeframe | Source |
| --- | --- |
| 1s and 10s | Sum each accepted Volume-Eligible Print's trade price times its shares. Use the same deduplication and exchange-time buckets as bar volume. Reuse this calculation when reconstructing seconds from recorded prints. |
| 1m | Use OpenD's reported K_1M turnover from the same candle as OHLCV, including history and cache reads. |
| 5m, 15m, 30m and 60m | Sum the 1m turnover values in the existing chart bucket. |
| Daily | Use the turnover of the selected provider daily candle, including live K_DAY. The provisional daily candle built from minutes shows `—` because its minute set can include extended hours or have incomplete coverage. |
| Weekly and monthly | Sum turnover from the same daily candles used to build the bar. |

An aggregate shows `—` if any contributing amount is unavailable or if source
coverage is known to be incomplete within the period represented by the bar.
Apply the chart's existing session and bucket boundaries. A completed no-trade
interval contributes zero where the feed confirms coverage.

OpenD includes turnover on live and historical K-lines. The K-line field is
optional, and the current decoder loses the distinction between omitted and
zero. The market-data bar, SQLite archive and WebSocket bar currently drop the
amount. The current Alpaca and Yahoo chart adapters provide only OHLCV, so their
candles show `—` when selected. [OpenD K-line definitions](https://openapi.moomoo.com/moomoo-api-doc/en/quote/quote.html) ·
[Live K-lines](https://openapi.moomoo.com/moomoo-api-doc/en/quote/update-kl.html) ·
[Historical K-lines](https://openapi.moomoo.com/moomoo-api-doc/en/quote/request-history-kline.html) ·
[OpenD decoder](../../engine/internal/feed/opend/decode.go) ·
[Alpaca history](../../engine/internal/hist/alpaca/alpaca.go) ·
[Yahoo history](../../engine/internal/hist/yahoo/yahoo.go)

## Implementation

1. Carry a finite, nonnegative amount and explicit availability through the
   feed and market-data bar types. Read K-line field presence at decode time and
   populate the synthetic feed from its existing turnover totals. Compare
   amounts by value so an unchanged update stays cheap and a turnover-only
   correction advances the chart revision.
   [Feed bar](../../engine/internal/feed/feed.go) ·
   [Market-data bar](../../engine/internal/md/update.go) ·
   [Demo bars](../../engine/internal/synth/bars.go)
2. Accumulate the tick-derived amount beside volume. The persisted accepted
   reports already contain price, size and eligibility for 1s recovery. Use
   feed discontinuities and archive continuity evidence to mark affected
   amounts unavailable, including a bar already open when coverage is lost.
   A gap before a fully observed bar still allows that bar's amount. Carry the
   provider value through live, seed and older-history paths, and recalculate
   aggregates on constituent replacement. Keep a bar's turnover when range
   reconciliation trims only its high or low.
   [Tick buckets](../../engine/internal/md/tickagg.go) ·
   [Bar aggregation](../../engine/internal/md/bars.go) ·
   [1s aggregation and recovery](../../engine/internal/md/second.go) ·
   [Recorded seconds](../../engine/internal/tickstore/second_reader.go)
3. Add nullable SQLite columns to `bars_10s`, `bars_1m` and `bars_daily` via an
   additive migration. Read legacy rows as unknown. Persist amounts on live and
   historical writes. Recover missing values as normal history and recorded-trade
   reads encounter them. A cache conflict can fill a missing amount only for
   a compatible stored candle with matching interval, session and OHLCV basis.
   Keep the refresh precedence for current and completed candles. Archived 10s
   OHLCV alone leaves the amount unknown. Reuse the existing request budgets and
   the 1s tick archive.
   [Store initialization](../../engine/internal/store/store.go) ·
   [Bar persistence](../../engine/internal/store/bars.go) ·
   [Chart backfill](../../engine/internal/backfill/backfill.go) ·
   [One-second history ADR](../adr/0010-reconstruct-one-second-stock-history.md)
4. Add an optional turnover amount to the Go WebSocket `Bar` for snapshots,
   updates and chart history results. Map known zero distinctly from unknown,
   and regenerate the TypeScript contract. Compare the amount in `BarStore` so
   a correction reaches the legend even if OHLCV is identical. Assign explicit
   turnover for synthetic No-Trade Bars and Data Gap slots when building the
   display series. Extend `LegendView` and use `TVLegend`'s existing imperative
   writes and compact dollar formatter. Reuse unchanged candle geometry on
   turnover-only updates.
   [WebSocket payloads](../../engine/internal/uihub/wsmsg/payloads.go) ·
   [Bar mapping](../../engine/internal/uihub/map.go) ·
   [Bar store](../../ui/src/data/BarStore.ts) ·
   [Chart controller](../../ui/src/render/chart/ChartController.ts) ·
   [Legend view](../../ui/src/chrome/panels/tv/legendView.ts) ·
   [Legend rendering](../../ui/src/chrome/panels/tv/TVLegend.tsx) ·
   [Formatter](../../ui/src/chrome/format.ts)
5. Document the readout, data sources and history limits in the owning guides.
   [Chart guide](../../ui/src/render/chart/README.md) ·
   [Market data guide](../../engine/internal/md/README.md) ·
   [Store guide](../../engine/internal/store/README.md) ·
   [External APIs](../external-apis.md)

## Verification

- Test live and recovered seconds with different trade prices, duplicate
  reports, Volume-Only Bars, a known interruption inside a forming bar, and a
  fully covered bar after the interruption. Check 10s archive round-trips and
  preservation during OHLC range trimming.
- Test absent, zero and positive OpenD amounts. Exercise same-bucket
  replacement, missing members of intraday and weekly/monthly aggregates, the
  transition from provisional daily to K_DAY, and cache refresh against a
  fresher live candle. Run the migration against a pre-change database and
  verify that old rows load and compatible refreshes can enrich them.
- Test a turnover-only update, compact amounts, confirmed zero, Data Gaps, and
  missing values in the UI. In a controlled demo or browser fixture, open a
  narrow stock Chart Panel and a linked chart. Compare Turnover across hovered
  bars and after clearing the crosshair. Watch a forming bar change, switch
  symbols and timeframes, and hide, remove and restore Volume. Load a saved
  chart layout from before the change. [Legend tests](../../ui/src/chrome/panels/tv/legendView.test.ts) ·
  [Chart panel tests](../../ui/src/chrome/panels/ChartPanel.test.tsx) ·
  [Crosshair browser fixture](../../ui/e2e/crosshair-sync.spec.ts)
- Run focused engine and UI checks, including `gen-ts-check`, and complete
  the repository's implementation validation. [Validation requirements](../../AGENTS.md#validation)

## Rollout and rollback

Ship the engine and UI together. The first start adds nullable columns to the
local archive. Turnover starts appearing as live data arrives or existing
history paths recover confirmed amounts. Older candles can continue to show
`—`, especially saved 10s bars and history sourced from OHLCV-only adapters.
Roll back by reverting the engine and UI together and leaving the additive
columns in place.
