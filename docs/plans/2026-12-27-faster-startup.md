# Open eTape faster and recover tick recording safely

## What the trader should see

Aim for **5 seconds** from launch to a responsive saved workspace and usable
active chart. Allow **10 seconds** on routine launches with unchanged inputs.
Include the splash, recovery, browser launch and rendering in that time.
Measure required rebuilds, first-time archive repair and provider outages
separately. The workspace stays closed until execution recovery finishes.

| During startup | Expected behavior |
| --- | --- |
| Windows source launcher or packaged app | Show one small eTape splash with the current step and progress through major startup stages. See the [Windows splash design](2026-12-28-windows-startup-splash.md). |
| More than 10 seconds | Keep showing the delayed step. Offer **Details** with elapsed time and step durations. |
| Local recovery succeeds, one broker times out | Finish all bounded checks. Open the workspace with a visible warning identifying the unverified Execution Venue. |
| Local order history cannot be recovered | Keep the workspace closed. Explain the failure, flag any unconfirmed protection and allow a clean exit. |
| Tick recording cannot start | Continue startup with a persistent recording warning. Preserve the files and explain what prevented recording. |
| Main appears | Dismiss the splash immediately. Restore the remaining saved windows and focus Main as today. |
| Live prices are still connecting | Show valid saved candles with a clear **Last saved** or **Connecting** indication. Measure the first live update separately. |

Keep the existing opt-in **Auto-unlock** behavior even when a broker is
unavailable. Trading can appear unlocked while that broker is still
unverified. Show both states independently. Keep every existing execution
check, stale-account rule, manual Resume requirement and protective action.
A connection, account poll or change to the master lock cannot by itself clear
a warning about unreconciled positions or orders.

## Why startup slowed down

The December 22 [Simulator reset change](2026-12-22-simulator-history-reset.md)
added an archived-order check to execution recovery. In a Windows launch
that took **81.2 seconds** to request Chrome, **18.1 seconds** elapsed before
the database opened and **63.1 seconds** afterward. Offline replay of the
same history read took **50.7–51.6 seconds**. Checking excluded orders once
returned the same ordered event IDs in **0.24 seconds**. That result covers
one query. Time the remaining steps before attributing any delay to brokers.

Tick recording had a separate failure. The recorder needed about 39 MiB
more than the space left under its archive cap to recover a committed
write-ahead log (WAL). Normal expiration runs after that check. The same
warning appeared on much faster launches.

## Implementation sequence

### 1. Measure the complete launch

- Give each launch a short-lived ID. In [run.ps1](../../run.ps1) and the
  [engine boot sequence](../../engine/cmd/etape/main.go), measure build
  checks, actual builds, store open and pruning, recorder recovery, both
  history reads, broker snapshots, listener bind and browser handoff.
  Record elapsed durations locally without credentials, account IDs, symbols,
  balances, order data, full paths or raw provider errors.
- Use one external monotonic timer in the acceptance harness. Start before
  launching the process. Record Main visible, saved layout restored, active
  chart usable, first live update and secondary windows restored separately.
  Capture slow and failed attempts. An engine log line, WebSocket connection
  or first browser window alone cannot satisfy the goal.
- In [AppShell](../../ui/src/chrome/AppShell.tsx) and
  [ChartPanel](../../ui/src/chrome/panels/ChartPanel.tsx), check the restored
  Link Group or pinned symbol, timeframe and current request generation.
  Require a visible plot with real candles and a successful interaction,
  such as moving the crosshair and reading the expected legend value.
  For an intentionally blank workspace verify its controls instead. Report
  no-data and failed-load outcomes separately.

### 2. Remove the repeated history lookup first

- In [the store queries](../../engine/internal/store/exec.go), compute the
  distinct pairs of venue and order ID belonging to ended Simulator periods
  once per statement. Start from paper executions and periods, then look up
  their journal events by sequence. Exclude those pairs in both
  `ReadExecEventsSince` and `ReadExecOrderHistoriesSince`. Preserve the
  active period start check. No migration or history deletion is needed.
- Keep the ET midnight replay and 20:00 ET Closed Orders boundary distinct.
  Preserve the candidate order ID rule, older reconciliation seeds, full
  pre-cutoff history, empty-ID handling and global sequence order. Benchmark
  starting the join from the selected IDs. Verify the SQLite query plan
  avoids a repeated search through every event for the same order.
- Extend [store tests](../../engine/internal/store/exec_test.go) and
  [reset tests](../../engine/internal/store/paper_reset_test.go). Compare
  complete ordered results against a reference on small fixtures. Include
  current, ended and legacy activity, shared IDs across venues, repeated
  fills, resets, linked stops and restarts. Reproduce the slowdown with an
  active Simulator period, one qualifying order and 500, 1,000 and 2,000
  old updates to an unrelated order. Doubling those updates should no longer
  quadruple query time. Benchmark a large synthetic journal as well.

### 3. Reuse verified Windows builds

- Keep [run.cmd](../../run.cmd) arguments, demo seeds, dev mode, the stable
  `engine/etape.exe` taskbar path and the current build checks. Reuse the UI
  bundle only when the last successful build's inputs and outputs still
  match. Include file additions and deletions, local edits, TypeScript
  projects, public assets, dependency state, build settings and tool versions.
- Check the icon, version metadata, generator, flags and generated resource
  independently. Let Go's build cache validate the executable and embedded
  inputs. Rebuild on uncertainty, damage or a forced rebuild. Serialize
  simultaneous builds, publish a fresh record only after success and never
  launch old output after a failed build.
- Expand [launcher tests](../../scripts/test-windows-launcher.ps1) for warm
  starts, isolated UI and Go changes, corrupt or missing output, interrupted
  builds, simultaneous launches and argument forwarding.

### 4. Show one Windows splash and preserve recovery order

- For source launches, start a nonblocking Windows splash before the build
  check. Pass progress from the engine through a private, per-launch channel.
  For direct launches, show an engine-owned native splash with the same
  [app icon](../../engine/cmd/etape/app_icon.go) and wording. Keep the
  [tray](../../engine/cmd/etape/run_tray.go) event loop responsive.
- Use real steps such as **Checking build**, **Restoring recordings**,
  **Recovering orders**, **Checking brokers 2 of 4** and **Opening workspace**.
  Use the actual completed count. Avoid invented percentages, forced delays
  and extra taskbar entries. Keep Quit and Ctrl+C functional. A failed
  splash must leave normal startup and error reporting available.
- Bind the server successfully after [execution recovery](../../engine/internal/exec/core.go)
  and before announcing readiness. Distinguish a returned recovery error
  from individual broker snapshot failures. On fatal failure, stop and
  join started work, preserve durable reconciliation state and release
  handles safely. Never replay a partial recovery in place.
- Keep a failed venue visibly unverified until authoritative reconciliation
  succeeds. Preserve its warning through reconnects, new windows and
  Auto-unlock. Use existing state where sufficient. Define any new wire
  state in [wsmsg](../../engine/internal/uihub/wsmsg/payloads.go) and regenerate
  TypeScript. Leave order submission, risk and custody rules unchanged.
- Use the [owned browser](../../engine/internal/openbrowser/README.md) Main
  window signal for dismissal, with a bounded fallback for other browsers.
  Prevent a second launch or tray click from opening an unready workspace.
  Keep headless launches, dev mode and adopted self-restarts free of extra
  windows. Preserve saved positions, monitor selection and focus.
- If measured broker waits still exceed the budget, overlap only independent
  snapshot reads with bounded concurrency and existing per-venue timeouts.
  Respect shared provider limits. Apply results in the existing order on the
  execution core. Never parallelize reconciliation side effects or shorten
  checks to meet a timer.
- If waiting for provider caches delays usable saved candles, separate
  local display from refresh in [chart preparation](../../engine/internal/backfill/backfill.go).
  Preserve feed ordering, cooldowns and quotas. Keep saved data out of
  live execution marks and prevent later replies from overwriting newer bars
  or moving the viewport. Preserve [startup feed safeguards](2026-10-07-startup-market-data-latency.md).

### 5. Recover recordings without losing evidence

1. In [tickstore](../../engine/internal/tickstore/store.go) and
   [retention](../../engine/internal/tickstore/retention.go), hold the
   directory owner lock and inventory physical usage once. Count database
   files, sidecars, metadata and unknown files conservatively. Check the
   archive cap and disk reserve separately. Verify actual space again before
   operations that can increase usage.
2. Protect unresolved files and their WAL and shared-memory companions
   together. Preserve unknown, linked, replaced, locked or unsupported files.
   When space is needed, establish that enough can be reclaimed before
   pruning. Apply normal retention oldest first only to eligible, closed
   recorder files after revalidating identity, ownership, schema and closure.
   Never count a failed removal as reclaimed space. Protect the interrupted
   run until recovery has resolved it.
3. Recover and checkpoint committed writes before treating an interrupted
   file as retired. Verify checkpoint, close and restart-gap accounting.
   Reserve room for both projected write growth and a later checkpoint
   before accepting each batch, including rotation and metadata overhead.
   Keep current durability and reader coordination. If unsafe, pause recording,
   report the shortfall and preserve evidence. Retain the current warning
   beyond the recent event list. Clear it only after a successful durable write.
4. Reduce repeated directory scans and unnecessary SQLite opens. Maintain
   rebuildable summaries of committed exchange-time bounds, row limits,
   last commit, gaps and incomplete attribution. Share immutable sealed
   summaries and update the active segment at commit. Invalidate on rotation,
   pruning or identity changes. Account for any summary files in the cap.
   Resolve missing or stale summaries conservatively with bounded reads.
5. In [the archive reader](../../engine/internal/tickstore/archive_reader.go)
   skip a segment only when validated evidence proves it irrelevant.
   Receipt filenames alone cannot exclude late reports. Retain gap and
   attribution warnings even when skipping data reads. Preserve full ET-date
   conflict checks for Volume Profile, newest-first [one-second recovery](../../engine/internal/uihub/second_history.go),
   live candle precedence, cancellation and existing read deadlines.
   Never infer a quiet interval from missing evidence.

## Verification before rollout

- Run at least ten unchanged launches per Windows entry point on the target
  PC with controlled providers. Target a median at or below 5 seconds and
  every routine run at or below 10 seconds. Report all timings and any
  exceptions. Include a saved v8 Main with four charts and two additional
  workspaces, a pinned chart, a linked chart, a `1s` chart and an empty
  layout. Check first launch after reboot and rebuilds separately.
- Exercise one and several slow brokers, reconnects, optional Auto-unlock
  on and off, late windows, failed local replay, occupied port, browser
  failure, duplicate launch and shutdown during each stage. Test the
  10-second Details view. Confirm warning accuracy, no duplicate commands
  and no workspace before recovery. Use simulated orders only.
- Extend [crash and retention tests](../../engine/internal/tickstore/recovery_test.go)
  with a near-cap WAL, blocked deletion, low disk, unknown files, held
  readers, interrupted cleanup and two restarts. Check committed prints
  exactly once, explicit gaps and unchanged protected files on refusal.
- Measure 218, 384 and 1,400 segments. The original 1,400-file fixture
  took 5.3 seconds to open and timed out on both chart reads. Test empty,
  populated and legacy files with recording on and off. Compare optimized
  results with exhaustive reads for late reports, duplicates, conflicts and
  gaps. Require ordinary reads to finish within the existing two-second
  limit and oversized or busy requests to return honest status. Check
  startup, file opens, memory, writer lag and feed losses during rotation.
- Run focused Go tests and race checks, Windows launcher and packaged smoke
  tests, UI typecheck, lint, build, Chromium restore scenarios, wire checks
  if changed, `git diff --check` and [required CI](../../AGENTS.md#validation).
  Record new measurements in [performance evidence](../performance.md)
  and update the user, startup, store, recorder and UI guides.

## Local rollout and rollback

- Ship the query improvement independently so it can be measured first.
  Verify the new recorder on isolated fixtures **before** switching the
  installed archive to the new limits. Keep the first repair outside
  routine startup benchmarks.
- Before any repair or retention resumes on the affected installation,
  stop the archive writer normally and prevent concurrent access. Make
  a one-time local backup outside the managed directory, including the
  run marker, all databases and sidecars. Verify the inventory and file
  checksums, then test recovery on a disposable copy. Keep the verified
  backup intact. A failed verification stops the cutover.
- For this PC, use **60 ET calendar days**, **64 GiB** archive cap and
  **20 GiB** minimum free disk in [Data & storage](../../ui/src/chrome/DataSettingsSection.tsx).
  Keep application defaults and unrelated bar settings unchanged. Resume
  normal retention only after the backup and recovery checks. Review actual
  growth, oldest available evidence and remaining disk space after five
  representative sessions. The first limit reached controls retention.
  These settings cannot restore missed captures or extend the
  [one-second chart](../adr/0010-reconstruct-one-second-stock-history.md)
  beyond its current trading day.
- On regression, revert affected components together with matching UI
  assets, invalidate build records and force a clean rebuild. Keep the
  Simulator reset filters. If archive recovery is unsafe, pause recording
  and preserve both the current files and the verified backup. Check the
  impact before reducing limits or restoring onto a separate copy.
  Never overwrite newer evidence during rollback.
