# Performance Evidence

## Windows startup and archive recovery

On December 27, a controlled demo required 2.35–3.00 seconds to serve the UI
across ten cached source launches. The rebuild took 24.73 seconds. Ten
packaged starts served the same demo UI in 0.38–0.50 seconds. These were
headless Windows runs, so the timestamps stop at HTTP readiness.

The Chromium three-workspace fixture uses an external timer from browser
launch, verifies a real saved candle and crosshair interaction, and reports
each window and the first controlled price update. Run
`node e2e/rth-performance.mjs --startup-only --one-second --repeats 10`
from `ui/` after building the bundle. Main was usable in about one second.
This uses simulated market data. Live provider and full desktop launch
latency remain separate measurements.

In a second fixture, the real Windows engine restored a saved four-chart Main
with a local Simulator and an unavailable OpenD connection. A monotonic timer
ran from process launch to a successful crosshair interaction with the saved
candles. An unchanged source launch took 5.69 seconds before publishing saved
bars ahead of the provider caches. Ten warm source runs then took 2.42–2.91
seconds. Ten packaged starts took 0.48–0.59 seconds. Chromium was already
running for these timings. The isolated native
splash separately showed real stages, offered Details and dismissed on
completion.

The recorder opened 1,400 synthetic sealed segments in 1.47 seconds on
Windows. One-second and Volume Profile lookups both finished within the
existing two-second deadline. The earlier implementation took 5.30 seconds
to open those files and timed out on both lookups. Empty fixture files measure
segment overhead. Dense and conflicting reports still have their own bounds.

Measurements describe Earl's network, entitlements, symbols, and market sessions; they are evidence, not service guarantees. Raw scripts and captures remain under [prototypes](../prototypes/README.md).

## Regular-hours workspaces (2026-12-19)

The [browser workload](../ui/e2e/README.md) uses a production build and
three synthetic 1920 × 969 workspaces. Main has four charts, Time & Sales and
Level 2. Watchlist has seven 1m charts. Scanner Monitoring has six 1m charts
and the Scanner. The script sends repeated forming values and real price
changes, rotates mouse focus, and verifies the last displayed candle in
every chart. Headless Chromium ran near 60 Hz. The absolute and relative
frame gaps on the physical 200/200/144 Hz displays remain unmeasured.

Three runs per scenario used 60 seconds of scripted interaction with all
windows streaming. The table gives the range of 95th-percentile callback gaps
across runs, in milliseconds. Every updated window met the steady RTH target
of 25 ms. One aligned run put Watchlist at 25.8 ms.

| Workload | Window | Baseline | Updated |
| --- | --- | ---: | ---: |
| Steady RTH rates | Main | 54.3–66.0 | 17.9–18.1 |
| Steady RTH rates | Watchlist | 58.6–64.9 | 17.8–18.1 |
| Steady RTH rates | Scanner | 24.4–30.6 | 17.9–18.1 |
| Aligned minute updates | Main | 50.7–54.1 | 18.7–20.3 |
| Aligned minute updates | Watchlist | 44.9–59.6 | 23.2–25.8 |
| Aligned minute updates | Scanner | 22.7–25.6 | 18.6–20.2 |

In steady RTH the updated p99 was 18.5–20.2 ms across all windows and runs,
with one Main gap of 75.7 ms. The 95th-percentile time from input to the
next browser callback was 17.3–19.4 ms. Automated tests also ran during some
intervals. In all updated steady and aligned runs, every chart showed the
final fixture price within 20 ms and the reconnecting workspace recovered the
updated history. Short pre-market and opening probes also passed with the
overlay on.

The [Go opening workload](../engine/cmd/etape/opening_burst_test.go) sends
14,989 ordered prints for 13 symbols, alongside books and one-minute
candles, through the core, production forwarder and UI hub. With the
initial 14,976-print version, the original engine recorded 55,796 outgoing
drops and the readers detected missing tape rows. The updated engine
had zero drops and delivered all prints in 375–440 ms. The expanded test
adds a minute and 10-second rollover. Five runs of that test delivered
every print in 369–385 ms, including to a client that started reading
250 ms late. The fixture checks forming and completed candle values and VWAP.
The producer enqueued the expanded burst over 1–4 ms. The historical live
feed was unavailable for replay.

## One-second stock charts (2026-12-26)

In a 15-second headless Chromium run of the three-window steady-hours
fixture, replacing the Main window's `10s` chart with a `1s` chart yielded
p95 frame gaps of 20.6 ms on Main and 18.1 ms on both Watchlist and Scanner.
All three windows displayed the last fixture price within 19 ms. The Main
baseline with `10s` was 18.6 ms. This run used about 19,800 historical
one-second candles. The measurement covers the browser fixture and leaves
live-feed and physical-display performance unverified.

## Market data and quotas

- **2026-10-09 tick recording fixture (Windows):** 50 symbols, 500 Reported
  Prints/second for ten seconds, then a 500-print burst; 5,500 prints total.
  This is one demonstrated healthy workload, not a maximum-capacity guarantee.
  Recording on: maximum receipt-to-commit 252 ms, accounted work peak 7.8 MB,
  zero source losses and MD inbox drops. Maximum core chart barrier was 2.85 ms
  versus 0.80 ms off; execution-journal flush was 0.53 ms versus 0.33 ms off.
  Go user+GC CPU estimate was 0.425 seconds versus 0.194 seconds off, over
  roughly ten seconds. Allocations were 416 MB versus 348 MB, and final Go heap
  in-use was 413 MB versus 351 MB; those whole-process figures include the
  50-symbol tape/series fixture and are not recorder RSS. Sharing immutable
  source references reduced the disabled fixture's allocations from about
  480 MB to 348 MB compared with inline provenance.
  Sealed capture files plus metadata occupied 15.34 MB. Straight-line scaling
  at this fixture's bytes/print and a continuous 500 prints/second reaches
  10 GiB in about 2.1 hours, well before 30 calendar dates; real retention
  depends on report mix, sparse/periodic basis records, BOOK and symbol churn.
  This fixture measures core readiness, not browser painting or order latency,
  and uses synthetic frames and temporary local SQLite journals. Reproduce
  with `go test ./internal/tickstore -run TestRecordingLoadComparison -count=1 -v`
  from `engine/`; see [archive operations](../engine/internal/tickstore/README.md).

- **2026-07-03 OpenD request benchmark:** US subscribe calls measured 42-49 ms; five-symbol batched TICKER subscribe measured about 50 ms total. Cached one-symbol and six-symbol quote reads both measured about 5 ms. `get_cur_kline` for 1,000 one-minute bars measured about 9 ms. Source: `41aa9993777cab4ea59e711775094c516032ebf2^:docs/2026-07-03-moomoo-latency-benchmark.md`.
- **2026-07-03 quota probe:** repeated history requests for the same symbols consumed no additional history slot. The account then reported 100 subscription slots and 100 historical K-line slots. Same source and `prototypes/moomoo_latency_bench*.py`.
- **2026-08-31 quota recheck:** OpenD reported 300 total stock subscription slots and 300 historical K-line slots. The 14-slot live subscription total exactly matched its per-subtype entries, including separate `K_DAY` and `K_1M` slots for the same symbol. Current moomoo v10.10 documentation defines stock history as one slot per symbol across periods in a rolling seven-day window and documents tier totals of 100, 300, 1,000, and 2,000. See [quota rules](https://openapi.moomoo.com/moomoo-api-doc/en/intro/authority.html), [subscription status](https://openapi.moomoo.com/moomoo-api-doc/en/quote/query-subscription.html), and [historical quota](https://openapi.moomoo.com/moomoo-api-doc/en/quote/get-history-kl-quota.html). eTape's runtime setting and built-in `feed.quota_slots` default were raised from 100 to the observed 300-slot entitlement after this recheck.
- **2026-07-03 pre-market rank:** poll RTT median 83 ms, p95 120 ms; hot-row change interval median 2.0 s; rank volume lag versus LV3 snapshot median 7 s and p95 17 s. Source: `41aa9993777cab4ea59e711775094c516032ebf2^:docs/2026-07-03-premarket-scanner-api.md`; script `prototypes/premarket_rank_latency.py`.
- **2026-07-06 push cadence:** session-specific quote, ticker, order-book, and K-line observations live in `prototypes/push_cadence_measure.py` and captures. Do not generalize cadence beyond measured symbols/session. Source: `41aa9993777cab4ea59e711775094c516032ebf2^:docs/2026-07-06-feed-measurements.md`.

## Execution

- **2026-07-06/07 venue runs:** observed real-fill latency was about 0.23 s Alpaca, 0.33-0.44 s TradeZero, and 0.9-1.0 s moomoo. Runs mixed venue, session, routing, and small-order conditions; comparisons are directional. Source: `41aa9993777cab4ea59e711775094c516032ebf2^:docs/2026-07-06-venue-latency-benchmark.md`; harness `prototypes/venue_order_latency_bench.py`.
- Network-only checks earlier measured Alpaca REST around 210-214 ms and TradeZero around 272-301 ms, with TradeZero outliers. These are transport floors, not fill quality. Source: `41aa9993777cab4ea59e711775094c516032ebf2^:docs/2026-07-03-alpaca-api.md`.

## Journal

- **2026-07-12 boot probe:** journal seal/vacuum timing and database-volume observations depend on retained days, event mix, storage, and SQLite state. Use source methodology before quoting any number: `41aa9993777cab4ea59e711775094c516032ebf2^:docs/2026-07-12-journal-seal-vacuum-boot-timing.md`.
- Production invariant matters more than snapshot size: one writer owns writes, WAL permits readers, failures surface without blocking market-data flow. See [store guide](../engine/internal/store/README.md).

## Captured Volume Profile (2026-10-10, Windows)

Historical results from before the [indicator retirement](plans/2026-12-29-remove-volume-profile.md).

Go 1.26.5, Node 24.18.0, local Windows fixture; no broker traffic. `go test ./internal/tickstore -run TestRecordingLoadComparison -count=1 -v` adds four charts at one query/second each to the existing 50-symbol, 500-print/s workload for ten seconds plus a 500-print burst. With normal 256 MiB segments: 40 requests, maximum read+calculation 10.947 ms, maximum commit lag 247 ms, MD chart barrier 1.164 ms, zero recorded losses and no pause. Recording-only commit lag was also 247 ms (barrier 1.075 ms). This is fixture evidence, not a production latency guarantee.

Setting `ETAPE_PROFILE_ROTATION_STRESS=1` deliberately rotates the profiles variant at 1 MiB. The concurrent stress run (`-run TestRecordingLoadComparison/profiles`) uses four independent 1 Hz workers sharing the two-slot reader. It produced 40 requests: 15 populated results, 22 explicit Busy responses and three shutdown cancellations, with no timeouts. Maximum request time was 1,685.293 ms, commit lag 375 ms, MD chart barrier 7.794 ms, journal flush 4.878 ms, recorder working-byte peak 7,807,885; zero recorder loss/pause. Busy results retain a same-range Stale profile. Handles are closed between chunks, and waiting for maintenance owns no SQLite handle. The earlier 10.947 ms figure came from a serialized four-chart workload with normal segments; it is not concurrency evidence. Timings vary with concurrent test activity.
`TestVolumeProfileMaximumWorkingSet` allocates 22,037,592 bytes for 96,000 reports plus compact identity maps/calculation (including input); the reader separately caps SQLite cache at 1 MiB per open chunk and discards source references. Whole-engine load-fixture heap figures include journal/feed history and are not profile working-set measurements. `TestProfileReaderBoundsBusySymbolWithoutPresentingTruncatedVolume` rejects a 96,001-report sealed busy-symbol fixture within the two-second deadline; the UI query publishes no prefix bins. All relevant ET dates are scanned for conflicting identities, so even a narrow viewport on a very busy date may remain over budget. Rotation, late receipt-day prints, cancellation and uncoordinated-owner refusal also have public integration tests.
The default capacity comparison uses the production 256 MiB segment goal in both recording-only and four-worker profile cases. Its 2026-10-10 run produced 40 queries, 20 populated results and 20 Busy admission responses, no timeouts/loss/pause, maximum query 43.387 ms, commit lag 247 ms, MD chart barrier 3.798 ms and journal flush 0.569 ms. `TestProfileReaderConcurrentRotationAndPruningDoNotLoseRecording` separately runs two readers through eight daily rotations with two-day retention, verifies no recording loss/pause and checks retained Partial evidence; it passes under the race detector.

The artificial 1 MiB throughput stress passed locally but exceeded capacity on the hosted Windows runner twice (queue rejection; one initial recording-only run also exceeded its one-second delay threshold). That comparison had changed both segment size and queries. It remains an explicit local stress run, rather than conflating its hardware-dependent capacity threshold with production-size CI. Do not infer that every machine sustains the declared rate at 1 MiB rotation. Normal CI retains the full production-size throughput comparison plus deterministic concurrent rotation/pruning coverage.

## Windows recorder checkpoints (2026-10-25)

The hosted Windows recorder comparison failed repeatedly with commit lag, drain
timeouts and queue rejections while native Windows runs passed. A captured
failure reached 3,036 ms commit lag without recorded loss. Its runtime trace
accumulated 9.45 seconds in `FlushFileBuffers`; its CPU profile attributed
7.39 seconds to SQLite checkpoint stacks, including 6.34 seconds inside
`Tx.Commit`. The full suite on that same hosted run passed independently,
demonstrating that one successful run was insufficient evidence of a fix.

Archive connections now disable SQLite's automatic checkpoints and retain
synchronous FULL. Existing rotation, sealing and recovery checkpoint explicitly;
the DB/WAL/SHM segment goal, physical cap and free-space reserves still bound
growth. This removes automatic checkpoint work from commits without weakening
durability or the declared workload's one-second, no-loss checks. See the
[archive guide](../engine/internal/tickstore/README.md) and
[SQLite's checkpoint tradeoffs](https://sqlite.org/wal.html).

After the fix, the same hosted profiled workload measured 247 ms maximum commit
lag in recording-only mode and 248 ms with four profile charts, with no loss.
All 40 profile requests completed: 20 populated results and 20 Busy responses,
with no timeouts. The separate full Windows, Linux and UI CI jobs passed in
[the verification run](https://github.com/earlisreal/eTape/actions/runs/40183405789).
The native Windows comparison measured 233 ms with profiles; the optional 1 MiB
rotation stress passed at 555 ms without loss. These measurements preserve the
original workload and limits; they are not a latency guarantee for every disk.
