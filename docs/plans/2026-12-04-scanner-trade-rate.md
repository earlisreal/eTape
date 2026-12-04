# Scanner Trades/min plan

Status — Implemented, 2026-12-04.

## Goal

Show how frequently a US stock is trading alongside Session Volume. A 60-second window with 240 executions of 50 shares looks different from the same share volume traded in 12 executions of 1,000 shares. Each execution report contributes one count. Several trades can originate from the same order or participant.

Use OpenD ticker streams eTape already receives, including the Scanner's shared pool and chart or Time & Sales subscriptions. Keep provider requests, subscription demand, Scanner discovery, admission filters, sound, and retention independent of the rate.

## Non-goals

- Market-wide coverage, new OpenD subscriptions, or another market-data provider.
- Minimum-rate filters, trade-rate-based Scanner Following, or a count of unique participants.
- Reconstruction of earlier Scanner History rows from ticker caches, archives, or delayed data.

## Live Scanner and Scanner History

- Add a sortable **Trades/min** column beside **Session Volume** by default. Use the existing per-panel visibility and order settings. Insert it next to Session Volume when restoring a saved layout that predates the column. Preserve the existing relative order and visibility of other columns.
- Sample once per second independently of Scanner snapshot polling. At each sample boundary, count the preceding 60 completed seconds of trades by exchange timestamp. For example, the sample at 09:42:18 covers 09:41:18 inclusive to 09:42:18 exclusive. A burst becomes visible on the next sample, and its trades age out while the tape is quiet.
- Display a whole number. Show **0** for a fully observed minute with zero qualifying prints. Show **—** during the initial 60-second warmup, after a known gap until coverage is established again for a full minute, or whenever the rate is unavailable. Sort unavailable rows last in both directions.
- Apply a Trades/min sort only to the Scanner table. While it is active, Scanner Following continues to use the last ordinary sort, or the Scanner mode's default if no ordinary sort was saved. Other header sorts retain their current behavior. An independent rate update can reorder the visible table at most once a second. Row selection, linking, and actions continue to use the symbol as identity.
- Add **Trades/min at hit** beside Session Volume in Scanner History. Freeze the latest valid sample already available when the engine admits the row. Leave the value absent if no valid sample exists then. A hit that starts the symbol's ticker subscription will usually have a blank rate. Subsequent live readings leave that record intact. Older entries show **—**.

## Engine design

1. Classify reports in [market-data eligibility](../../engine/internal/md/eligibility.go) alongside the existing rules. Count distinct, timely, real-time executions after the core's existing per-symbol sequence deduplication. Include eligible odd lots, a reported auction execution as one print, and qualifying extended-hours executions. Exclude explicit delayed reports, corrections, derived or reference records, and unknown conditions. Cache seeds and disconnect backfill cannot contribute to live counts. Use an explicit condition table with fixtures covering regular and extended sessions.
2. Update a fixed ring of 61 timestamped one-second counters per covered symbol in the [market-data core](../../engine/internal/md/core.go). The extra counter holds the in-progress second. Look up the counter once per batch. Accept exchange timestamps within the retained interval so a late event cannot overwrite a newer bucket. Reuse the core's once-per-second clock event to produce an immutable sample and free counters after coverage ends. An increment performs no allocation, disk write, network call, or UI publication per print.
3. Use the [OpenD coverage revision](../../engine/internal/feed/opend/ticker_availability.go) and [ticker seed gate](../../engine/internal/feed/opend/opendfeed.go) to start timing when live delivery is ready, including for a stock that stays quiet. Sample coverage without waiting for a busy feed. Invalidate affected counters on connection, resync, and symbol gap events and on observable raw-push or core-inbox drops. Use a global invalidation when a lost event's symbol cannot be identified. Start a fresh 60-second window after coverage resumes. An acknowledged subscription alone does not establish complete coverage.
4. Share the compact sample with the [Scanner admission path](../../engine/internal/scan/multipanel.go) through a read-only handoff. At admission, require the sample to predate or equal the hit, still represent the current coverage revision, and be fresh within two sample intervals. A stale or invalid sample produces an absent rate. Capture the value with the rest of the row, before the scan requests coverage for new pool members. Keep invalidation visible to History before the next periodic sample.
5. Add a nullable integer to the [Scanner History record and queries](../../engine/internal/store/scannerhistory.go). Migrate the existing database additively, preserve the difference between NULL and zero, and expose the optional field in the [History response contract](../../engine/internal/uihub/wsmsg/scannerhistory.go). Reuse the existing batched write and refresh notice.

## Publication and panels

- Add a compact latest-value WebSocket topic in [wsmsg](../../engine/internal/uihub/wsmsg/wsmsg.go), register a mirror snapshot, and use the [latest-wins coalescing path](../../engine/internal/uihub/coalesce.go) for slow consumers. Publish a symbol-to-count map to interested Scanner windows when it changes, at most once each second. A missing symbol means unavailable. A full replacement or an empty map clears values after a gap or loss of coverage. A newly opened or reconnected window receives the latest snapshot. Regenerate the TypeScript contract with the engine generator.
- Keep the rate map in a small store separate from [ScannerStore](../../ui/src/data/ScannerStore.ts), which owns board snapshots, new-hit state, and sound. A rate update touches the rate cells and only invokes table sorting while the rate is the selected sort. Reuse existing numeric sort and formatting. Wire the live column in [ScannerPanel](../../ui/src/chrome/panels/ScannerPanel.tsx) and the captured value in [ScannerHistoryPanel](../../ui/src/chrome/panels/ScannerHistoryPanel.tsx).
- Keep the table preference and Following's ordinary sort distinct in [scannerSync](../../ui/src/chrome/scannerSync.ts) and [AppShell](../../ui/src/chrome/AppShell.tsx). Test that selecting Trades/min and receiving rate-only updates cannot cause new chart symbol assignments.

## Prototype performance check

Ran isolated Go and JavaScript prototypes on Windows with an AMD Ryzen 7 5700X3D, Go 1.26.5, and Node 24.18.0. The Go benchmark used five repeats per case with prebuilt synthetic data. It measured counter increments and sampling in two separate loops. The JavaScript benchmark measured JSON parsing, row lookup, and numeric sorting across 1,000 measured refreshes after warmup.

| Synthetic workload | Counter ingest median | Sample median | Counter backing storage | Rate batch |
| --- | ---: | ---: | ---: | ---: |
| 30 symbols, 10,000 prints/s | 2.35 ns/print | 1.15 µs | 29 KiB | 488 bytes |
| 300 symbols, 100,000 prints/s | 2.89 ns/print | 13.29 µs | 286 KiB | 4,655 bytes |
| 300 symbols, 100,000 prints/s, skew toward one symbol | 2.90 ns/print | 14.03 µs | 286 KiB | Same message shape |

The counter made zero steady-state allocations. At 100,000 prints/s, the counter and sample together took roughly 0.3 ms per simulated second. Parsing one rate batch and sorting four 400-row boards took 0.24 ms at p95. Frame sizes are JSON payload estimates for the prototype. A millisecond-resolution prototype also passed its boundary tests but used about 19 MiB of counter backing storage in the uniform 300-symbol case. The once-per-second design matches the chosen display cadence and keeps memory fixed per covered symbol.

These measurements cover the prototype counter and table-data preparation. The [market-data replay benchmark](../../engine/internal/md/trade_rate_test.go) compares the same synthetic event batches with counting disabled and enabled. It reports mean cost per print, p95 and p99 processing time per batch, allocations, and core drop counters. Its direct replay isolates the core from the provider socket and the WebSocket delivery queue.

## Implementation validation

- Exercise minute boundaries, duplicate and out-of-order reports, included trade conditions, the opening auction, extended sessions, expiry with no new prints, quiet-symbol zeroes, unavailable coverage, known loss and resubscription, and stale samples. Validate that rate traffic adds zero OpenD demand and that work stays bounded across many symbols and churn.
- Verify SQLite migration and an old record, null and zero through the WebSocket response, frozen samples as of admission, a first hit that starts its own subscription, multiple Scanners admitting the same symbol, and hit timing across a coverage gap.
- Restore an existing customized workspace, verify visibility and column order, sort with zero and missing values, click and link a row while rates refresh, and check that rank updates, sound, Following, and pinned chart symbols behave as intended. Exercise two Scanner windows with controlled demo data.
- Compare the baseline and implementation with the same burst replay and subscribed Scanner windows. Check engine CPU, allocations, heap growth, ticker inbox and push drops, and p95/p99 processing latency through the normal market-data path. Inspect outgoing frame size and rate and browser scripting, layout, and paint on a long sorted board. Investigate regressions beyond run-to-run variation before release.
- Run focused Go and UI tests, Go race tests for the changed feed and publication paths, the TypeScript generator drift check, applicable lint/type/build checks, and hosted CI for the implementation.

## Rollout and rollback

Ship the column enabled in the default Scanner layout with the normal visibility control available per panel. Release the engine and UI together. If the feature is reverted, the optional SQLite column can stay in place. Existing queries can continue reading their original fields.
