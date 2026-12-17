# Refresh a Scanner Board

Approved on 2026-12-17. Implementation is pending.

## Goal

Click **Refresh Scanner** to rebuild one U.S. stock Scanner Board with its
last applied filters and clear its row highlights. The new list answers
“Which symbols qualify now?” Normal scanning resumes from that list.

For example, a Scanner with a +10% minimum admits ABC at +12%. ABC stays
on the board when it drops to +6%. Refresh removes it. If ABC qualifies
again at +11%, its row lights up and Scanner Sound plays if enabled.
A different mover still at +12% stays eligible even if it has left the
provider's top 100.

## Panel behavior

Put a circular arrow immediately left of the speaker in the Scanner Panel
Header. Use **Refresh Scanner** for its tooltip and accessible name. One
click requests a new scan for that workspace and panel. Use the last
applied settings, ignoring unapplied edits in the filter popup.

| State | What the trader sees |
| --- | --- |
| Market closed | Keep the existing preview and disable Refresh. |
| Request in progress | Spin the arrow and ignore repeat clicks. Keep the current rows, new-hit marks and selection outline visible. |
| At least one confirmed match | Replace the rows with the confirmed matches and clear all amber fills, bold new-hit text, left markers and the selection outline together. Add late matches from this scan quietly. |
| No confirmed matches yet and some candidates still pending | Keep the previous view until a match arrives, all candidates fail or the request times out. |
| Confirmed zero matches | Clear the rows and highlights. Show **No matching symbols**. The next genuine hit can alert immediately. |
| Rejection, failure or timeout before replacement | Retain the previous board and highlights. Stop the spinner, show the reason in the panel and allow retry. |

Preserve the filters, sort, column order and visibility, sound settings and
Link Group focus. Keep normal hover and metric colors. If this Scanner is
the selected source, [Following](../../ui/src/chrome/scannerSync.ts) can
update pinned charts from the published rankings as usual. Other Scanner
Boards keep their rows, highlights and alert state.

## Which symbols return

- Request fresh discovery immediately through the shared poller. Use the
  normal discovery sources for **Top gainers**, **Top losers**, **Most
  active** and **Session Volume**. In all four modes, also recheck the
  symbols already on this board, including those outside the current ranks.
  Retain the existing regular-hours recovery of earlier movers from the
  same trading cycle and its live quote checks.
- Apply the same engine rules used for admission, including direction,
  percentage, price, float, daily and session volume, turnover and REL VOL
  where applicable. A previous admission supplies a symbol to check. Its
  old price or percentage cannot prove it still passes.
- Confirm an empty board only after successful discovery finds no candidates
  or every candidate fails the filters. A failed request, stale fallback
  page or missing quote batch cannot prove the result is empty.
- Add the replacement rows and late matches without highlights, Scanner
  Sound or new [Scanner History](2026-12-04-scanner-history.md) entries.
  Once a symbol definitively fails, it can alert on a later admission.
  Preserve existing History and the [limit of one entry](../../engine/internal/store/scannerhistory.go)
  per Scanner, symbol and scheduled-close cycle.

## Non-goals

Refresh is a one-time rebuild. Rows admitted afterward stay until the next
manual refresh, filter rebuild or cycle reset. Keep automatic polling,
provider quotas, the stock universe, saved layouts, Watchlist, Crypto List
and Scanner History controls unchanged.

## Implementation sequence

### 1. Request and report a refresh

[SetPanelFilters](../../engine/internal/scan/multipanel.go) currently wakes
the poller for identical filters and leaves the board intact. Changing
filters clears the board before discovery finishes. Refresh needs its own
operation so the current board survives a failed request.

- Define `RefreshScanner` arguments in [wsmsg](../../engine/internal/uihub/wsmsg/payloads.go)
  with workspace ID, panel ID and a request ID. Dispatch in
  [commands.go](../../engine/internal/uihub/commands.go). Validate the
  active panel, connection and market phase. Read the panel's filters in
  Go. Reject overlapping requests for the same board. After the engine
  accepts the command, keep the spinner active until the matching scan
  finishes or times out.
- Include refresh availability and a correlated success or failure on
  `scanner.rank`. Use the engine's [market calendar](../../engine/internal/session/session.go)
  because [sessionKey](../../engine/internal/scan/scan.go) also uses
  `premarket` when closed. Regenerate [wsmsg.ts](../../ui/src/gen/wsmsg.ts)
  with `mingw32-make -C engine gen-ts`.
- The [hub](../../engine/internal/uihub/coalesce.go) can replace queued
  rankings [in place](../../engine/internal/uihub/conn.go). Send the result
  as an ordered frame and advance a per-panel revision in the coalescing
  key. This keeps a slow client from skipping the result or seeing a later
  ranking ahead of it. Keep reconnect
  [snapshots](../../engine/internal/uihub/mirror.go) authoritative without
  replaying a past error or click.

### 2. Build a replacement separately in Go

1. In [multipanel.go](../../engine/internal/scan/multipanel.go), capture
   the panel generation, filters, cycle, phase and previous symbols. Wake
   the shared poller. Discard pre-click work for this panel. Keep its last
   published board, alert state and saved board intact while evaluating
   the replacement. Continue serving other panels.
2. Wait for the first successful discovery requested after the click for
   every source needed by the mode. Respect rank pacing, the shared
   400-symbol snapshot rotation and the existing REL VOL pool. Schedule
   another pass when eligible if the first wake only returns cached data.
   Reuse [rankRowsFiltered](../../engine/internal/scan/scan.go) and
   [recovery.go](../../engine/internal/scan/recovery.go). Track which
   candidates have received the required current-session data.
3. Publish the first reliable result as one silent replacement. Retain
   only unresolved candidates from that scan for quiet follow-up. Keep
   ordinary new admissions independent of delayed candidates. Bound the
   wait with an engine deadline that accounts for provider pacing. Expire
   unfinished work on timeout, superseding refresh, filter change, panel
   pause or removal, or session or cycle change. A late response must
   never overwrite a newer board.
4. Replace the existing mover checkpoint on success. The current
   [board saver](../../engine/internal/scan/board.go) skips empty boards.
   Explicitly remove the prior checkpoint on an empty success so restarting
   cannot restore discarded rows. Preserve the existing storage scope for
   each mode.
5. Replace the seen set used by `panelNewHits` with the refreshed symbols.
   Mark the refreshed session initialized even when that set is empty.
   Exclude silent admissions from both hit publication and
   [History recording](../../engine/internal/scan/history.go). Resume
   normal recording for subsequent hits.

### 3. Update the panel and the store

- Wire the icon, busy state and error feedback through
  [ScannerControls.tsx](../../ui/src/chrome/panels/ScannerControls.tsx),
  [ScannerPanel.tsx](../../ui/src/chrome/panels/ScannerPanel.tsx) and
  [scanner.css](../../ui/src/chrome/panels/scanner.css). Keep the header
  usable in narrow and tabbed panels. Clear local selection on successful
  replacement only. Avoid buffering an offline click for reconnect.
- In [ScannerStore.ts](../../ui/src/data/ScannerStore.ts), update the rows,
  known and unseen symbols and pending hit deduplication together for the
  refreshed board. Both the store and Go currently infer a silent first
  batch from an empty seen set. Track successful initialization separately
  so the first hit after an empty refresh highlights and sounds exactly
  once, including when both `scanner.rank` and `scanner.hit` arrive.
- Update the [Scanner Board definition](../../CONTEXT.md),
  [Scanner guide](../../engine/internal/scan/README.md) and
  [UI guide](../../ui/README.md) when shipping the behavior.

## Verification

- Extend [poller tests](../../engine/internal/scan/multipanel_test.go) and
  [recovery tests](../../engine/internal/scan/recovery_test.go) with a fake
  clock and feed. Cover all modes, off-page rows, a stale pre-open price,
  cache delays, partial batches, REL VOL warm-up, a failed source, timeout,
  retry, cancellation and reopening after an empty or nonempty refresh.
  Verify that a second Scanner retains independent results and alerts.
- Exercise command rejection, duplicate requests, a slow WebSocket client,
  reconnect, filter changes and session rollover. Assert that failed or
  stale work cannot clear a board or write a checkpoint. Check History
  and sound separately for quiet rows, late matches and requalification.
- Extend [store tests](../../ui/src/data/ScannerStore.test.ts),
  [panel tests](../../ui/src/chrome/panels/ScannerPanel.test.tsx) and the
  [two-Scanner browser test](../../ui/e2e/scanner-multipanel.spec.ts).
  With controlled quotes, select a row and leave a second hit unread.
  Click Refresh twice. Verify one request, both marks during the wait,
  their removal on success and their survival on failure. Repeat with no
  matches, then introduce one live hit. Verify Following and linked focus.
- Run focused Go tests for scan, uihub and store, race tests, vet, lint,
  build and `gen-ts-check`. Run UI install, lint, tests, typecheck, build
  and the focused Playwright checks. Follow the
  [validation guide](../../AGENTS.md#validation) for the implementation.

## Rollout and rollback

Ship the engine and UI together. The main risks are treating incomplete
data as an empty board and replaying or losing alerts on a slow connection.
Exercise both with controlled data before release. No workspace or database
schema migration is needed. Rolling back the feature restores the previous
controls and polling behavior. A completed refresh has already replaced
the board for that cycle. Existing Scanner History remains available.
