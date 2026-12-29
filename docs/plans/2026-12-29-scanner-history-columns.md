# Customize Scanner History columns

## Goal

Earl can resize and rearrange all seven columns in a Scanner History panel and
see hit times at a glance in `HH:mm` New York time. Each panel remembers its own
layout. The scope is the stock Scanner History table and its workspace settings.

## Interaction

- Start with **Time (ET)**, **Symbol**, **Price**, **Change %**, **Float**,
  **Session Vol**, and **TPM** in that order. Size the default Time column for the
  minute display. Fit default widths to the dock, then scroll horizontally when
  the minimum widths require more room.
- Drag a header's right edge to resize it. Use the Account tables' resizing
  rules. Widening borrows from nearby columns down to their minimum widths and
  adds scrollable width when necessary. Double-click the edge to auto-fit, or
  use the arrow keys on the focused resize handle.
- Drag a header label to move the column. Show an insertion line and scroll
  horizontally while the drag is held near either edge of the table viewport.
  Apply the order on drop. Escape or release away from the header cancels the
  move. Use **Alt + Left/Right** on a focused header to move it one position.
  Each column takes its width with it.
- Put **Reset columns** in the Scanner History settings gear in the panel
  header. It immediately restores that panel's default order and responsive
  widths.
- Display `09:42` in **Time (ET)** and show `09:42:18 ET` on hover. Hits in
  the same displayed minute still appear in newest-first order. The history
  query already uses the exact timestamp and row ID for ordering and paging.
  [History query](../../engine/internal/store/scannerhistory.go)

## Implementation

1. Define stable column IDs, labels, sizing, and cell renderers for all seven
   columns. Render the column group, sticky headers, and body cells from the
   same ordered definitions. Key widths and alignment by column ID so both
   follow the column after a move. Use a fixed-layout table inside the existing
   scroll container. Scope the sizing and insertion marker styles to History.
   [History panel](../../ui/src/chrome/panels/ScannerHistoryPanel.tsx) ·
   [Table styles](../../ui/src/chrome/panels/scanner.css) ·
   [Account table example](../../ui/src/chrome/panels/TradeHistoryTable.tsx)
2. Reuse `useResizableColumns`, `ColumnGroup`, and `ColumnResizeHandle`.
   Pass the display order into the width logic so resizing uses the current
   neighbors. Add a reset operation for the hook's local widths and overflow
   mode. Start reordering from the label and resizing from the separator.
   Track the insertion point during the drag, recompute it as the container
   scrolls, and stop the scroll loop when the drag ends or the panel unmounts.
   Keep keyboard focus on the moved header and reveal it when it moves out of
   view. [Resize controls](../../ui/src/chrome/panels/ResizableColumns.tsx) ·
   [Watchlist keyboard and drag pattern](../../ui/src/chrome/panels/WatchlistPanel.tsx)
3. Store order and widths in the History panel's settings. Normalize saved
   orders by dropping unknown and duplicate IDs and appending missing columns
   in default order. Use the resize helper's validation for saved widths.
   Keep the active layout in the panel and persist changes through the
   existing settings patch on completed mouse or keyboard actions. Register a
   header action for the settings gear and use a single patch to clear both
   layout preferences on reset. Workspace save, reopen, and layout export or
   import already carry panel settings. Scanner and date changes use the
   layout of the panel where they occur.
   [Panel registry](../../ui/src/chrome/panels/registry.tsx) ·
   [Header actions](../../ui/src/chrome/panels/headerSlot.ts) ·
   [Workspace settings](../../ui/src/chrome/AppShell.tsx) ·
   [Layout backup](../../ui/src/chrome/backup.ts)
4. Add an ET hours-and-minutes formatter for History hit cells. Use the
   exact hit timestamp for the tooltip and the existing clock formatter for
   its seconds. Describe resizing, moving, settings reset, and time display in
   the UI guide. [Clock formatting](../../ui/src/render/format.ts) ·
   [UI guide](../../ui/README.md)

## Verification

- Extend the [History browser fixture](../../ui/e2e/scanner-history.spec.ts).
  Resize by mouse and keyboard, reorder in both directions, drag to a column
  initially off-screen, and verify that a canceled drag keeps the saved order.
  Assert header and cell alignment and width after a move. Open Settings and
  reset, then verify the default order and widths after reopening the workspace.
- Verify two History panels can have different layouts. Switch the Scanner
  source and date, receive a live refresh, and reload the workspace. Check that
  the customized panel's layout survives and the other panel has its own
  layout. Round-trip a backup and load a layout from before the change with
  its other panels and settings. [Backup tests](../../ui/src/chrome/backup.test.ts)
- Check that hits seconds apart display the same minute, show their exact
  times on hover, and keep their order across **Older** and **Newer**. Check
  row selection and opening a symbol by double-click and Enter after a move.
- Run the focused resize and backup tests, the History and Scanner settings
  browser fixtures, UI lint, typecheck, build, and `git diff --check`. Verify
  hosted CI for the exact implementation commit.

## Rollout and rollback

Old workspaces get the default order and fitted widths on first open. The
layout preferences are optional, so an earlier app version can open the same
workspace with its original table layout. In narrow docks, check that the
resize handle remains reachable beside long header labels and that edge scroll
leaves enough room to reach both ends of the table.
