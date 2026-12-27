# Entry Value for stock positions and closed trades

Show the entry dollar amount for each row in the stock Positions and Trade
History tables for the selected Execution Venue.

## Behavior

| Account tab | Column order | Entry Value |
| --- | --- | --- |
| Positions | Qty → Avg → **Entry Value** → Unrl P&L | Average Entry Price × absolute number of shares still open |
| Trade History | Qty → Entry → **Entry Value** → Exit | Weighted entry price × total shares entered during the completed Position Cycle |

For example, buy 50 shares at $10, sell 25, buy 50 more at $12, then sell the
remaining 75. Once the trade closes, Trade History shows a single **$1,100.00**
entry value. If a fill reverses the position, its opening shares count toward
the next Position Cycle.

Use the underlying price and quantity for the calculation. Display positive USD
amounts for longs and shorts, with grouping separators and two decimal places.
Show `—` if the entry price or quantity is invalid or unavailable. Use numeric
sorting with unavailable values at the end, and the existing resize and auto-fit
controls.

## Implementation

1. Use the Account panel's selected market to include the column in Stocks
   mode. Put it after `avgPrice` in Positions and compute it from the row's
   signed `qty` and `avgPrice`. Share the calculation and USD formatter across
   both tables. [Account panel](../../ui/src/chrome/panels/AccountPanel.tsx)
2. Pass the selected market through both Trade History paths, including the
   stock Simulator's paged history. Put the column after `entryPrice`. The
   existing closed-trade row supplies cumulative opening shares as `qty`
   and the opening fills' weighted average as `entryPrice`.
   [Trade History](../../ui/src/chrome/panels/TradeHistoryTable.tsx) ·
   [Position Cycle aggregation](../../engine/internal/exec/roundtrip.go)
3. Use the existing table settings for width and sort. Give the new column a
   default width in older saved layouts and retain its saved width across market
   switches. When a saved Entry Value sort is unavailable in Crypto, use that
   table's default sort. Restore Entry Value sorting upon return to Stocks
   unless the user selected another sort. [Resizable columns](../../ui/src/chrome/panels/ResizableColumns.tsx)
4. Describe both calculations in the [Account panel guide](../../ui/src/chrome/panels/README.md).

## Verification

- Check open longs, shorts, fractional shares, a missing entry price, and a
  partial exit that reduces the open quantity. Exercise numeric sorting with
  different dollar magnitudes and unavailable values. [Account tests](../../ui/src/chrome/panels/AccountPanel.test.tsx)
- Check a closed short, a completed trade with multiple entries and exits, and
  an older row loaded from Simulator history. Verify the column in both Trade
  History paths. [Trade History tests](../../ui/src/chrome/panels/TradeHistoryTable.test.tsx)
- With a controlled workspace, load an older saved layout, resize and sort
  the new column, switch Stocks → Crypto → Stocks, and verify the stock column
  and its settings. Check that Entry Value is reachable in a narrow panel.
  [Account browser fixtures](../../ui/e2e/account-columns.spec.ts) ·
  [Validation requirements](../../AGENTS.md#validation)

## Rollout and rollback

Deploy with the updated UI. Entry Value uses existing position and history
fields. For non-Simulator Trade History rebuilt after a restart, a position
opened before the 20:00 ET replay boundary can have a misattributed row and
entry value. Roll back by reverting the UI change and reopening the workspace.
[Trade History recovery](../../engine/internal/exec/core.go)
