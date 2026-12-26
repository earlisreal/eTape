# One-second U.S. stock charts

Approved for implementation.

## Goal

Let Earl switch a U.S. stock Chart Panel to `1s`, see the recent trades
available for that symbol as candles, and follow the next trades live.
For example, a trade at 09:35:07.999 ET belongs to the 09:35:07 candle.
A trade at 09:35:08.000 ET starts the next interval.

The scope is a single trading day of U.S. stocks. It excludes overnight
trades, new provider subscriptions, a separate candle database,
perpetual `1s` charts and automatic `1s` Candle Trails. Existing
timeframes, execution rules and saved workspace defaults stay intact.

## Agreed behavior

- Build [Tick-Derived Bars](../../CONTEXT.md#chart-viewport) from exchange
  timestamps and the existing Reported Print eligibility rules. Keep the
  current `10s` and minute series independent. A larger candle cannot tell
  us which second contained its high, low or volume.
- Preserve existing Chart Risk Entry presets and price-based chart
  actions. Support a [Reference Candle](../specs/2026-12-09-bar-based-chart-risk-entry.md)
  on `1s`, including historical and forming candles. A flat No-Trade Bar
  or Volume-Only Bar with a valid high and low is selectable. Data Gaps
  and empty space are unselectable. Later revisions cannot change entry
  and stop prices already chosen.
- Keep perpetual chart intervals and automatic Candle Trail choices
  unchanged. A stock trader can select a `1s` candle for an entry and
  still use a preset configured to trail on completed `10s` candles.

### Trading day and history

Use the most recent trading date whose 04:00 ET premarket has begun.
Include trades from 04:00 ET up to the scheduled end of postmarket,
normally 20:00 ET or 17:00 ET on an early close. Keep the morning visible
after the regular close. Freeze the displayed day at the end of postmarket
and keep it available through the night, weekends and holidays. For example,
if Monday is a holiday, Friday remains visible until Tuesday at 04:00 ET.
Then clear the previous day's candles, coverage and studies, even if the
new day has no trades yet.

Keep a bounded working history in memory. Recover earlier trades from
the existing tick archive, including after a restart and for stocks the
Scanner followed before Earl opened a chart. With recording off, use any
safely readable retained recordings, in-memory trades, the OpenD cache
and live reports. Leave recording settings and retention limits unchanged.
[ADR 0010](../adr/0010-reconstruct-one-second-stock-history.md) explains
the storage trade-off.

| State | What Earl sees |
| --- | --- |
| Opening or recovering | Latest available candles and Volume immediately, with `Loading history` while older ranges load automatically. VWAP, EMA, SMA and MACD show dashes. |
| Recovery complete with continuous coverage | Remove the loading message. Plot each study over the available day as soon as it has enough real bars. |
| Coverage missing or uncertain | Replace the loading message with `Partial history`. Show trustworthy candles and calculate studies over the available bars. Leave unknown empty intervals blank. |

A busy stock opened for the first time can have a very short history.
If the archive is unavailable, finish loading with the available data
and continue live. Partial History describes coverage through the latest
completed second of the selected day, including premarket. It does not
count future time or the unfinished second as missing. Volume Profile
keeps its own status.

### Chart Panel

- Put `1s` before `10s` in the stock buttons and dropdown. Retain the
  responsive picker, the `1m` new-chart default and existing preset intervals.
  Save explicit choices per panel. On a switch to a perpetual, temporarily
  show `10s` for a panel set to `1s`. Restore `1s` on returning to stocks
  unless Earl explicitly chose another interval in the meantime.
- Show seconds on the time axis and crosshair. Show the latest eligible
  price without a countdown on `1s`. Keep the saved Bar Close Timer
  preference for other timeframes. Preserve Live View, Future Buffer,
  Historical View, drawings, trade markers, Crosshair Sync and chart styles.
- Keep indicator settings across timeframe changes. VWAP, EMA, SMA and
  MACD use real bars, including Volume-Only Bars. An EMA period counts
  bars with activity, so nine periods can span more than nine seconds.
  Use the same first available bar of the selected trading day on a
  cold open, reconnect and daily rollover. Warm up from that point.
  Volume uses actual traded volume. Volume Profile continues to use the
  captured prints in its visible time range and its own coverage rules.

### Quiet seconds and corrections

If a stock has Price-Forming Prints at 09:35:05 and 09:35:09 ET, classify
each intervening second using the evidence available for that second.

| Evidence for a completed second | Display | Input to bar-based indicators |
| --- | --- | --- |
| Continuous coverage and no eligible activity | No-Trade Bar at the preceding close in that session, zero volume | Exclude |
| Eligible volume without a Price-Forming Print | Volume-Only Bar flat at the trusted prior close, with actual volume, delta and tick count | Include |
| No reliable candle during missing or interrupted coverage | Blank Data Gap | Exclude |

Begin filling quiet seconds only after the first real bar in each
session. Never invent the current incomplete candle or use an unknown
price as an anchor. A delayed real bar replaces a display placeholder.
Keep completed real bars stable
when a report arrives after that interval has finalized. A late report
can still belong to an open `10s` interval, so adding ten `1s` volumes
does not guarantee the corresponding `10s` volume.

Apply the existing conservative finalized one-minute range correction
to `1s` as well. Trim an outlying high or low only if both open and close
are inside the authoritative minute. Preserve open, close and volume.
Leave forming candles and unsafe ranges alone. Refresh affected indicator
values after a correction.

## Current behavior and implementation constraints

1. [OpenD](../../engine/internal/feed/opend/backfill.go) supplies a recent
   cache of up to 1,000 reports per symbol. The [market-data core](../../engine/internal/md/core.go)
   deduplicates reports, assigns eligibility once and keeps a bounded
   per-symbol tape. [Stock chart preparation](../../engine/internal/backfill/backfill.go)
   loads archived `10s`, minute and daily candles. It does not read the
   [tick archive](../../engine/internal/tickstore/README.md). Its default
   [ten-second window](../../engine/internal/backfill/window.go) rolls at
   the regular close, which would hide morning activity during postmarket.
2. The [bar engine](../../engine/internal/md/bars.go) feeds separate
   [aggregators](../../engine/internal/md/tickagg.go) for the `10s` chart
   and minute validation. A new interval needs independent completion and
   gap tracking. A history request must never replay trades into order
   triggers, Last-Eligible Price, Time & Sales or the other bar series.
3. Both [trail configuration](../../engine/internal/exec/trailing.go) and
   [candle acceptance](../../engine/internal/exec/trailing_candles.go) use
   the general intraday duration lookup. Restrict these paths to existing
   execution intervals when adding a chart duration. The [execution feed](../../engine/internal/md/execution.go)
   has separate requirements for verified completed candles.
4. The [chart header](../../ui/src/chrome/panels/tv/ChartHeaderControls.tsx)
   shares a timeframe list across markets. The [Chart Panel](../../ui/src/chrome/panels/ChartPanel.tsx)
   saves its selection and requests candle and indicator history. A full
   day from 04:00 through 20:00 ET has 57,600 one-second slots. Bound the
   work per update in the [hub](../../engine/internal/uihub/mirror.go) and
   [renderer](../../ui/src/render/chart/ChartController.ts) and keep the
   live path outside React state.
5. [Processing records](../../engine/internal/md/recording.go) preserve
   eligibility and processing order. Their lateness flags describe `10s`
   and the shadow minute. They cannot establish that a report arrived
   before a particular second closed. [Ticker availability](../../engine/internal/feed/opend/ticker_availability.go)
   distinguishes acknowledged coverage after cache handoff from a
   subscription request. Existing recordings cannot establish this for
   every empty second.
6. [Study calculations](../../engine/internal/md/ind_calcs.go) accumulate
   VWAP from the day's volume and carry earlier closes into EMA and MACD.
   Loading a recent slice alone can give a different value from opening
   the entire available day. The chart currently reads an initial snapshot
   and retires each pending study request after its first successful load.

## Implementation steps

### 1. Separate chart intervals from execution intervals

Restrict both trail commands and incoming execution candles to the
existing choices of `10s`, `1m`, `5m`, `15m`, `30m` and `60m`.
Retain the [trail editor](../../ui/src/chrome/exec/TrailEditor.tsx)
choices. Test direct commands and imported presets before adding `1s`
to the [engine](../../engine/internal/session/session.go) and
[UI](../../ui/src/render/chart/barBucket.ts). Enforce U.S. stock scope
for `1s` chart queries, indicators and live delivery.

Use one-second buckets with an inclusive start and exclusive end.
Use the engine [trading calendar](../../engine/internal/session/calendar.go)
for the date, session boundaries and next rollover. Supply these to the
renderer so its [weekday defaults](../../ui/src/render/chart/sessions.ts)
cannot extend a holiday or short session. Recheck on reconnect and at
the scheduled boundary, independently of incoming trades.

### 2. Build live candles and preserve evidence

Feed the same deduplicated, eligibility-stamped prints to an independent
one-second aggregator. Finalize on evidence of a later bucket, as for
`10s`. Keep separate gap flags, trusted price anchors and finalization
positions. Coalesce forming updates within a batch and deliver each
completed candle. Apply the minute correction on live and recovered
history. Keep the existing execution and minute calculations independent.

For existing stock TICKER subscriptions, retain the evidence needed to
recover seconds even when no `1s` panel is open. Track acknowledged
coverage after cache handoff, changes of subscription, disconnects and
loss. Retain one-second lateness and the price references needed for
volume-only intervals alongside the existing processing evidence when
recording is enabled. Break archive continuity on recording loss or a
restart. Recording loss alone must leave a healthy live feed usable.

### 3. Recover history without blocking the feed

Share one working series and history job per requested symbol and trading
date across panels. Seed the latest available range from current memory
and cached reports, then read committed history in bounded ranges, newest
first. Keep raw work buffers bounded and cancel unused work on the last
panel release, socket loss or date change. Evict inactive series under a
memory bound. Avoid allocating a whole day of chart slots for each Scanner
symbol.

Use the [archive reader's](../../engine/internal/tickstore/profile_reader.go)
coordination with rotation and pruning, including its read-only path for
sealed files when recording is off. Give candles a dedicated paged query
so the whole-date Volume Profile print limit cannot truncate chart history.
Keep reads and reconstruction off the feed and hub loops. If a read
remains busy or fails, finish with the available data and Partial History.

Across segments, join accepted processing records to normalized prints
by run, connection, ingress and list index. Reconstruct in processing
order within each run, retaining enough boundary evidence to handle a
second spanning two reads. Deduplicate cache, live and restart overlap
by symbol, ET date and positive 64-bit sequence. Keep trustworthy current
data on conflicts. Mark missing or ambiguous evidence partial. Older
recordings can supply real candles wherever eligibility, ordering and
anchors are recoverable. Never infer quiet seconds from sparse timestamps.

Build recovered bars in isolation. Calling `SeedSessionTicks` would mutate
shared market state. Merge by second, keeping each print once and
preserving newer live updates. A late history result cannot roll back
a forming candle or invalidate a previously selected order price.

### 4. Publish candles first and studies when ready

Extend [chart-window queries](../../engine/internal/uihub/hub.go) with
the selected day, session and coverage ranges, loading status and scoped
revision. Define any messages in [wsmsg](../../engine/internal/uihub/wsmsg/payloads.go)
and regenerate [TypeScript](../../ui/src/gen/wsmsg.ts). Use existing
half-open time ranges for bounded requests. Signal when earlier ranges
and the final study history are available. Repeating the first
`chart-ready` notification alone cannot refresh an already loaded panel.

Once recovery settles, [rebuild the affected studies](../../engine/internal/md/indicator.go)
from the earliest available real bar of that day in chronological order.
Fold each completed real bar once and preview the forming bar separately.
Request all matching study series, including every MACD plot, after the
new history and study revisions are ready. Keep insufficiently warmed
studies blank. A partial result must also release waiting studies.

### 5. Preserve the active chart and workspace

Protect newer live values in [BarStore](../../ui/src/data/BarStore.ts)
and [IndicatorStore](../../ui/src/data/IndicatorStore.ts). Ignore replies
for an older symbol, timeframe, date, socket or request generation.
Derive No-Trade Bars only for covered seconds. Preserve visible timestamps
and zoom during historical prepends and reconnects. Keep Live View and
Future Buffer behavior consistent with `10s`. Update the latest candle
incrementally without scanning or sorting the full day on every print.

Separate the explicitly saved timeframe from the temporary perpetual
fallback. Update the picker, [time labels](../../ui/src/render/chart/chartTheme.ts),
[drawing geometry](../../ui/src/render/chart/drawings/geometry.ts),
[Crosshair Sync](../../ui/src/chrome/crosshairSync.ts),
[fill aggregation](../../ui/src/render/chart/fillAggregate.ts) and
[Volume Profile validation](../../engine/internal/uihub/volume_profile.go).
Expose the history state unobtrusively in the Chart Panel. Keep
high-frequency values in the existing imperative render path.

## Acceptance checks

- With controlled prints, verify the exact second boundary, eligibility,
  cache and live overlap, and a feed interruption. Compare simultaneous
  `1s`, `10s` and `1m` charts against independent expected values.
- Put trades at seconds 05 and 09. Verify three flat No-Trade Bars under
  continuous coverage, a real Volume-Only Bar for an eligible odd lot
  in second 07 and blank space during a confirmed outage. A current
  empty second stays empty. Check replacement of a placeholder separately
  from rejection of a report for an already finalized real bar.
- Open a busy stock with a short cache and an unwatched stock with no
  cache. Test older archive files, recording disabled, pruned history,
  a busy reader and no archive. Verify that recovery finishes, live
  updates continue, uncertain holes remain blank and no extra provider
  subscriptions or permanent bar tables appear.
- Reopen a Scanner stock after restart. Include overlapping cache reports,
  a capture gap, a Volume-Only Bar, an out-of-order report, a minute
  correction, recorder rotation and a date with an early close. Verify
  that studies and volume do not double count any trade. Confirm that
  recovery emits no Time & Sales duplicates, execution events or marks.
- Keep a chart open across the regular close and postmarket end. Check
  the frozen day overnight, across a holiday and over a weekend when
  daylight saving time changes. Advance to 04:00 ET with no trades and
  verify the clean start.
  Repeat for an early close, a cold open and a reconnect after rollover.
- Verify `1s` in both picker layouts. Resize, save, reopen, import a
  pre-change workspace and switch stocks → perpetuals → stocks with and
  without an explicit intervening choice. Confirm unrelated panels and
  settings survive.
- Exercise rapid `1s` → `10s` → `1s` changes, reconnect, panning and
  simultaneous panels in Chromium. Check OHLC, indicator plots and
  legend, seconds labels, fill markers, drawings, shared crosshair,
  price display, zoom and historical timestamps as history arrives.
- Compare every visible study after progressive loading with a fresh
  calculation over the same available day. Include all MACD plots, an
  EMA with fewer than nine initial bars, a missing premarket range,
  a corrected high and a live trade during the history query. Delay a
  history read deliberately. Verify candles and Volume keep updating,
  other studies show dashes and `Loading history` clears or becomes
  `Partial history` without waiting for another trade.
- In a fixture, preview and select a forming candle, then revise its high
  or low. Verify the selected prices stay fixed. Select both types of
  flat candle and reject Data Gaps and empty space. Check that the UI and
  engine reject `1s` as an automatic Candle Trail interval and continue
  to accept all existing choices.

## Performance and verification

Extend the [engine opening burst](../../engine/cmd/etape/opening_burst_test.go)
and [three-window workload](../../ui/e2e/rth-performance.mjs). Test a
dense day and a mostly quiet day, two panels sharing a symbol, Scanner
symbol rotation, a recovering archive and a slow client. Measure time
to the first candle and to completed history separately, memory after
repeat switches, and any lost ticks or updates. Compare against the
[existing baseline](../performance.md) with and without an active `1s`
panel. Preserve correct final values, zero fixture tape losses and the
steady RTH target of 95% of frame gaps under 25 ms per window at 60 Hz.

For implementation, run focused Go tests for sessions, market data, the
recorder, chart history, hub and trailing stops. Run race tests on the
reader, live handoff and cancellation paths, plus Go vet and lint. Verify
`gen-ts-check`, UI install, focused Vitest and Chromium scenarios, lint,
typecheck, production build, `git diff --check` and hosted CI on the pushed
implementation. Use controlled data and simulated order paths throughout.

## Rollout and rollback

Ship the engine and UI together. Document the supported interval,
history limits, picker and recovery behavior in the [user guide](../../README.md),
[engine guide](../../engine/README.md), [renderer guide](../../ui/src/render/chart/README.md)
and [durable specifications](../specs/README.md). Update the
[provider contract](../external-apis.md), recorder guide and
[agent invariants](../../AGENTS.md) alongside the implementation.

The main risks are historical reads slowing down live delivery, stale
results displacing new bars, and missing data looking like quiet trading.
Verify cancellation, bounded reads, explicit coverage and an engine
restart before rollout. A rollback build must map saved `1s` selections
to `10s` before loading them in the older renderer. Preserve unrelated
workspace settings and recorded data. Test that path before shipping.
