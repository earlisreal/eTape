# Persistent stock paper account and realistic fills

Approved on 2026-12-20. Implemented in eTape. The
[Simulator reset plan](2026-12-22-simulator-history-reset.md) supersedes the
history and reset behavior below.

Practice in eTape’s built-in U.S. stock Simulator using live OpenD data.
Keep the account until an explicit reset, make resting limits respond to
Time & Sales, and preserve enough execution detail to review trades in
eJournal later. Keep synthetic demo data isolated. Leave broker-hosted
paper accounts, live trading, perpetuals and eJournal itself unchanged.

## What Earl sees

- **Settings → Venues & creds → Simulator → Realistic fills** defaults on
  for existing and new stock simulators. On uses Level 2 and Time & Sales.
  Off uses Level 2 alone for matching. Save and restart the engine to switch,
  as with slippage and fill latency. Show the running setting and any pending
  change. Switching preserves the account and history.
- **Account** shows total P&L since reset, its realized and unrealized
  components, and separate Day P&L. For example, $300 realized and a $50
  open loss give **+$250 since reset**. Open Orders details show estimated
  shares ahead when known and explain waits for data. Fills identify the
  mode and source, including forced exits. Keep queue estimates off charts.
- **Trade History** opens on the current period. Select an archived period
  by date to browse trades, inspect their fills and export them. A period
  runs from initial funding or one reset to the next. Earlier simulator
  records remain available as **Legacy history**.
- **Reset balance** names the simulator, lists the positions to close and
  explains forced exit prices and the new starting amount. It works outside
  trading hours or without market data. Only Reset may force an exit.

## Why offer both modes

The [stock broker](../../engine/internal/broker/sim/sim.go) already walks
the opposite book and supports limits, partials, latency and slippage. It
currently reports one weighted fill per walk. A plain resting limit waits
for the opposite quote to cross. The [market-data bridge](../../engine/cmd/etape/main.go)
passes a price mark and book snapshots to the simulator, so a seller trading
into a resting bid can leave the simulated buyer unfilled.

An exploratory comparison covered four premarket dates, 58 symbols and
22,536 hypothetical orders. The table counts orders that received
**at least one share** in this sample.

| Time after submission | Book only | Book plus tape | Additional orders with a fill |
| --- | ---: | ---: | ---: |
| 1 second | 425 (1.9%) | 845 (3.7%) | 420 |
| 5 seconds | 2,593 (11.5%) | 3,509 (15.6%) | 916 |

The comparison placed independent 100-share buys at the bid and sells at
the ask every five seconds with zero added latency and slippage. It used
42 sealed [recording segments](../../engine/internal/tickstore/README.md)
without recorded gap markers. Each sample required an accepted live print
in the preceding five seconds, a valid two-sided book received within one
second of entry, and continued book observations on the same connection.
The comparison used local receipt order and credited a crossing opposite
quote in both modes. The second mode also counted qualifying later prints
using the queue rules below.

Of the 916 extra orders at five seconds, 856 reached all 100 shares.
Another 460 orders got their first share sooner with the tape, though
both modes eventually filled at least one share within five seconds.
Ignoring the first 250 ms of tape still added 3.8 percentage points.
Restricting the sample to continuously active books with updates at least
once a second and ordered prints gave 19.9% versus 26.4% over 8,794 orders.

These are rule estimates. Coverage can be incomplete, the archive contains
only the best bid and ask, and actual queue priority is unknown. The sample
cannot establish regular-hours results, a personal fill rate, broker accuracy
or engine latency. A small immediately marketable order with sufficient
untouched size should get the same price in both modes.

## Matching rules

### Shared by both modes

1. Keep existing order admission, short capacity, risk sizing and protection
   ownership. Apply the configured latency before matching. A triggered stop
   uses the existing Last-Eligible Price rules. Its child can take available
   liquidity, but the triggering print cannot also fill a newly resting child.
2. Use the [exchange calendar](../../engine/internal/session/calendar.go).
   Resolve AUTO at admission. Match regular-hours orders during RTH and allow
   eligible limits in premarket and after-hours. Restrict market orders to
   RTH. Retain the UI’s extended-hours market-to-limit pricing. Expire ordinary
   DAY orders at the applicable regular close or extended data close, including
   early closes. Respect earlier deadlines for held orders and linked children.
   GTC can wait across eligible sessions within an engine run. No overnight
   matching. Positions may carry across dates.
3. Walk available asks for BUY/COVER and bids for SELL/SHORT, best price
   first. Apply configured adverse slippage per level before checking the
   limit. Book each price level separately under the same order. For example,
   100 at $5.00 and 100 at $5.01 produce two fills and a $5.005 order average.
   Record zero fees. Preserve quantity precision and round only for display.
4. Share available size across competing orders at this simulator, with
   price priority then arrival order. Debit a level once. Repeated snapshots,
   unrelated level changes and price marks cannot replenish it. Credit
   observed replenishment at that price. Never consume another venue’s size
   or mutate the displayed book. Check FOK against the available total before
   spending any size. IOC cancels the unfilled remainder after its one
   eligible attempt. Neither joins a passive queue.
5. Retain demand for the required data while orders work, even when the
   symbol leaves every panel. Retain mark coverage for open positions.
   Release unused subscriptions through the existing quota manager. Pause
   affected matching on missing depth, a data gap, lost coverage, a known
   suspension or an unusable book. Show why and keep cancellation available.
   On recovery, rebuild from current verified data. Never award fills for
   the interruption or use cached prints to catch up.

### Additional matching with Realistic fills on

[OpenD depth](https://openapi.moomoo.com/moomoo-api-doc/en/quote/update-order-book.html)
gives aggregate U.S. size at each visible price.
[Trade reports](https://openapi.moomoo.com/moomoo-api-doc/en/quote/update-ticker.html)
provide price, size, sequence, direction and condition. Use these to estimate
priority conservatively. A paper order has no known place in an exchange queue.

- At the first eligible resting opportunity, put displayed same-side shares
  at the limit ahead of the order. Track earlier simulated orders in the
  same queue. A genuine improvement inside a verified spread can start with
  zero displayed shares ahead. Wait for coverage when a limit lies beyond
  visible depth. Later displayed additions queue behind existing orders.
  A canceled quote or a size decrease alone earns no fill. Repricing or
  increasing size rejoins at the back. Reducing quantity preserves priority.
- Count unique, positive, live, post-arrival trades with a known opposing
  aggressor. Use eligible regular trades, sweeps and qualifying extended-hours
  prints. Exclude flagged odd lots, neutral, auction, late, corrected, cached,
  replayed and unknown reports. Use the engine’s normalized reports regardless
  of the Time & Sales panel’s display filters. Keep mark and stop eligibility
  unchanged.
- At the limit, spend volume first on shares ahead, then on resting orders.
  A qualifying trade strictly through the limit clears the estimated external
  queue there. Fill at the resting limit with at most the available print
  volume. Share that budget across prices and orders once. Do not apply extra
  slippage to passive fills. A new marketable opposite book can still fill
  the remaining quantity. Stop matching an order at its final share.

| Independent 200-share buys at $5.00, each behind 500 displayed shares | Result while the ask stays above $5.00 |
| --- | --- |
| Sellers print 500 at $5.00 | Queue ahead reaches zero. All 200 remain. |
| Sellers print 650 at $5.00 | Fill 150 at $5.00. Leave 50 working. |
| A seller prints 80 at $4.99 | Fill 80 at $5.00. Leave 120 working. |
| The bid disappears without a qualifying print | No fill. |

Reverse these examples for sells. With Realistic fills off, all four orders
remain unfilled unless the opposite book becomes marketable.

## Account lifetime and reset

The [startup path](../../engine/cmd/etape/boot.go) currently funds a new
in-memory account on every launch. [SQLite](../../engine/internal/store/exec.go)
already stores individual fills alongside execution events. The current
[recovery path](../../engine/internal/exec/core.go) rebuilds Trade History
from the 20:00 ET boundary and can lose an earlier opening leg. Past resets
and venue-wide Flatten can clear positions without closing fills. Start the
first durable period at the configured balance and keep legacy fills separate.
Reconstructing a balance from those older records would be unreliable.

### Normal operation and restart

- Maintain one active period per configured stock simulator. Restore cash,
  original funding, realized P&L, signed shares, average entry, opening times,
  open Position Cycles, and the last recorded marks with timestamps. Editing
  starting balance affects the next reset. It never rebases an existing account.
- Compute equity as cash plus signed marked position value. Since-reset P&L
  is equity less initial funding. Keep eTape’s average-cost realization on
  partial exits. Show saved marks as stale until refreshed. With no mark,
  flag valuation as incomplete. Saved marks cannot authorize ordinary fills.
- Preserve the [daily account convention](../adr/0005-link-group-owned-execution-venue.md).
  Checkpoint the daily baseline at funding and each scheduled NYSE close.
  Replay only subsequent fills. If a close occurred offline, use a verified
  date-matched close for carried shares or show Day P&L as unavailable until
  resolved. Never overwrite since-reset cost or profit at rollover.
- Restore the account before reconciliation. Cancel outstanding simulator
  orders, including GTC and partial remainders, with durable reasons. Keep
  confirmed fills. No trading while the engine is down. Recover eligible
  engine-held fixed stops paused for reconciliation and manual Resume.
  [Trailing stops](../adr/0009-trailing-stop-position-and-engine-lifetime.md)
  retire at shutdown. Flag unprotected positions. Closing a panel or
  reconnecting a browser does not cancel orders or reset the account.
- Use normal journaled simulated exits for ordinary Flatten and Flatten All.
  Respect reducing commitments, remaining shares, session and liquidity.
  Show outstanding shares after a partial exit.

### Reset balance

1. Confirm the running venue and effective funding amount. Serialize and
   durably identify the attempt for that venue. Block competing actions,
   cancel working orders, held entries, adds, protection and their children,
   and reconcile in-flight fills before computing the remaining exposure.
   Keep other accounts and global trading controls untouched.
2. Try available permitted book liquidity once for each remaining position.
   Immediately force any remainder closed, including the entire quantity
   when normal matching is unavailable. Use the latest trustworthy bid for
   a long or ask for a short, then the last saved eligible trade, then average
   cost. Record the price source, age when known, and **Forced reset** reason.
   For 60 available shares against 100, record 60 ordinary reset shares and
   40 forced shares. Never send a reset exit to an external broker.
3. Keep every execution in the old period. Include forced exits in archived
   P&L, exports and future eJournal performance by default. Flag the affected
   Position Cycle so its result is clear even in a list of closed trades.
4. After confirming flat positions and no pending orders, atomically archive
   the period and fund a new one with zero P&L. Publish success only after
   commit. Recover an interrupted reset by its attempt ID without repeating
   fills or funding. Storage or reconciliation failures must be visible and
   recoverable. Missing liquidity alone can never strand a reset.
5. Clear previous simulator markers and current-period totals in every window.
   Ignore stale responses and reconnect snapshots for the old period. Keep
   archived records browsable and other venues’ chart visibility unchanged.

## Implementation sequence

1. **Store and recovery.** Extend the [schema](../../engine/internal/store/schema.go),
   [execution writer](../../engine/internal/store/exec.go) and [execution core](../../engine/internal/exec/core.go)
   with durable account and period identities, reset state, order and execution
   IDs, and ordered recovery checkpoints. Commit the event, fill, accounting
   change and replay cursor together before publishing or exposing a broker
   snapshot. Reject duplicate executions and stale period writes before any
   projection changes. Keep one writer and avoid synchronous writes per quote.
   Update [cycle accounting](../../engine/internal/exec/cycle.go) and
   [round trips](../../engine/internal/exec/roundtrip.go) to carry opening legs
   across days. A reversal closes one Position Cycle and starts another with
   the excess shares. Link each quantity to its cycle while preserving one
   original execution. Test that replay never counts the same shares twice.
2. **Market data and matching.** Extend the [ordered execution events](../../engine/internal/md/execution.go)
   with level quantities and the needed [normalized tick](../../engine/internal/feed/feed.go)
   fields. Reuse [eligibility](../../engine/internal/md/eligibility.go), receipt
   ordering, coverage and gap handling. Wire simulator demand and matching in
   [engine startup](../../engine/cmd/etape/main.go) and the [stock simulator](../../engine/internal/broker/sim/sim.go).
   Keep matching off the droppable UI stream. Preserve live trigger ordering
   and the separate perpetual matching path.
3. **Settings and reset.** Carry an explicit stock fill mode through
   [configuration](../../engine/internal/config/config.go), [venue administration](../../engine/internal/venueadmin/venueadmin.go),
   [broker construction](../../engine/cmd/etape/boot.go), [commands](../../engine/internal/uihub/commands.go)
   and [Simulator settings](../../ui/src/chrome/exec/VenuesSection.tsx).
   Resolve missing stock settings to on and preserve an explicit off.
   Replace the current immediate reset success toast with confirmed progress
   and result. Coordinate cancellation and closing in the execution core.
4. **Account and history.** Extend [Go wire types](../../engine/internal/uihub/wsmsg/payloads.go)
   and regenerate [TypeScript](../../ui/src/gen/wsmsg.ts). Update the
   [account projection](../../engine/internal/uihub/map.go), [mirror](../../engine/internal/uihub/mirror.go)
   and [queries](../../engine/internal/uihub/query.go). Page older results by
   venue and period with stable sorting and IDs. Keep live snapshots bounded.
   Use durable IDs in [FillStore](../../ui/src/data/FillStore.ts) and
   [TradeStore](../../ui/src/data/TradeStore.ts) so identical same-millisecond
   partials remain distinct. Update [Account](../../ui/src/chrome/panels/AccountPanel.tsx),
   [Trade History](../../ui/src/chrome/panels/TradeHistoryTable.tsx) and
   [chart backfill](../../ui/src/chrome/panels/ChartPanel.tsx). Include dates
   for multi-day history. Keep archive pages separate from live stores.
   Use the current simulator valuation for since-reset P&L even when the
   existing Account strip holds its displayed equity while a position is open.
   Keep high-frequency state in imperative stores and coalesce UI updates.
5. **Analysis data.** Preserve account, period, Position Cycle, order and
   permanent execution IDs, stable sequence, UTC millisecond execution time,
   symbol, original side, shares, price, fees, effective model and version,
   latency, slippage and fill reason. Keep relevant book level or trade
   reference and queue evidence. For [Chart Risk Entry](../../engine/internal/exec/risk_entry.go)
   capture the sizing reference, original stop, budget and linked protection
   for each entry or add at dispatch. Keep subsequent changes separate.
   Never multiply one budget by the number of partial fills. Leave unknown
   manual risk empty.
6. **Export and later integration.** Scope the [export picker](../../ui/src/chrome/panels/ExportTradesPopover.tsx)
   and [CSV builder](../../engine/internal/exec/export.go) to the selected
   simulator period and date range. Preserve the existing leading CSV columns
   and carry simulator provenance including forced exits. eJournal’s Generic
   CSV parser currently ignores the external ID, so repeated imports can
   duplicate fills. Later, use stable source IDs and full timestamps for an
   idempotent, read-only import into a paper portfolio with period separation.
   Map BUY/COVER to BUY and SELL/SHORT to SELL. eJournal’s FIFO realization
   can differ during a partial exit. Reconcile at flat with all fills included.

## Verification and release

- Replay identical timed orders and market events in isolated instances of
  both modes. Compare no, partial and full fills, shares, first and final
  fill times, and weighted prices. Separate passive orders, immediately
  marketable orders and orders larger than displayed depth. Include long and
  short cases, replacement priority, multiple orders sharing one print or
  level, duplicate data, gaps, stale books, IOC/FOK, stops and early closes.
  Measure median and p95 processing latency separately from configured delay
  and time spent waiting for liquidity. Check sustained bursts for lost
  execution events or regressions in charts, tape and live trigger handling.
- Use temporary databases for migration, same-day and cross-day restarts,
  missing marks, adds, partial exits, reversals and same-millisecond fills.
  Interrupt a fill and each reset stage, redeliver events, retry from another
  window and verify one balance, one history and one new period. Check forced
  valuation for long and short positions with missing quotes and trades.
- In controlled browser fixtures, switch modes and restart, leave the symbol,
  reconnect, reset with an open trade, then browse and export both periods.
  Verify stale responses cannot restore old markers in a chart-only window.
  Check older layouts, saved widths and sorts, unrelated venues, demo isolation
  and the distinction between a normal Flatten and Reset.
- Run targeted Go suites, lifecycle race tests, `gen-ts-check`, applicable
  install, lint, type, UI and build checks, plus [hosted CI](../../.github/workflows/ci.yml).
  Use simulated orders only. Update the [user guide](../../README.md),
  [engine](../../engine/README.md), [execution](../../engine/internal/exec/README.md),
  [storage](../../engine/internal/store/README.md), [UI](../../ui/README.md)
  and [glossary](../../CONTEXT.md) with implemented behavior.
- Ship the additive database changes, engine and UI together. Back up the
  local database before migration. To roll back tape matching, switch off
  Realistic fills and restart. Keep the durable account and history. For a
  storage rollback, preserve the latest database and recover from a verified
  compatible backup before resuming practice. Older engines recreate balances
  at startup and cannot maintain the new periods.
