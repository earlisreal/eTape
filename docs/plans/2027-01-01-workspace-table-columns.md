# Customize Workspace table columns

Each Workspace table gets the same controls for resizing, moving, and showing
columns. The Panel Header’s settings gear opens **Columns**. Each table saves
its layout in its own panel instance and carries it through Workspace export
and import.

## Scope and starting points

| Panel | Tables | Existing column controls |
| --- | --- | --- |
| Scanner | Scanner results | Show, hide, and move metrics from a separate Columns menu. [ScannerPanel](../../ui/src/chrome/panels/ScannerPanel.tsx) |
| Scanner History | Scanner hits | Drag and keyboard reorder, resize, auto-fit, and reset through the gear. [ScannerHistoryPanel](../../ui/src/chrome/panels/ScannerHistoryPanel.tsx) |
| Watchlist | Watchlist | Show or hide metrics from a separate Columns menu. Row drag edits the saved Watchlist order. [WatchlistPanel](../../ui/src/chrome/panels/WatchlistPanel.tsx) |
| Crypto List | Crypto List | Sort by the fixed set of columns. [CryptoScannerPanel](../../ui/src/chrome/panels/CryptoScannerPanel.tsx) |
| Account | Open Orders, Closed Orders, Positions, Trade History, Fills | Resize and auto-fit. Each table saves its own widths across Execution Venues. [AccountPanel](../../ui/src/chrome/panels/AccountPanel.tsx) · [TradeHistoryTable](../../ui/src/chrome/panels/TradeHistoryTable.tsx) |
| Locates | Locates | Active and History show different rows in one shared table. [LocatesPanel](../../ui/src/chrome/panels/LocatesPanel.tsx) |
| Connection | Link latency | Fixed Link, Latency, and Min/Avg/Max columns. [ConnectionStatusPanel](../../ui/src/chrome/panels/ConnectionStatusPanel.tsx) |

The feature boundary is these 11 tables. Time & Sales and DOM Ladder have
dedicated Canvas layouts. Alerts and its History display cards. [Tape](../../ui/src/chrome/panels/TapePanel.tsx) · [DOM Ladder](../../ui/src/chrome/panels/LadderPanel.tsx) · [Alerts](../../ui/src/chrome/panels/AlertsPanel.tsx)

## Interaction

- Put one gear in each affected Panel Header. Open directly to **Columns**
  when the gear only contains column settings. Scanner’s gear opens a compact
  anchored settings dialog with **Filters** and **Columns**. Open to Filters on first use
  and remember the last tab while the panel is mounted. Filters use their own
  draft and **Apply** action. Columns take effect as each box is checked or
  unchecked. Escape, outside click, and Close dismiss the dialog and return
  focus to the gear when appropriate.
- The Account gear has a table picker for all five layouts. Preselect the
  visible lower table each time it opens. The order table above it and the
  lower table can be configured from the same gear. Locates shares a layout
  between Active and History, which use the same columns.
- Drag a header label to reorder. Show the insertion point and scroll when
  the drag reaches a viewport edge. Drop on a valid header to commit and
  use Escape or release elsewhere to cancel. On a focused label, use
  **Alt + Left/Right** to move it one place. Keep the focus on that label
  and reveal the column after it moves. A click or keyboard activation sorts
  existing sortable columns. Crossing the drag threshold suppresses the sort
  click, including when the move is canceled.
- Drag a header’s right edge to resize or double-click it to auto-fit the
  column. On the focused separator, **Left/Right** adjusts the width and
  **Enter** or **Space** auto-fits. Start with widths fitted to the panel.
  Widen using available space in neighboring columns down to their minimums,
  then add horizontal scroll. Preserve chosen widths as the dock changes
  size. Auto-fit measures the heading and currently rendered cells.
- Keep each table’s row identifier visible. Keep Symbol first in Scanner and
  Watchlist. Keep Account’s Open Orders actions and Positions Flatten in their
  trailing columns. Other required identifiers, including Market in Crypto List
  and Link in Connection, can move. List required columns as checked and
  disabled in the gear.
- Keep hidden columns’ positions and base widths. A header move changes the
  order of visible slots. Showing a hidden column restores its place and base
  width, subject to the viewport’s fit and minimum rules. **Reset columns**
  restores order, widths, and visibility for the selected table in one change.
- Keep sorting by a column that the user hides. Show **Sorted by [column]
  (hidden)** in the gear and offer the table’s default sort or, for Watchlist,
  **Return to saved order**. Omit the reset-sort action when the default is
  already active. Watchlist row drag is available from saved row order.
  Column visibility and layout resets update only column preferences. Scanner
  and Crypto List Following read their saved sorts, including Scanner’s
  distinction between Trades/min display sort and Following rank. Filters use
  the full metric data and trade export uses its full schema. [Scanner sort](../../ui/src/chrome/panels/ScannerPanel.tsx) · [Scanner Following](../../ui/src/chrome/AppShell.tsx) · [Crypto Following](../../ui/src/chrome/useCryptoFollowing.ts)

## Implementation

1. Add a shared layout controller and column definitions keyed by stable ID.
   Definitions carry the header label, default and minimum widths,
   and visibility and position constraints. Resolve the existing cell renderers
   by ID. Use one resolved list for the column group, sticky headers, every row variant, and
   empty-state spans. Extract Scanner History’s drag and keyboard behavior.
   Extend the existing resize helper to work from current visible neighbors
   and retain widths of hidden or temporarily unavailable columns. Commit on
   pointer release or a completed keyboard action, and clean up listeners and
   edge scrolling on cancel, tab change, or unmount. [Resize helper](../../ui/src/chrome/panels/ResizableColumns.tsx) · [History drag](../../ui/src/chrome/panels/useColumnDrag.ts)
2. Store optional `columnLayouts` in `PanelConfig.settings`, keyed by table ID.
   Each entry has an `order` list, a `hidden` list, and a `widths` map using
   stable column IDs. Normalize unknown and duplicate IDs, invalid widths,
   and locked columns. Fill in missing columns
   from the table defaults. Read existing `scannerColumns`,
   `watchlistHiddenColumns`, `scannerHistoryColumnOrder`,
   `scannerHistoryColumnWidths`, and Account’s five `*ColumnWidths` maps when
   the new entry is absent. Reuse their current defaults and saved order
   normalization, including Scanner’s position for a missing TPM column.
   Perform a lazy migration on the first table edit. An explicit default
   entry from Reset takes precedence over the legacy settings. Persist one
   fresh patch through `onConfigChange`. Keep live settings above Account’s
   tab bodies so edits to inactive tables are available when those tabs mount.
   Keep settings for stock-only Entry Value and Simulator-only Execution
   dormant when those columns are unavailable, and restore them on return.
   Use the workspace settings and structural backup paths already in use.
   [Workspace types](../../ui/src/chrome/workspace.ts) · [Settings patches](../../ui/src/chrome/AppShell.tsx) · [Layout backup](../../ui/src/chrome/backup.ts)
3. Add the shared Columns checklist and gear dialog using the existing
   header slots, anchored placement, and dismissible-layer behavior. Keep the
   gear out of Dockview’s drag gesture. Move Scanner’s Columns checklist into
   the existing Filters gear and give Watchlist a gear in the same header slot
   as its Columns button. Extend Scanner History’s gear from reset to the full
   checklist. Route Account’s gear to the named table picker. Add gear actions
   for Crypto List, Locates, and Connection, and pass Connection the panel
   settings and patch callback from its registry entry. Ensure the checklist
   can scroll inside a short window with Reset reachable. [Header slots](../../ui/src/chrome/panels/headerSlot.ts) · [PanelFrame](../../ui/src/chrome/PanelFrame.tsx) · [Dismissal](../../ui/src/chrome/controls/useDismissibleLayer.ts) · [Registry](../../ui/src/chrome/panels/registry.tsx)
4. Convert Scanner History first to verify the shared gestures. Convert
   Scanner and Watchlist to exercise legacy visibility and hidden sorting.
   Then convert the five Account tables, Crypto List, Locates, and Connection.
   In Account, render pending protection, Simulator results, and empty rows
   from the current visible columns. Use the current timestamp and price
   minimums where those cells need additional width. Update the Workspace and
   panel guides with the gear, keyboard controls, and reset behavior.
   [UI guide](../../ui/README.md) · [Panel guide](../../ui/src/chrome/panels/README.md)

## Verification

- Cover settings normalization and migration with old, incomplete, and
  malformed layouts. Reopen two independently configured instances, round-trip
  a layout through export and import, and verify table settings and unrelated
  panel preferences. Test a reset on migrated data so the old layout cannot
  return. [Backup tests](../../ui/src/chrome/backup.test.ts) · [Workspace tests](../../ui/src/chrome/workspace.test.ts)
- In browser fixtures, try the gear, visibility, mouse and keyboard resize,
  auto-fit, and drag separately. Assert that header and body cells match
  after moves, hides, restores, and resets. Verify row actions and selection,
  comparison of two instances, edge scrolling, focus retention, cancellation,
  and interaction in narrow docks and short windows. Use controlled updates
  to verify that incoming rows cannot break an in-progress gesture.
  [History fixture](../../ui/e2e/scanner-history.spec.ts) · [Scanner settings fixture](../../ui/e2e/scanner-settings.spec.ts) · [Resize unit tests](../../ui/src/chrome/panels/ResizableColumns.test.tsx)
- Hide the sorted column in Scanner and Crypto List and verify row order and
  Following chart assignments. Verify Watchlist keyboard and pointer row
  reorder after returning to saved order. Confirm Scanner’s Filters apply
  independently and Account trade exports include their full schema.
  [Watchlist columns fixture](../../ui/e2e/watchlist-columns.spec.ts) · [Crypto List fixture](../../ui/e2e/crypto-scanner.spec.ts)
- Open the Account gear with both sections visible. Edit and reset inactive
  tables, then open them. Check all five tabs, Stocks and Crypto, switching
  Execution Venues, conditional columns, pending protection rows, minimum-width
  sub-dollar prices, and Cancel, Edit, Resume, and Flatten using demo data or
  fixtures. Verify Locates Active and History share a layout and Connection’s
  gear controls Link latency. [Account columns fixture](../../ui/e2e/account-columns.spec.ts)
- Run focused UI unit and browser tests, lint, typecheck, build, and
  `git diff --check`. Verify hosted CI for the implementation commit.

## Rollout and rollback

Ship the 11 table conversions together once the shared interactions pass in
both Scanner and Account. The main risks are a gesture triggering a sort,
an inactive Account tab loading stale settings, and narrow docks clipping
controls. Cover them with the browser checks above. Keep saved layouts
compatible by adding optional settings and retaining the legacy values.
An earlier build can read those values from the same Workspace if reverted.
