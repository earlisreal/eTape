# Keep charts and Time & Sales responsive during regular trading hours

Approved and implemented on December 19, 2026. The [performance results](../performance.md#regular-hours-workspaces-2026-12-19) describe the browser and opening-burst fixtures.

## What should feel different

The crosshair should follow the mouse, drags and wheel zoom should stay smooth,
and clicks should take effect promptly while all three windows are visible.
Keep Main and both monitoring grids current even when another window has focus.
Treat the 09:30 ET burst and sustained regular trading hours (RTH) as separate
workloads.

The first two changes will reuse completed 10-second candles on
Main and skip identical indicator updates on the monitoring grids. Measure
both with the tape running at full detail.

- Keep the layouts, chart history, indicators, Crosshair Sync, drawings,
  trade markers, Scanner behavior and Level 2 depth. No lighter display mode.
- In live Time & Sales, show the newest trade that passes the display filter
  on the first available paint. Keep every incoming Reported Print in order
  under the existing ring capacity, pause and Minimum Trade Size rules. Several
  rows may appear together. Never sample trades or animate a backlog.
- Optimize repeated display work. Preserve subscription demand, price and
  volume eligibility, recording, alerts, execution evidence, risk checks and
  order handling. No live orders, monitor setting changes or layout migration.

## Evidence and limits

The saved layouts give a useful three-window test. Recreate their geometry
with fixture identities and synthetic prices. Never ship personal layouts,
the database or account data.

| Window | Workload | Display |
| --- | --- | --- |
| Main | One stock shared with Watchlist. Linked 10s, 1m, 5m and daily charts, three synced crosshairs, Time & Sales, 60-level DOM Ladder and Account | 200 Hz |
| Watchlist Following | Seven distinct 1m charts with Volume and VWAP, plus the Watchlist | 200 Hz |
| Scanner Monitoring | Six other 1m charts with Volume and VWAP, plus Scanner, Scanner History and News | 144 Hz |

Short headless Chromium probes used the production UI bundle, isolated mock
WebSockets, 1920 × 969 viewports, synthetic mouse motion and history lengths
based on the configured archive windows. The browser ran near 60 Hz. We measured
the gap between animation callbacks. The 95th percentile (p95) is the gap that
95% of samples fell at or below. These are exploratory samples of about four
seconds per condition. They do not measure physical display latency. Scanner
symbols were held fixed. A live ranking change can add work.

| Controlled comparison | Observation | Implication |
| --- | --- | --- |
| Three windows, mouse moving on Main | Main p95 rose from 18.2 ms at pre-market rates to 41.7 ms at RTH rates. The latter had 44 of 215 gaps above 33.4 ms. | The slowdown also occurs at 60 Hz. |
| Main alone at RTH rates | Main p95 was 36.5–39.3 ms. Withholding tape and book still gave 35.0 ms. Withholding 10s updates gave 23.6 ms. Shortening only the 10s history to 420 bars gave 27.1 ms. | Reduce work per 10s update while keeping the full history. |
| Seven 1m charts, similar total traffic | Watchlist p95 was 21.2 ms with staggered minute updates and 31.9–33.6 ms with aligned updates. In a three-window aligned run Watchlist reached 34.0 ms and Scanner 21.7 ms. | Test timing and simultaneous redraws independently of shares traded. |
| Repeated identical VWAP point | A focused store/controller probe reloaded all 2,356 points. Changing the latest value called a single update. An older correction also reloaded the series. | Distinguish identical input from a real historical correction. |

The [pre-market](../../prototypes/captures/push_cadence_20260706_165754.json)
and [RTH](../../prototypes/captures/push_cadence_20260706_214217.json) samples
from July 6 averaged 0.28 versus 16.84 TICKER batches per second per large cap.
The RTH movers averaged 10.26. These are provider callbacks. The actual stream
of derived updates reaching each browser can differ substantially. A separate
stress probe with repeated minute and indicator values pushed both Main and
Watchlist above 70 ms p95. Its repetition rate is a test assumption.
No matching live RTH browser trace establishes the exact mix or the effect
of the monitors. Market cap and share volume alone cannot settle the cause.

The local event history recorded **62,613 dropped outgoing market-data
updates** across the 09:30:01 and 09:30:06 ET samples on December 18, with
zero inbox drops in those samples. The [five-second counter](../../engine/cmd/etape/main.go)
tracks the [core’s outgoing channel](../../engine/internal/md/core.go).
It cannot identify a window, count lost trades or attribute steady mouse lag
to that burst.

## How the monitors affect the test

[Browser animation callbacks](https://developer.mozilla.org/en-US/docs/Web/API/Window/requestAnimationFrame)
usually follow the display refresh rate. One refresh takes **5.0 ms at 200 Hz**,
**6.9 ms at 144 Hz** and **16.7 ms at 60 Hz**. The browser also needs time
to lay out, paint and composite the page. A 15 ms chart update can span
three refresh intervals on Main before the browser finishes the frame.
In one instrumented Main run, the smoothed paint time was 15.3 ms for the
10s chart and about 0.2 ms each for Time & Sales and the ladder.

At higher rates, eTape can check for changes more frequently and respond
sooner to input. At 60 Hz, fewer checks can reduce overhead and more updates
can share a frame, at the cost of fewer opportunities to show cursor movement.
The current 30 Hz [hub flush](../../engine/internal/uihub/hub.go) batches tape,
quotes, books and bars roughly every 33 ms. Indicator points have a separate
immediate path. A higher monitor rate cannot make a trade arrive sooner.

Keep the current 200/200/144 Hz setup. Measure each window’s quiet, visible
callback interval first. Compare the **same** workspace and input stream on
different displays, then compare with a 60 Hz run if available. Hold resolution,
scaling, browser zoom and page visibility constant. Record actual callback
intervals in each run. Keep hidden or minimized periods separate. A headless
60 Hz result cannot establish performance on the physical displays.

## Implementation sequence

### 1. Establish a repeatable comparison and make timing optional

Add a local production-build Playwright workload under [ui/e2e](../../ui/e2e/README.md)
with three simultaneous visible windows, deterministic data and no broker or
personal configuration. Use the same build settings, viewport, input script
and data sequence before and after each change. Warm up first. Repeat each
steady scenario three times for 60 seconds and report each window separately.

- Exercise pre-market, steady RTH, aligned updates and a recorded or synthetic
  opening burst. Vary trade count, shares per trade, message timing and history
  length independently. Include unchanged values, real price changes, a minute
  boundary, switching symbols and reconnecting. Preserve main-chart studies
  including EMA and collapsed MACD. Alternate the active window.
- Drive crosshair sweeps, chart drag, wheel zoom and harmless clicks. Measure
  input dispatch delay and time to the next frame separately from frame gaps.
  Check the resulting crosshair, viewport and click target. Track the newest
  delivered update reflected by each surface so a fast but stale display fails.
- Extend [Ctrl+Alt+P](../../ui/src/App.tsx) through [PerfMonitor](../../ui/src/perf/PerfMonitor.ts)
  and [PerfHud](../../ui/src/perf/PerfHud.tsx). Show a bounded rolling summary
  per window with observed cadence, p95 and worst gaps, input delay, messages
  and prints per second, and paint time by panel type and timeframe. Separate
  time spent checking for changes from actual paints. Count full series reloads
  and repeated identical updates. Keep samples in memory, off by default and
  free of symbols, prices, accounts and orders. Clear on disable. Keep the
  existing low-rate display refresh and compare overhead with the overlay off.
  Alongside absolute milliseconds, count gaps above 1.5 times the quiet
  interval. Toggle off and on to recalibrate after a display change.
  The old fixed 25.05 ms threshold could miss a 15 ms pause at 200 Hz.
  Label these as callback gaps,
  since the browser cannot confirm physical screen presentation here.

### 2. Stop reprocessing unchanged chart history

The [scheduler](../../ui/src/render/Scheduler.ts) already checks for changes
once per animation frame. Keep that coordination and the imperative stores.

1. In [IndicatorStore](../../ui/src/data/IndicatorStore.ts) and
   [BarStore](../../ui/src/data/BarStore.ts), recognize identical deltas before
   invalidating a series. Compare all display fields, including volume,
   finalization and gap flags. Maintain a separate revision for replacements
   and older corrections so each chart can detect a correction even if a later
   change arrives before the next frame. Never use a shared reset-on-read flag.
2. In [ChartController](../../ui/src/render/chart/ChartController.ts), update
   only the forming candle or indicator point on an ordinary revision. Append
   every new bucket in order, including a revised previous tail. Reserve full
   indicator replacement for a real correction, reset or changed history.
   Compare the rendered series with a fresh rebuild after each test sequence.
3. Reuse unchanged 10s history. Today `fillEmptyTenSecondSlots`
   walks the history and calls [sessionAt](../../ui/src/render/chart/sessions.ts)
   across previous bars on routine paints. Start at the earliest affected
   bucket and reuse parsed times and session boundaries. Avoid a full
   `sameDataGapSlots` scan when the store can prove only the current candle
   changed. Keep the full calculation as a reference and safe fallback for
   uncertain history, gaps and clock changes.
4. Have [ChartPanel](../../ui/src/chrome/panels/ChartPanel.tsx) and its
   controller share the selected series for a paint. Avoid repeated filtering,
   date parsing and overlay updates when their inputs are unchanged. Preserve
   boundary timers, pointer feedback, live price tags and geometry changes even
   on quiet symbols. Profile again before expanding the work.

### 3. Isolate the opening burst in the engine

Build a focused Go load test through the real [market-data core](../../engine/internal/md/README.md),
[forwarder](../../engine/cmd/etape/main.go) and [UI hub](../../engine/internal/uihub/hub.go)
with three simulated clients. Seed representative histories, then drive a
bounded, documented burst of prints, books and K-lines around 09:30 ET.
Record input rates, queue peaks, drops by update kind, drain time and
per-client delivery. Repeat with a slow reader. Keep execution and recording
consumers draining normally. Distinguish intentional replacement of a forming
value from overflow, loss of a tape batch or a disconnected client.

If reproduced, profile [minute trade statistics and higher timeframes](../../engine/internal/md/bars.go),
[indicator previews](../../engine/internal/md/indicator.go) and
[mirror updates](../../engine/internal/uihub/mirror.go). A trade can change
internal buy/sell volume or tick counts while the [wire candle](../../engine/internal/uihub/map.go)
stays identical. The mirror also scans bars from the start and appends each
indicator update. Test direct tail replacement and ordered insertion. Suppress
only proven redundant display work at the measured bottleneck. Keep internal
statistics, finalized buckets, new timestamps, correction order, snapshots,
indicator readiness and connection ownership intact. Preserve the existing
[ordered tape delivery](../../engine/internal/uihub/coalesce.go) and independent
execution path. Avoid blocking execution behind a slow display or hiding
overflow by increasing queues.

Require zero unexpected drops for the declared healthy-client fixture, exact
print order and counts, matching final bars and indicators, and no growing
backlog. If the historical loss remains unreproduced, report it separately
and retain measurements for the next open. A browser improvement alone cannot
close this issue.

The [three-client opening test](../../engine/cmd/etape/opening_burst_test.go)
reproduced missing tape rows in the original engine. The fix publishes one
forming 10s candle per run of prints in a bucket within a TICKER batch. It
also skips chart and indicator publications when only the shadow-minute
trade counts or buy/sell volume changed. The original fixture then delivered
all 14,976 prints in order, including to the delayed reader. An expanded run
also verifies completed and forming candles across the first minute. Both
retain the existing buffers and per-print recording and processing.

## Verification and release

| Check | Pass condition |
| --- | --- |
| Steady RTH, all windows visible at 60 Hz | Each window has at least 95% of frame gaps below 25 ms. Report p95, p99, worst gap and input delay per run. Compare Scanner with its own baseline. |
| Actual mixed displays | Show before/after frame and input delays in milliseconds and relative to quiet cadence. Main and Watchlist improve without worsening Scanner or allowing visible windows to go stale. Record hardware verification as pending until observed. |
| Controls and charts | Crosshair Sync, clicks, panning, zoom, indicator values, Volume, price markers, Live View, Future Buffer and Historical View agree with the reference. No unexpected recentering, disappearing panels or missed actions. |
| Tape and ladder | Every delivered trade enters the existing ring once and in order. Check a multi-row burst, pause/resume, filtering, significance and newest-row catch-up. Depth reflects the latest book without artificial delay. |
| Opening burst | Report separately from steady RTH. Check drops, recovery, client isolation and exact market-data results against the same input with no pressure. |

Add focused regression tests in [IndicatorStore](../../ui/src/data/IndicatorStore.test.ts),
[BarStore](../../ui/src/data/BarStore.test.ts) and [ChartController](../../ui/src/render/chart/ChartController.test.ts).
Assert that identical points trigger zero full reloads. Check a correction
followed by a tail change in one frame, two readers, multi-bucket jumps, late
real bars replacing No-Trade Bars, Volume-Only Bars, Data Gaps, session and
daylight-saving transitions, outage recovery and symbol/timeframe switches.
Compare incremental output to full recomputation. Test the HUD off, on and
after reset at all three cadences. Use deterministic work counts in CI and
run wall-clock comparisons on the same machine.

Run focused UI tests, lint, typecheck, build and the browser workload alongside
[Crosshair Sync](../../ui/e2e/crosshair-sync.spec.ts), [live indicators](../../ui/e2e/live-indicators.spec.ts)
and [Watchlist Following](../../ui/e2e/watchlist-following.spec.ts).
For engine work run focused Go tests, race checks and build. No wire change
is planned. If required, edit the [Go contract](../../engine/internal/uihub/wsmsg/),
regenerate TypeScript and run `gen-ts-check`. Check links and whitespace and
follow the [repository validation and CI process](../../AGENTS.md#validation).

Land the measurements, UI changes and any reproduced engine fix separately.
Record before/after results and remaining uncertainty in [performance evidence](../performance.md)
and document the HUD in the [UI guide](../../ui/README.md). For a live read-only
check, enable **Ctrl+Alt+P** in each visible window, compare the open with a
later busy interval, sweep and drag each chart, then disable the display.
If corrections diverge, the tape falls behind or input worsens, revert the
affected optimization independently. Retain the tests and optional diagnostics.
