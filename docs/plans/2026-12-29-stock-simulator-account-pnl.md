# Match stock Simulator Account P&L to stock brokers

Show **Day P&L**, **Unrealized**, and **Realized** in the stock Simulator
Account header. Remove **Total P&L** from the header. An ordinary rollover
updates the P&L figures without resetting the account balance, positions,
orders, or history.

## Account behavior

| Field | Calculation | At the scheduled NYSE regular-session close |
| --- | --- | --- |
| Day P&L | Current equity less equity at the start of the cycle, or at funding if the account began during that cycle | Start a new baseline. Show `$0.00` before new activity when the baseline is available. Show `—` when it cannot be verified. |
| Unrealized | Marked P&L on open shares using their actual average entry price | Carry the accumulated open gain or loss forward and continue marking the position. |
| Realized | P&L from partial and full exits during the current cycle. Use the rollover mark for carried shares and fill prices for shares added or opened during the cycle. | Start at `$0.00`. Keep the new cycle's realized amount visible after the account returns flat. |

The exchange calendar sets the boundary at 4:00 p.m. Eastern on ordinary
trading days and at the scheduled early close on half-days. An execution at
the boundary or in after-hours belongs to the new cycle. There is no separate
weekend or holiday rollover. [Trading cycle calendar](../../engine/internal/session/calendar.go)

For example, buy 100 shares at $10 and carry them through a $12 close. At a
$13 mark after the close, Day P&L reads **+$100**, Unrealized reads **+$300**,
and Realized reads **$0**. After selling all 100 shares at $13, Day P&L and
Realized both read **+$100**, and Unrealized reads **$0**. The trade's full
gain remains **+$300** in Trade History.

If the Simulator misses a close or lacks a usable mark, show `—` for Day P&L
when its baseline is unavailable. Realized can still show a dollar value while
all closed shares have a known basis, including `$0.00` when there were no
exits. Once an exit depends on an unknown basis, show `—` for Realized through
the end of that cycle. New market prices cannot establish an earlier close.

Continue using the existing Reset balance operation to end the current funding
period and clear its history. Keep the since-reset accounting needed by the
Simulator. This change applies to the built-in stock Simulator. Historical
close backfill, execution rules, and changes to the other venues are out of
scope.

## Current behavior

- The Account header reads the Simulator's since-reset `paper.total` and
  `paper.realized`. Other stock accounts use the close-to-close Realized
  projection. The Simulator already calculates its own close-to-close Day
  P&L and engine-marked Unrealized value. [Account panel](../../ui/src/chrome/panels/AccountPanel.tsx) · [Simulator account](../../engine/internal/broker/sim/stock.go) · [Account projection](../../engine/internal/uihub/map.go)
- The stock Simulator advances and publishes its day baseline from a timer
  even with no market events. Submit, book, and trade callbacks also check
  the boundary before matching. Replace and Flatten can match before the
  timer runs without first advancing the baseline. [Simulator order paths](../../engine/internal/broker/sim/stock.go) · [Matching and timer](../../engine/internal/broker/sim/stock_match.go)
- The shared execution cycle checkpoint is written on the core's close
  timer. Recovery skips fill replay when that checkpoint is missing, which
  can lose a Simulator's same-cycle Realized amount after initial funding or
  Reset balance. Older Simulator checkpoints store aggregate day equity and
  the latest mark per symbol. Those values cannot always recover an individual
  symbol's rollover basis. [Cycle recovery](../../engine/internal/exec/core.go) · [Simulator checkpoint](../../engine/internal/exec/paper.go)

## Implementation

1. Keep the Simulator's current-cycle Realized and per-symbol signed position
   basis in its existing durable account checkpoint. The state must record
   which bases are known and whether an exit has made the realized total
   unavailable. At rollover, seed carried positions with the same eligible
   close marks used for the Day P&L baseline. Start current-cycle Realized at
   zero. Check rollover before every path that can match a fill, including
   Replace and Flatten, so all fills use the correct cycle even before the
   periodic timer fires. [Stock Simulator](../../engine/internal/broker/sim/stock.go) · [Matching](../../engine/internal/broker/sim/stock_match.go)
2. Use the stock close-to-close ledger's signed average-cost rules for adds,
   reductions, shorts, and reversals. If a fill closes and reverses a position,
   realize only the reducing shares and give the new position the execution
   price as its basis. Update the cycle projection in the same SQLite
   transaction as the confirmed fill and account checkpoint, and restore it
   on a failed write. On funding and Reset balance, start with an empty,
   known projection. Preserve the existing average cost and realized gains
   for since-reset accounting and Trade History. [Stock cycle ledger](../../engine/internal/exec/cycle.go) · [Paper persistence](../../engine/internal/store/paper.go)
3. Restore a new-format checkpoint directly. For a legacy checkpoint, recover
   current-cycle activity using only fills for the active funding period,
   from the later of the cycle start and funding time, in timestamp and
   transaction order. Infer positions at the boundary from current positions
   and those fills. Replay from flat for symbols with no carried shares. For
   carried shares, require a verifiable close basis or mark that basis unknown
   and apply the missing-basis display rule. Persist the recovered projection
   without rewriting historical fills or trades. [Checkpoint format](../../engine/internal/exec/paper.go) · [Fill reads](../../engine/internal/store/exec.go)
4. Publish the Simulator's Day P&L, current-cycle Realized, availability, and
   cycle timestamp from the same committed account state. Map the Simulator
   amount to the existing account-level Realized field. Add an optional
   availability flag to the Go wire type and regenerate the TypeScript
   contract with `gen-ts`. Update the Account header to use that field,
   remove the Total P&L cell, and keep the Simulator's engine-marked
   Unrealized and valuation warnings. Apply the same projection to initial
   snapshots, streaming updates, and balance reset. [Core projection](../../engine/internal/exec/core.go) · [Wire types](../../engine/internal/uihub/wsmsg/payloads.go) · [Account header](../../ui/src/chrome/panels/AccountPanel.tsx)
5. Update the [user guide](../../README.md), the [UI guide](../../ui/README.md),
   and the [execution guide](../../engine/internal/exec/README.md) with the
   new header and cycle behavior.

## Verification

- Use a controlled clock to verify normal and early closes, including an
  open long or short, a flat account with prior realized gains, and an idle
  account without feed activity. Verify an after-hours fill from Replace or
  Flatten before the timer runs. [Simulator tests](../../engine/internal/broker/sim/stock_test.go)
- Verify adds, partial exits, full exits, and reversals. Check that unknown
  carry bases affect Realized only when used in a reduction, and that later
  quotes do not fabricate an earlier basis. Test same-cycle restart after
  funding or Reset balance, restart across a missed close, legacy recovery,
  and storage failure during rollover or a fill. [Simulator tests](../../engine/internal/broker/sim/stock_test.go) · [Reset persistence tests](../../engine/internal/store/paper_reset_test.go)
- In the streaming browser fixture, give Day P&L, current-cycle Realized, and
  the since-reset values distinct amounts. See the three agreed fields and
  the carried Unrealized through a close without refreshing the page. Verify
  `—` for unavailable amounts and that history persists across rollover and
  clears on Reset balance. Check reconnect and venue switching. The fixture
  must include persistent stock Simulator account data because the standalone
  demo uses the in-memory Simulator. [Account browser tests](../../ui/e2e/account-columns.spec.ts)
- Run focused Go tests and race tests for the Simulator, execution, storage,
  and account projection, plus `gen-ts-check`, UI install, lint, typecheck,
  tests, build, and the Account browser checks. Require passing hosted CI for
  the pushed implementation. [Validation guide](../../AGENTS.md#validation)

## Rollout and rollback

Deploy the engine and UI together. The added checkpoint data belongs to the
existing funding period and requires no SQLite schema change. Reverting the
implementation restores the previous Account header. The older engine can
read the existing balance and history fields. If it rewrites the checkpoint,
the next upgrade uses the legacy recovery path.
