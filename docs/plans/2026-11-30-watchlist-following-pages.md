# Watchlist Following pages

Browse the shared Watchlist in batches from **Following** in Monitoring and
other stock workspaces. Use **Previous** and **Next** to move through the
saved Watchlist order without dragging rows. The page counter shows the
current page and total. The arrows wrap between the first and last pages.

- Each page holds one symbol per pinned Chart Panel. A short last page clears
  the extra charts. When membership or the number of pinned charts changes,
  keep the current page number or move to the last available page.
- Save the page per workspace. Resume it after reopening the workspace,
  toggling Following on, or returning from Scanner. Turning Following off
  holds the current charts. Show paging controls when the selected source is
  an active Watchlist with symbols and at least one pinned chart.

## Implementation

The [Following planner](../../ui/src/chrome/scannerSync.ts) previously selected
the first batch from the Watchlist. Give it the requested page and reuse its
chart assignment rules on that slice. The
[workspace shell](../../ui/src/chrome/AppShell.tsx) saves navigation and
revalidates the current page, membership, and chart slots when applying a
queued batch. The [Top Bar](../../ui/src/chrome/TopBar.tsx) owns the controls.
The [UI guide](../../ui/README.md) describes the flow.

## Validation and rollout

- Exercise paging, short pages, saved position, reconnect, and workspace
  isolation with [browser fixtures](../../ui/e2e/watchlist-following.spec.ts).
  Check page clamping as the number of pinned charts changes in the
  [planner tests](../../ui/src/chrome/scannerSync.test.ts).
- The optional workspace field defaults to page 1 in existing workspaces.
  Structural layout exports carry Following's enabled setting. An older
  build follows the first batch and can still open the workspace.
- Revalidate membership on the current connection before clamping the page
  or clearing chart slots so a disconnect cannot reset the saved position.
