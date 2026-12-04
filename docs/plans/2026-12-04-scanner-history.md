# Scanner History implementation plan

Status — Implementation, 2026-12-04.

## Goal

Add a dockable **Scanner History** panel for US stocks. It answers when a
symbol appeared on a particular Scanner Board and what the Scanner showed at
that moment. It opens on today's New York date with the newest hits first.

| Time (ET) | Session | Symbol | Price at hit | Float | Session Vol |
| --- | --- | --- | --- | --- | --- |
| 09:42:18 | Regular | XYZ | $3.86 | 7.2M | 1.34M |

Each History panel displays one Scanner. The engine records every active
stock Scanner independently of History panel visibility and Scanner Sound.
Keep 30 trading days locally across restarts. Single-click selects a row.
Double-click loads its symbol through the existing Link Group action.

### Non-goals

- Historical scan reconstruction, chart time jumps, timeframe switches, and
  changes to chart history settings.
- Crypto List history, combined Scanner feeds, replay, CSV export, and
  changes to Scanner filters, rankings, alerts, and Following.
- Background Scanner demand created by the History panel or extra market-data
  calls for a history row.

## Current code

- The [Scanner guide](../../engine/internal/scan/README.md) and
  [managed poller](../../engine/internal/scan/multipanel.go) define the sticky
  Scanner Board, its per-panel criteria, filtering, and lifecycle. Workspace
  registration activates the panels. Closing a Workspace normally pauses its
  Scanner unless existing Monitoring demand keeps it active.
- The managed poller can seed a board from current rankings and a premarket
  bootstrap during regular hours. The board normally resets at the start of
  after-hours. The alert baseline also resets at other boundaries.
  [ScannerStore](../../ui/src/data/ScannerStore.ts) seeds client snapshots and
  deduplicates alerts for each session. Build History from Scanner Board
  admissions in Go. The existing alert event is transient and carries only
  the symbol, Scanner, session, and time.
- [ScannerRow and ScannerIdentity](../../engine/internal/uihub/wsmsg/payloads.go)
  already provide the exact values and stable identity needed. The displayed
  Scanner refresh timestamp represents the oldest row snapshot and is
  unsuitable for timing an individual admission.
- The [NYSE calendar](../../engine/internal/session/calendar.go) already
  exposes the scheduled close, previous trading dates, and
  `TradingCycleStart`. The subscription pool's separate 20:00 ET key in
  [session.go](../../engine/internal/session/session.go) serves pool bookkeeping.
- The [SQLite store](../../engine/internal/store/store.go) owns serialized
  writes and WAL reads. [API setup](../../engine/internal/uihub/api.go) already
  passes the store to the WebSocket [query handler](../../engine/internal/uihub/query.go).

## Recording rules

| Situation | History behavior |
| --- | --- |
| Start the engine, add a Scanner, reopen a paused Scanner, or change its filters | Seed the initial board silently. Arm recording after the first successful discovery for the current session, including a successful empty result. |
| Discovery fails during initialization | Keep waiting for a successful current-session discovery. |
| A symbol first qualifies during an active run | Record the completed row when the engine admits it to the Scanner Board. |
| A symbol stays on the board through a session change, refresh, or enrichment | Keep the original entry and its values. |
| The Scanner Board resets at the scheduled close during a continuous run | Record qualifying after-hours admissions, including the first successful poll of the new cycle. The Scanner's existing alert baseline still applies to its sound and highlighting. |
| The same symbol is admitted again after a filter change or reconnect in the same cycle | Keep the earliest recorded hit for that Scanner and cycle. |
| Two Scanners admit the same symbol | Record an independent hit for each Scanner. |
| A delayed premarket bootstrap populates the regular-hours board | Suppress bootstrap-only rows. A row present in the current-session discovery can still qualify through the ordinary admission path. |
| Market is closed and the Scanner reuses the premarket board | Treat those results as carried data. Start or resume recording with a valid market-session scan. |

Use two time keys. The **hit date** is the actual admission's
`America/New_York` calendar date and drives browsing and expiry. The
**cycle start** is the scheduled NYSE close returned by
`session.TradingCycleStart`. It drives per-cycle deduplication and handles early
closes. Hits from two cycles can appear on one calendar date. Consecutive
dates can also show hits from the same cycle.

Use the engine clock at board admission, after discovery and enrichment. The
session label and captured values must represent the same session as the row.
Before applying a poll whose provider work took time, verify that its market
phase and Scanner Board cycle still match the admission time. Let a fresh
poll replace results that crossed either boundary. For a late response on
the same cycle and session, record the actual admission timestamp.

Copy the published row's session-aware `Last`, `FloatShares`, and
`SessionVolume` to the history record. Treat a non-positive or non-finite
price as unavailable, following the Scanner's price eligibility check.
Preserve nullable values and reported zero share counts through SQLite, the
WebSocket response, and rendering. Preserve the Scanner row's available
price precision, including sub-dollar prices. Use the full stock symbol for
identity and linking.

## Implementation

### 1. Capture managed Scanner Board admissions

1. In [multipanel.go](../../engine/internal/scan/multipanel.go), add a
   History initialization flag separate from the rank/alert baseline. Set it
   when a panel is created, paused, or reset by changed filters. A session or
   date change during continuous operation leaves History armed. Track
   current-session discovery success independently from bootstrap success.
2. Preserve current-session candidate membership by mode before appending
   bootstrap candidates. For extended Most Active, retain current membership
   from its constituent rankings. Use the existing final filter check and
   the board's pre-admission membership to collect new symbols, then read
   their values from the final rows prepared for `scanner.rank`. Warm-pool
   candidates, rankings fetched only for enrichment, and non-admitted REL VOL
   candidates produce no hit.
3. Capture the panel identity and criteria generation used to select the
   discovery work. Recheck both against the active panel under the existing
   lifecycle lock before applying that work. Clear or complete the History
   baseline only for the same generation. Copy admitted records before
   handing them to persistence. This prevents in-flight work from attaching
   to a deleted or reconfigured Scanner.
4. Connect a recorder at `startPollers` in
   [main.go](../../engine/cmd/etape/main.go). Hand off one immutable batch per
   poll after its Scanner Board has been finalized. Keep database calls
   outside Scanner locks and off the poll loop. Keep legacy unmanaged
   rankings outside this recorder because they lack a selectable workspace
   panel identity.

### 2. Persist and expire history

1. Extend [schema.go](../../engine/internal/store/schema.go) with an additive
   `scanner_history` table. Store a row ID, workspace ID, Scanner panel ID,
   cycle start in epoch milliseconds, hit time in epoch milliseconds, ET
   date in `YYYY-MM-DD`, session, symbol, nullable price and float, and
   nullable integer Session Volume. Put a unique constraint on
   `(workspace_id, panel_id, cycle_start_ms, symbol)`. Index
   `(workspace_id, panel_id, hit_date, hit_ms DESC, id DESC)` for reads and
   `hit_date` for expiry. Preserve rows when a Scanner is removed.
2. Add store methods to append a batch, discover retained source IDs for a
   workspace, list a source's hits for one ET date, and prune old rows. Use
   the existing writer in [store.go](../../engine/internal/store/store.go)
   for acknowledged transactions. Use conflict-ignore on the unique key so
   duplicate writes and retries preserve the stored snapshot. Return the
   groups whose rows actually changed after commit.
3. Use a single recorder worker with a bounded queue and bounded retries for
   transient write errors. Keep the original timestamps and batch order on
   retry. Report a gap through existing diagnostics if persistence fails
   permanently or the queue is full. Let live Scanner ranks and alerts
   continue. Drain accepted batches on orderly engine shutdown and join the
   worker before closing SQLite, using the existing scanner shutdown
   ordering in [main.go](../../engine/cmd/etape/main.go).
4. Compute the retention floor from the 30th NYSE trading date on or before
   the current ET date. Include today in the count when it is a trading
   date. Keep hits whose ET date is on or after that floor. Use the same
   floor for query bounds and deletion. Prune on startup and after ET date
   rollover, independent of an open History panel. This uses the
   application's NYSE holiday calendar and is independent of chart and tick
   retention settings.

### 3. Serve history over the existing WebSocket

1. Define generated query DTOs and an invalidation payload in
   [wsmsg](../../engine/internal/uihub/wsmsg). Add
   `QueryScannerHistorySources` for the retained Scanner IDs and their
   last hit dates in a workspace, plus the ET today and retention-floor
   dates. Add `QueryScannerHistory` for one workspace, Scanner panel ID,
   and ET date. Return a bounded page, newest first, with an exclusive
   `(hit_ms, id)` cursor for older pages. Use a stable tie-breaker for
   several admissions in the same millisecond. A source with no rows on a
   valid date returns an empty page.
2. Wire the store into [api.go](../../engine/internal/uihub/api.go) and add
   the queries to [query.go](../../engine/internal/uihub/query.go) using the
   existing cancellable query path. Validate identity components, date and
   pagination bounds, and use parameterized reads. Give malformed requests
   and temporary store failures a result distinguishable from an empty
   day. Use a fixed default page size of 100 and cap requested sizes at 200.
3. Add a `scanner.history.changed` topic in
   [wsmsg.go](../../engine/internal/uihub/wsmsg/wsmsg.go). Publish a small
   notice keyed by workspace, panel, and ET date after a batch commit. Route
   it through the live topic router and allow same-key notices to coalesce.
   Use queries for the initial view and reconnect recovery. Regenerate
   [wsmsg.ts](../../ui/src/gen/wsmsg.ts) and verify `gen-ts-check`.

### 4. Add the panel and its workspace settings

1. Register `scanner-history` in the Add Panel catalog in
   [registry.tsx](../../ui/src/chrome/panels/registry.tsx), with the display
   title **Scanner History**. Use normal docking and keep the table
   independent of the active Link Group symbol. Use
   [PanelFrame](../../ui/src/chrome/PanelFrame.tsx) for the Link Group picker.
   Ensure the display title works for tabs created from a saved layout as
   well as through Add Panel.
2. Supply current stock Scanner definitions from
   [AppShell](../../ui/src/chrome/AppShell.tsx) and combine them with the
   workspace's retained Scanner IDs returned by the query. Keep this data
   reactive as Scanners are added or removed without rebuilding Dockview's
   component map. Label multiple live choices by their workspace order and
   rank mode. Show archived IDs as **Removed Scanner**, with the last hit
   date and a disambiguator where needed. Keep those sources selectable after
   switching away and omit them after their history expires.
3. Persist the selected Scanner panel ID in the History panel's settings
   through the workspace save path. On first use, automatically select the
   sole live Scanner in the same workspace. With multiple live Scanners,
   let the trader choose. If an existing selection is removed, continue
   showing that source's archive. If the archive expires, prompt for a
   source. Use [backup.ts](../../ui/src/chrome/backup.ts) to clear local
   source references in portable exports and on import, preserving the
   panel placement and Link Group. Keep existing workspace layout versions
   readable.
4. Implement `ScannerHistoryPanel.tsx` and register invalidations in
   [the UI store registry](../../ui/src/data/registry.ts). Use a standard
   date picker bounded by the engine's retention floor and ET today. Use
   the ET calendar date as a string throughout date selection. Follow
   midnight only while showing Today and keep a manually selected date in
   place. Refresh source choices and date bounds on reconnect, workspace
   source changes, or ET date rollover. Requery hits on mount, reconnect,
   selected source/date change, or a relevant commit notice. Coalesce
   refreshes and discard stale responses after source/date switches.
   Refresh the newest page live and keep older pages stable while the
   trader is browsing them.
5. Render the six columns with Scanner's existing
   [price and time formatting](../../ui/src/render/format.ts) and
   [share formatting](../../ui/src/chrome/format.ts). Show distinct states
   for loading, no source, an empty day, an unavailable connection, and a
   removed source. Show **Paused** for a Scanner known to be paused and keep
   its saved rows visible. Use the Scanner's selection outline and default
   arrow cursor. Single-click selects the row ID. Double-click sends the
   full symbol through the current Link Group, with the same green fallback as
   [Scanner](../../ui/src/chrome/panels/ScannerPanel.tsx). Keep the action
   confined to linked-symbol navigation. Selection does not acknowledge live
   Scanner hits.

## Verification

| Layer | Cases |
| --- | --- |
| Managed poller | Initial populated, empty, and failed scans. Filter rebuild and pause/resume. REL VOL delayed admission. Same poll snapshot fields. Rank refresh and enrichment. Premarket bootstrap retry. Cycle rollover, early close, midnight and session carryover. Two Scanners and a stale poll during delete or filter change. Existing ranking, alerts, and pool demand still work. |
| Store and lifecycle | Upgrade an existing database, close and reopen with hits intact, preserve zero and null, retry without rewriting the first hit, retain removed sources, and paginate tied timestamps. Exercise the 30-trading-day cutoff across weekends, holidays, and DST. Verify writer failure, queue overflow, and restart without blocking normal Scanner activity or using a closed store. |
| WebSocket | Reject malformed identity, dates, and cursors. Enforce page bounds. Publish after commit. Fetch the same scoped records from two clients without duplicate writes. Test missed invalidation and reconnect recovery. |
| UI and layouts | Sole-source selection and multiple-source picker, preserved local selection, archived-source selection, date navigation with fixed ET fixtures, live insertion at the top, sticky past date, zero/dash, sub-dollar prices, selection and linked-symbol navigation. Load an existing layout and round-trip an exported layout with Scanner History and unrelated panels. |
| Browser | Add panels through Dockview with controlled data, admit a symbol, refresh its price and volume, then confirm History keeps the original snapshot. Switch Scanners and dates, remove a source, reconnect, and check layout resize and linked chart navigation. Use a WebSocket fixture like [scanner-resize.spec.ts](../../ui/e2e/scanner-resize.spec.ts) for deterministic streaming and timestamps. |

Run focused Go tests for `scan`, `store`, `uihub`, and affected application
startup, plus race tests for the recorder and Scanner lifecycle. Run focused
UI tests, UI install/lint/typecheck/build, the browser scenarios, and
`gen-ts-check`. Run Markdown link and whitespace checks and
`git diff --check`. Use the [Windows checklist](../../README.md#ci-equivalent-validation-on-windows)
and [hosted CI workflow](../../.github/workflows/ci.yml) for the broader checks
required by [AGENTS.md](../../AGENTS.md#validation).

## Rollout, rollback, and risks

- Update the [UI guide](../../ui/README.md), [Scanner guide](../../engine/internal/scan/README.md),
  and [storage guide](../../engine/internal/store/README.md) with the
  relevant behavior. Add the plan to the [implemented index](README.md) in
  the implementation commit.
- Recording starts with the new engine version and uses the existing local
  database. Demo uses its isolated database. Suppressing baselines and
  reconciling committed rows on reconnect keeps the displayed timestamps
  tied to observed hits.
- Deploy the matched engine and UI together. A rollback can leave the
  additive history table and index in place. Verify that an older UI can
  open a layout made with the new panel and retain its other panels. If it
  cannot, remove the History panel from the layout before downgrading.
- The main correctness risks are using the audio baseline for admission,
  confusing the ET date with the Scanner Board cycle, duplicating a hit
  after a rebuild, and showing a durable row before it commits. The checks
  above cover each case explicitly.
