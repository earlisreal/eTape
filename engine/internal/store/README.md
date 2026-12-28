# Store

For the stock Simulator, one SQLite transaction commits the active period
checkpoint, execution events, fill identities and newly closed Position
Cycles. Reset deletes the selected venue’s execution journal, fills, trade
records, periods, and cycle checkpoint in the transaction that funds its new
account. History and export queries read the active period. Older archives
become inaccessible on upgrade and stay on disk until a confirmed reset.
The reset rejects venue IDs whose journal shows orders from another broker.

The execution store also persists close-to-close account-cycle checkpoints; `QueryCycleFills` returns one venue's boundary, carried quantities, and chronological fills.
It reads the optional pre-fill average entry price from each fill's own execution
event. Older fills may omit the reference.

SQLite journal, bars, execution state, settings, and event queries. Single writer owns writes; WAL permits readers; batching preserves order. At boot, `bars_10s` is pruned to the rolling calendar-day window configured by `[store].retention_days` (30 by default, 0 disables); large freelists reuse the existing conditional vacuum. `bar_archive_ranges` records successfully explored provider intervals, including empty results; `MissingRanges` merges overlapping/adjacent rows and returns only uncovered gaps without changing the compatible schema. Failure surfaces without recording coverage. Runtime DB stays under `~/.eTape/`. Test: `go test ./internal/store`.

Execution recovery computes the excluded archived Simulator venue and order
pairs once per read. Closed Orders loads complete histories for its candidate
IDs in journal sequence order, including reconciliation seeds and events
before the current trading cycle.

`scanner_history` keeps the first captured row for each Scanner, trading
cycle, and stock. Browsing and expiry use the row's New York calendar date.
On startup and after the ET date changes, expiry uses the 30th NYSE trading
date on or before today. Removing a Scanner leaves its rows available until
that cutoff. Scanner History uses local storage in both live and demo mode,
with demo recording into its isolated database.

The Scanner saves one current-cycle checkpoint per Top Gainers or Top Losers
panel in the scanner_boards table. The checkpoint records the filters and
last confirmed quote of each admitted symbol. It is separate from Scanner
History and is pruned as the trading cycle advances.

The 10s, 1m and daily bar archives store nullable Dollar Turnover. Rows from
earlier versions load with unknown turnover. Chart cache writes can fill the
amount on a matching row with the same OHLCV and preserve fresher candle data.
