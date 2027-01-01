# Move Add symbol into the Watchlist header

Put **Add symbol…** in a consistent place for empty and populated watchlists. Give the table the space currently taken by the body toolbar.

## Current behavior

- Watchlist rendered the same textbox in two body layouts. Enter trims the symbol and sends `WatchlistAdd`. An accepted reply clears the field. A rejected reply keeps the draft and shows a warning. Following and the shared column-settings gear render in the header. [WatchlistPanel.tsx](../../ui/src/chrome/panels/WatchlistPanel.tsx)
- A standalone docked panel hosts its header in the Dockview tab strip. A tab group has named tabs above the active panel's own header. PanelFrame provides a flexible controls slot that omits the panel title and a separate slot for actions. [PanelHeaderTab.tsx](../../ui/src/chrome/PanelHeaderTab.tsx) · [PanelFrame.tsx](../../ui/src/chrome/PanelFrame.tsx) · [headerSlot.ts](../../ui/src/chrome/panels/headerSlot.ts)
- The session label identifies the U.S. stock session reported by the Watchlist snapshot for **Session %** and **Session Vol**. Those cells already show dashes when values are unavailable. [WatchlistPanel.tsx](../../ui/src/chrome/panels/WatchlistPanel.tsx) · [UI guide](../../ui/README.md)

## Agreed design

- Order the header as Link Group, **Add symbol…**, Following when available, **Watchlist settings**, and Close. Keep **Columns** in the shared settings gear. Remove the visible **Watchlist** title from the panel header and keep **Watchlist** as the Dockview tab name.
- Let the textbox shrink with its panel. At widths where the textbox is too narrow to type in, show a **+** button with the accessible name **Add symbol to watchlist**. It opens and focuses the textbox. A successful add clears the field and leaves the popup open. Escape closes it and returns focus to **+**. Clicking outside closes it.
- Remove the row above the table. Put the snapshot's session name in the **Session %** and **Session Vol** column-header tooltips whenever that session is known. Make the session available to assistive technology. Keep the empty-state guidance and the Link Group hint.
- Scope the work to the Watchlist UI. Reuse the existing add command, session values, saved layout format, Following controls, and column settings.

## Implementation

1. Enable the flex header-controls slot in the Watchlist registry entry and retain its header-actions slot and registered title. Render one active add field through the controls slot. Keep its draft and submission handler in WatchlistPanel across list updates and width changes. Use the existing inline fallback when WatchlistPanel is mounted without a PanelFrame. [registry.tsx](../../ui/src/chrome/panels/registry.tsx) · [WatchlistPanel.tsx](../../ui/src/chrome/panels/WatchlistPanel.tsx)
2. Base the compact fallback on the space available in the panel header. Measure where the inline textbox stops being usable with Following and Columns present. Keep the popup outside the clipped dock header and within the owning window. Reuse the existing dismissal behavior and verify it in a popout. Keep the controls reachable at the smallest supported dock width. [PanelFrame.tsx](../../ui/src/chrome/PanelFrame.tsx) · [global.css](../../ui/src/global.css) · [useDismissibleLayer.ts](../../ui/src/chrome/controls/useDismissibleLayer.ts)
3. Remove the two body textbox placements and the session label row. Add the snapshot session to the visible session columns' header descriptions while preserving their sorting hints. Update the Watchlist instructions for the textbox, the compact button, and the session tooltips. [WatchlistPanel.tsx](../../ui/src/chrome/panels/WatchlistPanel.tsx) · [UI guide](../../ui/README.md)

## Verification

- Extend the Watchlist tests to verify that there is one textbox inline or in the open popup. Verify that Enter sends the same command and accepted and rejected replies still handle the draft correctly. Check the session tooltips with a known session, a closed session, and a missing snapshot. [WatchlistPanel.test.tsx](../../ui/src/chrome/panels/WatchlistPanel.test.tsx)
- Use a browser test with fixture data and a real Dockview divider. Check the header in standalone and tabbed panels, the first add from an empty list, and sizing around the compact fallback. Type symbols and select text by dragging to catch hotkey interception or unintended tab dragging. Verify repeat adds and dismissal in compact mode. Confirm Following, Columns, and Close remain usable and the popup fits in a narrow panel and a popout. [Watchlist columns browser test](../../ui/e2e/watchlist-columns.spec.ts) · [Dockview resize example](../../ui/e2e/chart-timeframes.spec.ts)
- Run the focused Watchlist and AppShell tests, the applicable Watchlist browser tests, lint, type checking, and the UI build. Check that an existing saved layout still loads with its Watchlist settings. [UI guide](../../ui/README.md) · [Repository validation](../../AGENTS.md#validation)

## Rollout and rollback

Ship as a UI release using the existing workspace and engine contracts. Revert the UI and guide changes to restore the previous placement if needed. Saved workspaces require no migration.
