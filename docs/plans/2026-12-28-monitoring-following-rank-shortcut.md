# Monitoring chart ranks and Main shortcut

Show which Scanner or Watchlist rank each Monitoring chart is displaying.
Click the rank to find the source row. Double-click it to load the chart's
symbol in Main through a Link Group chosen in the Monitoring Top Bar.
Move the TradingView credit from the chart to **Settings → About**.

## Scope

Apply the rank badges and shortcut to the built-in stock Monitoring Workspace
and its selected source panel. Use the existing stock Following rules for
ranking, paging, and chart assignment. Apply the attribution change to every
Chart Panel that uses Lightweight Charts.

## Behavior

### Rank badges

- Put a small numbered button in the lower-left of each eligible Chart Panel,
  just above the time axis. Put the matching number beside the ticker inside
  the source table's **Symbol** cell. Keep the cell compact and accommodate
  ranks with more than one digit.
- The number is the symbol's rank in the order Following uses. If PPBT moves
  from rank 3 to rank 1 and remains eligible, it stays on its chart and the
  badges change to `1`. A Scanner sorted by **Trades/min** still follows the
  last ordinary sort. Watchlist ranks use saved manual positions across the
  whole list. With four pinned charts, page two shows ranks 5–8, even when the
  table is sorted by a column.
- Show badges for eligible symbols currently displayed on pinned charts.
  Hide a badge while its chart is empty, linked, or holding a symbol outside
  the current Following set. Also hide badges while Following is off or
  waiting for valid source data. Other rows in the source table show their
  usual ticker.

### Find the source row

- Single-click the chart's rank to open the source tab if it is hidden,
  select the matching full symbol using the source table's row-click behavior,
  and scroll it into view. This moves the existing selection and acknowledges
  new Scanner hits the same way a row click does.
- Use the exact Scanner Panel selected for Following, including a saved
  Scanner Source in another open workspace. If its window is closed, name
  that workspace in a short message. Request foreground focus for an open
  external source through the browser when it permits it.
- When the trader selects **Use this Watchlist**, remember that panel as the
  reveal destination. If it is removed or an older workspace lacks a saved
  destination, use an existing Watchlist tab in Monitoring. If none is
  available, tell the trader to open a Watchlist in Monitoring. When a refresh
  removes the requested row, report that the symbol is no longer in the source.

### Load in Main

- Put a compact **Main · Blue** picker beside **Following**, with the selected
  color and name. Save one choice for the Monitoring Workspace. Every chart
  rank button uses that choice and shows it as a small dot. Before the first
  choice, use **Main · Choose group**. A double-click in that state opens the
  Top Bar picker and choosing a color configures subsequent double-clicks.
- Double-click the chart badge to load the displayed symbol through the
  chosen Link Group and bring Main forward. The focus change reaches panels
  that already belong to that Link Group. If Main was closed, deliver the
  symbol after it has restored its workspace.
- Defer row reveal long enough to distinguish a single click from a
  double-click. Cancel the pending reveal when the double-click is recognized.
  Bind each gesture to the symbol visible when it starts. If the chart changes
  symbols between clicks, require a fresh gesture.
- Double-clicking a numbered Watchlist row with a color loads it through
  that panel's Link Group and brings Main forward. Scanner rows already use
  their own Link Group and bring Main forward. The Top Bar choice applies to
  chart-badge shortcuts.

## Current code

- Following keeps eligible symbols in their current slots, fills vacancies
  from the ranked set, and pages through the Watchlist's saved order.
  Scanner can hold unmatched chart symbols when results are thin. The UI
  coalesces assignment patches and can apply them after a rank change.
  [Following planner](../../ui/src/chrome/scannerSync.ts) ·
  [Workspace controller](../../ui/src/chrome/AppShell.tsx) ·
  [Scanner Trades/min](2026-12-04-scanner-trade-rate.md) ·
  [Watchlist pages](2026-11-30-watchlist-following-pages.md)
- Scanner double-click already focuses a Link Group and activates Main.
  Watchlist double-click currently changes the linked symbol in place.
  Link Group messages reach open windows. Main restores its saved groups
  during workspace startup, so a window that opens after the broadcast may
  miss the symbol or restore a previous one.
  [Scanner panel](../../ui/src/chrome/panels/ScannerPanel.tsx) ·
  [Watchlist panel](../../ui/src/chrome/panels/WatchlistPanel.tsx) ·
  [Link Groups](../../ui/src/chrome/linkGroups.ts) ·
  [Window activation](../../ui/src/chrome/windows.ts)
- The chart constructor uses the Lightweight Charts default attribution
  logo. Settings already has an About section. The locked version is 5.2.0.
  [Chart Panel](../../ui/src/chrome/panels/ChartPanel.tsx) ·
  [About](../../ui/src/chrome/AboutSection.tsx) ·
  [Lockfile](../../ui/package-lock.json) ·
  [TradingView attribution options](https://tradingview.github.io/lightweight-charts/docs/5.2/api/interfaces/LayoutOptions#attributionlogo)

## Implementation

1. **Move attribution.** Add the versioned upstream notice, a clickable
   link to TradingView, and access to the library's license in **Settings →
   About**. Include readable notice and license files in the app build so the
   embedded UI serves them locally. Set `layout.attributionLogo` to `false`
   when creating the chart after the About credit is present.
   [Upstream notice](https://github.com/tradingview/lightweight-charts/blob/v5.2.0/NOTICE) ·
   [Upstream license](https://github.com/tradingview/lightweight-charts/blob/v5.2.0/LICENSE) ·
   [UI build and embedding](../../engine/Makefile)
2. **Derive one badge mapping.** Return the relevant symbols with their
   ranks from the existing Following planner. Match that ranking to the
   pinned panels' applied full symbols before deriving chart and row badges.
   Reuse the panel runtime subscriptions to publish changed badge values
   without recreating Chart Panels or involving the chart tick-rendering
   path. For an external Scanner, share the current snapshot with its exact
   workspace and panel. On source-window startup, request the current
   snapshot. Clear remote badges when the binding ends or Monitoring goes
   away.
   [Following planner and panel runtime](../../ui/src/chrome/scannerSync.ts) ·
   [Workspace controller](../../ui/src/chrome/AppShell.tsx) ·
   [Panel frame](../../ui/src/chrome/PanelFrame.tsx)
3. **Wire chart and row interactions.** Render the rank button above the
   chart canvas and the compact prefix inside each source Symbol cell. Reveal
   the correct Dockview tab, then select and scroll to the row when its
   panel is mounted. Recheck source identity and full symbol before acting
   on a queued reveal. Show brief feedback when the target is unavailable.
   Use a native button with an accessible label. Keep click timers scoped to
   the current chart symbol and clear them when the badge unmounts.
   [Chart Panel](../../ui/src/chrome/panels/ChartPanel.tsx) ·
   [Scanner panel](../../ui/src/chrome/panels/ScannerPanel.tsx) ·
   [Watchlist panel](../../ui/src/chrome/panels/WatchlistPanel.tsx)
4. **Configure and deliver Main navigation.** Reuse the four Link Group
   swatches in the Top Bar. Save the destination color and the Watchlist
   panel reference as optional Monitoring Workspace settings. Use existing
   workspace saves so changes survive source switches and reopening. Older
   layouts start with the color unset and use the local Watchlist fallback.
   Portable layout exports continue to carry Following's enabled intent as
   the portable Following setting. Reuse Main activation and Link Group
   focus. Deliver a pending stock symbol and group to Main once its restored
   workspace is ready. Use a short-lived browser handoff with a request ID
   so returning to Main later cannot replay a stale load. This is navigation
   between workspaces and uses the existing engine commands.
   [Top Bar](../../ui/src/chrome/TopBar.tsx) ·
   [Group picker](../../ui/src/chrome/GroupPicker.tsx) ·
   [Workspace store and schema](../../ui/src/chrome/workspace.ts) ·
   [Layout backup](../../ui/src/chrome/backup.ts) ·
   [Window activation](../../ui/src/chrome/windows.ts)
5. **Document the workflow.** Describe where to find attribution, how both
   sources assign ranks, how to configure the Main shortcut, and how to
   reveal a row or load the chart's symbol.
   [UI guide](../../ui/README.md) · [Workspace guide](../../ui/src/chrome/README.md)

## Verification

- **Ranking and state.** Cover stable chart positions on rerank, Trades/min
  table sorting, Watchlist absolute ranks after paging and reorder, empty
  and partial results, source changes, disconnect, and the delay before
  assignments apply. Verify that existing saved and imported layouts load
  with their other panels and settings.
- **Browser interaction.** Use controlled Scanner and Watchlist data with a
  populated chart grid. Check the inline badge at narrow widths, hidden
  source tabs, a Watchlist panel removal, and an external Scanner after it
  closes and reopens. Verify single-click reveal, double-click cancellation
  of reveal, failure feedback for a vanished row, and the correct target
  after a rank changes mid-gesture.
- **Main navigation.** Test selecting a Top Bar color, its persistence
  across restarts and source switches, and its use from multiple chart
  badges. Verify the exact symbol and color in an open or newly reopened
  Main window. Check grouped and ungrouped Watchlist row behavior and normal
  Scanner navigation. Verify native Main activation on owned Windows Chrome
  with demo data.
- **Attribution.** Verify the logo is absent from built stock and crypto
  charts and the About credit, local license, and TradingView link are
  accessible in the built app.
- **Build and rollout.** Run the focused UI tests and browser fixtures,
  clean UI install, lint, typecheck and build, and the repository checks.
  After implementation, wait for full hosted CI on the exact pushed
  `main` commit. To roll back the Monitoring shortcut, revert its UI and
  runtime changes and let older builds ignore the optional workspace
  settings. Keep the About credit wherever the chart logo is disabled.
  [Repository validation](../../AGENTS.md#validation)
