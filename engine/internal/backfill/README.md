# Backfill

Provider chains stop quietly when the caller cancels, without warning about a
provider failure or attempting a fallback. Actual provider failures still log
and advance through the configured chain.

When OpenD cannot validate a new US symbol, `BootstrapChartHistory` coalesces
requests for that symbol and fetches bounded recent daily and one-minute ranges
in parallel. It archives any returned bars before the first chart seed.

Coordinates stock history providers, archive coverage, demand, and merges.
Perpetual Time & Sales subscribes to live trades through the exchange feed.
Focused perpetual charts load recent one-minute and daily candles from the
contract's exchange. Perpetual demands skip stock archive warming and the
OpenD daily cache.

The stock provider chain clips and deduplicates bars before persistence and
uses Yahoo for daily history when Alpaca returns no in-range bars.
`PrepareChart` owns focused chart seeding on a dedicated foreground slot.
`WarmArchive` owns scanner/watch persistence and never seeds the market-data
core. `ten_second_days`
limits archived 10s bars by calendar days. Its default `0` loads only the current
trading cycle beginning at the latest NYSE close/post-market start.
`intraday_days` is the calendar-day 1m retention window for focused charts and
generic scanner/watch archive warming. Scanner REL VOL fetches its own Alpaca
SIP history and never reads or writes `bars_1m`. `daily_years` is a calendar-year
lookback, clamped to the provider floor. Focused preparation publishes saved
candles first. It reads OpenD's 1m and daily caches concurrently and signals
the chart when the refreshed history is ready. Startup cache writes fill
gaps in the archive and preserve existing stored bars. Chart cache seeds
keep live minute and daily updates already received. When an OpenD cache read fails and
a provider can supply that timeframe, the engine prepares the chart again after
the background fill. Otherwise newly archived ranges appear on the next symbol
open. Preparation timing is one structured DEBUG summary, with a WARN only for
successful loads slower than three seconds. Run `go test ./internal/backfill`
to verify this path.
