# Execution Core

## MEXC perpetual paper execution

The perpetual Simulator has its own durable USDT ledger. Quantities on the
execution contract are native contracts. The venue validates the contract tick,
quantity step, direction, margin and leverage, and caps reductions at current
exposure. For Chart Risk Entry, the core persists the entry intent before
listening for a perpetual trade and revalidates against fair price. The entry
sends one GTC limit from the latest ask plus cushion or bid minus cushion.
After a partial fill the simulator records the filled exposure and stop
together. It evaluates stops against fair price, cancels the resting remainder
on the stop crossing, resizes coverage with fills and reductions, and restores
the ledger on startup. Working orders and open positions
retain their market-data demand independently of open panels. Equity Chart Risk
Entry continues to use its session-based lifecycle.

Auto leverage uses MEXC's published isolated risk tiers for contract-based
limits and regular taker fees. It maximizes contract count within the risk and
margin budgets and picks the lowest leverage for that size, up to the preset
cap. Its estimate reserves maintenance, liquidation and trading fees at a mark
past the stop by the greater of one tick and 0.10% of the entry. Engine admission
uses the previewed quantity and leverage as ceilings. It revalidates the armed
terms on activation and the simulator checks the resulting fill price. Missing
or unsupported tier data blocks Auto sizing.

MEXC paper and live expose both pending trigger prices. Amendments check both
observed prices and the pretrigger phase, then persist the new entry terms in
one event. The original budget, cushion recipe, leverage and direction govern
the amended size. Both trigger prices lock on limit dispatch. An edit to the
active stop preserves the confirmed coverage; the simulator saves the new
price under its ledger lock and live verifies the original MEXC position ID.

## MEXC Live Chart Risk Entry

An eligible trade triggers a regular GTC limit at the buffered bid or ask.
A fresh trade already at or past the trigger qualifies at arming. The engine
waits for a fresh two-sided book after a crossing if needed. Contract settings
refresh in the background for linked charts and armed entries. Admission and
dispatch use cached signed account data and current market prices. Auto sizes
at the configured isolated leverage within the preset cap and liquidation
buffer. Fixed leverage requires an exact match. At dispatch, sizing uses the
actual limit and can reduce the reviewed quantity.

When the entry triggers, eTape pauses it if fair price has crossed the stop.
The first reconciled fill and matching position create a separate fair-price
stop. The stop grows with confirmed fills and shrinks with reductions.
A protective crossing requests cancellation of any remaining entry and waits
for its final fills before closing the position. Its venue, account identity and
MEXC position ID bind the stop to that position cycle. Price checks run from
the engine's timer and after broker reconciliation.

The stop starts one journaled reduce-only market close at the trigger. It can
close while the engine is disarmed. A restart or disconnect that pauses the
order requires Resume in Account. An ambiguous exchange response stays pending
until reconciliation. MEXC code 6002 is a definitive opening rejection, including
when the engine recovers the recorded 6002 response from an earlier run.
A terminal close with remaining exposure produces an Account warning. A
flat or changed position retires the untriggered stop and requests cancellation
of the linked remainder.

## BingX Chart Risk Entry

BingX Virtual and Live use the same last-trade trigger and buffered bid/ask
GTC limit. Signed one-way account data comes from ordinary reconciliation.
Isolated margin mode, leverage, capacity and maintenance tiers are refreshed
in the background. Entry arming and dispatch use those snapshots, the current
mark, and the contract's configured leverage. The risk model includes taker
fees on both legs and liquidation clearance. Adds use the original
position's leverage and a separate budget.

A signed fill and matching signed position identify the original Position
Cycle. One engine-held mark-price stop covers that entire position. Same-side
fills grow its displayed size, and partial reductions shrink it. A linked add
persists its tighter stop price on the first confirmed fill. Incoming BingX
mark quotes prompt immediate evaluation, with a timer as backup. A crossing
cancels unsubmitted adds and resting entry remainders, then waits for the
managed orders to reconcile.
The journal sends one market close by exact position ID. A recent signed
one-way position snapshot supplies the close checks. Older data requires a
fresh read. On acknowledgement, the adapter records the broker-generated
order ID, and eTape publishes acceptance and starts fill reconciliation
without waiting for the next account poll. A missing reply leaves the submitted
close pending while that position remains open. A signed snapshot that proves
the original position is gone can retire the close without attributing a fill.

The stop remains eligible while the engine is disarmed. Restart and connection
gaps that pause the order require Resume on fresh position and mark data. The
stop retains its original venue and exact position ID across Link Group changes.
The live account acknowledgement covers this whole-position behavior.
[Plan and exchange verification](../../../docs/plans/2026-11-20-bingx-chart-risk-entry.md)

## Order book depth pricing

U.S. stock Book level recipes use the closest usable level on the selected
side of the current OpenD subscription. The engine resolves the child price
after a conditional trigger qualifies and persists that price with the
activation. Missing depth blocks an immediate submission or skips the held
opening. A confirmed protective exit uses a fresh qualifying crossing price
or its saved stop price when depth is unavailable. RTH Market on Trigger
continues to take precedence for stock Chart Risk Entry.

At activation, eTape-held stock Stop-Limits and Book level Trailing Stops
can use the selected side of a crossed book. Immediate Limits and held
Limit-if-Touched orders require uncrossed depth pricing.

## Trailing stops

`SubmitTrail` admits one reducing SELL/COVER strategy per venue and symbol.
Price and percent modes retain a favorable high/low watermark; Candle Trail
uses a trustworthy completed 10s, 1m, 5m, 15m, 30m or 60m reference. Stops only
tighten, with SELL rounded down and COVER up on the existing price grid.
Standalone sizing is a position percentage resolved to whole shares at trigger,
then frozen. A quote recipe latches in `WAITING_QUOTE` and reserves those shares
until a current acknowledged Book is usable. There is no market fallback,
repricing, chasing, automatic rearming or broker-native trailing order.

Trails select today's PRE/RTH/POST windows and expire at the scheduled last
selected close, including early closes. Feed gaps pause pretrigger evaluation
until explicit Resume. Flat, reversal, lost broker continuity, expiry and engine
termination retire the position-cycle-bound intent permanently. Graceful
shutdown requests child cancellation; crash recovery reconciles uncertain
children and never reposts a trail. Ordinary Disarm/day-loss controls leave
healthy reducing protection enabled; Cancel Protection and KillSwitch cancel
it without flattening.

Chart Risk Entry defaults to Fixed protection. A trailing preset retains the
chart-selected initial stop as a floor, sizes from the original cushion-adjusted
limits and reviewed quantity, and begins trailing after confirmed fills. Missing
trail references leave that fixed floor active. Partial fills grow only the
strategy's coverage; confirmed unrelated reductions retire owned shares before
independent additions. Triggering cancels remaining buying. Healthy uncovered
late fills receive separate linked LIMIT cleanup, with frozen main-child
quantities and quote reservations counted once.

An absolute position reduction arriving before a working linked exit's fill
temporarily blocks further exits and cleanup while a combined order/position
snapshot establishes ownership. The existing LIMIT and reservation remain.
Raced, failed or incomplete snapshots leave a visible attribution-pending
reason and require venue reconciliation; they never infer a match by quantity.
Confirmed terminal exits may be absent from open-order snapshots. Late fills
discovered during reconciliation require manual recovery.

Fixed protection cannot be converted in place. Cancel it, wait for confirmed
cancellation, then submit a separate standalone trail. Shared protection and
quantity guards reject overlapping or uncertain exits. `EditTrail` changes
parameters of an existing trail within its mode and cannot loosen the bound.
Trailing presets, including
zero-fill preparation and fixed fallback, expire across engine runs.

The execution writer owns prices, reservations, position cycles and durable
submission intent. Engine-owned Ticker/Book/K_1M demand survives chart closure;
Go-owned WebSocket projections expose state and reference snapshots. Validate
through `go test ./internal/exec` and lifecycle race tests; use sim/paper only.

## Protective price evidence

Engine-held protective stops use separate price evidence. Charts, alerts,
entries, simulation marks, manual exits and native broker stops retain their
reported prices. A price more than 1% (or two order-price increments) from the
accepted protective reference, or outside a coherent fresh book plus tolerance,
requires corroboration. Supporting book evidence admits a genuine gap immediately;
a distinct nearby eligible print can corroborate only without a usable contrary book.

An unresolved adverse crossing activates through the existing sizing,
reservation, session and execution gates after 100 ms from local frame receipt.
Repeats and cached placement/edit/fill checks cannot restart that deadline.
A recovery refutes a crossing only with usable agreeing book evidence.
The execution loop services overdue work before later evidence; this budget
does not guarantee feed, scheduling, submission or fill latency. Missing receipt
metadata grants no extra wait. Cancellation, pause, expiry and position-cycle
changes invalidate pending decisions.

Favorable unconfirmed prints never initialize or tighten PRICE/PERCENT
watermarks, including at timeout. Standalone trails wait for a supporting book
or second nearby print; Chart Risk Entry retains its fixed fallback. Completed
candle calculations are unchanged, with their print trigger guarded.

Book proof requires acknowledged current coverage/connection, positive separate
side clocks, no clock regression, at most 250 ms between side clocks and of local residence for both
sides, positive non-crossed prices and spread at most 1% of midpoint. Unchanged
side clocks retain their original local age. Provider clocks are not subtracted
from local time. Book support allows one spread or two order-price increments;
print proximity allows 0.25% or that same increment floor. These are uncertainty
tolerances, not legal trade tick sizes or a claim of NBBO coverage. Each protected
order requests optional background BOOK demand; missing quota never blocks its
required TICKER lease. Candidate decisions use `exec.protection_price` logs.

See the [approved plan](../../../docs/plans/2026-10-20-protective-stop-spike-filter.md)
and [calibration evidence](../../../.scratch/protective-stop-spike-filter/calibration.md).
Validate with `go test ./internal/exec` and the lifecycle race suite.

## Stock Simulator

The built-in stock Simulator on live OpenD data restores its active account
period before order recovery. It debits depth across competing orders.
Realistic fills also allocates opposing eligible print volume by estimated
queue position. A gap invalidates matching evidence until fresh coverage
arrives. Native and engine-held stop triggers retain their respective
eligibility and deadlines. Timing and liquidity can produce partial fills.

The SQLite writer commits the execution events, positions, trade records and
account checkpoint together. The execution core folds confirmed events in
transaction order. The stock Simulator also checkpoints the close-to-close
Realized ledger in that transaction. The scheduled NYSE close rebases carried
shares to eligible Simulator marks for this ledger. An exit from an unknown
basis makes that cycle's Realized unavailable, while Unrealized continues to
use original average cost. Account heartbeat updates stay in memory. A balance reset
clears the selected Simulator’s exposure and history in the transaction that
funds a new account. The core rejects queued execution results for the former
period and publishes the new account to connected windows. See the
[Simulator reset plan](../../../docs/plans/2026-12-22-simulator-history-reset.md)
and [fill model](../../../docs/plans/2026-12-20-stock-paper-simulator.md).

## Existing execution lifecycle

Closed Orders projects a terminal order leg's close time in its `UpdatedMs`
field. Later risk snapshots can refresh the row's details. The projection
keeps the terminal timestamp for sorting and the 20:00 ET startup cutoff.

Broker-neutral lifecycle, gates, routing, reconciliation, and round-trip
tracking. Link Groups choose the execution venue; there is no runtime global
venue fallback. The account poller requests every configured live venue for
risk and each venue demanded by an open Account or grouped Chart Risk Entry
panel, deduplicated per venue.
Account failures retain the last snapshot and become stale after five
intervals; stale live data blocks new openings until the user unlocks again,
while reductions remain allowed. Max Day Loss aggregates configured live
venues only. The Account projection uses scheduled NYSE close-to-close cycles:
closing fills accumulate cycle P&L, open symbols retain partial-exit
realization, and a close rebases carried positions to their latest marks.
Broker-reconciled positions also carry an opening-fill timestamp when it is
known from persisted/live fills; carried or externally opened positions remain
unknown rather than using reconciliation time.
Alpaca keeps broker-authoritative Day P&L in the display; Moomoo calculates it
from its persisted equity baseline and cash-flow adjustment. Realized P&L is
the local cycle ledger and remains visible after flattening. Test:
`go test ./internal/exec`.

Stock Chart Risk Entry admits a linked BUY/SELL or SHORT/COVER STOP_LIMIT pair
as one durable local event. Both triggers stay engine-held through PRE/RTH/POST until scheduled
DataClose. `SubmitRiskEntry` uses fixed dollars, Cash %, or BP % as a loss budget;
stock sizing uses cushion-adjusted execution limits and the funding cap,
including stock-only percentages of the entry-to-stop gap. A pending trigger
edit updates both limits, the resolved cushions, and the approved quantity
in one journal event. Dispatch locks the dollar cushion for subsequent
protective moves. Adds use the cushion of the existing shared stop.

Immediate Chart Risk Entry takes the displayed marketable DAY limit and a
linked stop. Admission checks the reviewed price against a current book,
with receipt ages of at most one second on both sides and an eligible trade
for this symbol within two seconds. A regressing book clock blocks entry until
both sides are current and the clocks reach or advance past the last accepted
timestamps. An unchanged side keeps its original receipt age during recovery.
After preflight, the engine sizes from the current Last-Eligible Price to the
Initial Stop Price. It caps quantity at the reviewed shares and applies funding
and short capacity checks using the reviewed limit.
The engine persists the submission intent before broker I/O, with no waiting
entry trigger. A per-entry deadline
requests cancellation of the remainder, including when acceptance arrives
after the deadline. A confirmed pre-fill stop breach can cancel a working
opening and cause any late fill to receive a reducing exit. If only an add's
proposed stop was breached, the add's late fills have their own exits and
the original stop retains its ownership. An opening limit stays fixed.
Only the protective leg can use the preset's regular-hours market option.

Stock presets can opt in to market orders for both triggers during regular
hours. The engine persists the policy with the pair and selects the order type
at activation. A market child uses the regular-hours route and the original
client order ID for reconciliation. Outside regular hours, permitted triggers
submit the cushion-priced limit. The cushions still size the position, and a
market fill can exceed the estimated risk through slippage. Shared protection
and late-fill exits use the original protection owner's policy.

`MaxQty` prevents increasing the approved preview. Admission requires fresh
account data, a confirmed flat position or fully protected same-side position,
no unrelated working orders, opening gates,
the live held-stop acknowledgement, and successful ticker subscriptions. Missing
or stale eligible trades do not block acceptance: the durable entry stays
WAITING with `Waiting for market data` until a fresh trade arms or activates it.
Immediate activation requires a healthy, fresh eligible trade checked after
subscription acquisition; account age and DataClose are rechecked after that
acquisition too. Existing DataClose expiry and feed/restart pauses
still apply. For Simulator shorts, opening capacity is uncommitted equity after
stock positions and working opens. Alpaca sizes against fresh account buying
power and easy-to-borrow eligibility with an estimated per-share valuation.
It checks again at activation and rejects an entry whose shares exceed capacity.

An existing Chart Risk Entry's healthy, untriggered stop can protect one pending
add at the same venue/symbol. `SharedEntryID` binds the add to the reviewed
original owner; that owner's single stop and exit children cover all linked
entry fills. Each add has its own budget and reviewed quantity ceiling and
inherits the current stop's Protection Mode and Limit Cushion. The proposed
stop must stay on the loss side of the add and keep or tighten the shared stop.
The first confirmed add fill persists `StopApplied` with the tighter price
and combined coverage while preserving trailing progress. Subsequent fills
grow coverage. The new entry acquires a ticker lease. Existing protection keeps
its lease and deadline. Broker-native/unrelated stops and incomplete coverage
cannot be adopted. Adds require stop-relative Limit Cushion execution; cancel
a pending add before editing the shared trail's execution pricing/cushion so its
reviewed sizing remains valid. Shared strategies must be closed/reconciled before downgrading
to an engine that predates these ownership fields.

Stock risk ownership aggregates confirmed entries and exits once when
reducing coverage after partial sells or covers. A confirmed flat or reversal
retires protection for that symbol at its original Execution Venue and
cancels the old entry remainder and pending adds. This applies to manual
orders, 100% hotkeys, broker-side closes, and recovery. The engine records
each linked entry's cumulative fill boundary before cleanup. Unsent stops
cancel locally. Submitted exits remain visible while the broker confirms
cancellation or fill. An absolute position update can retire old protection
while attribution of a working exit is still being reconciled.

After cycle closure, a proven late fill can receive a separate linked exit
for the new exposure. Ambiguous exposure requires review in Account. Fixed
protection recovered after a broker gap stays paused when the original
Position Cycle cannot be verified. A venue-wide Flatten validates existing
reducing commitments before submission and gates overlapping exits while
it reconciles.

The exit covers only this strategy's confirmed fills. Stop activation cancels the
remaining entry quantity. Late fills receive separate durable exit children, including
reservations for paused protection. Disarm and day-loss cancel further entries while
healthy reducing linked exits remain enabled. Cancel Protection cancels every
linked leg and leaves shares open. After a stock market-data gap within the same
engine run, a pretrigger linked stop resumes on the first fresh eligible trade
for its symbol when broker positions are ready. That trade can trigger the stop
through the normal price and position checks. Entry triggers paused by a feed
gap require manual Resume. Broker interruptions and restarts of fixed stops
require reconciliation and manual Resume. Ambiguous children are never reposted.
Snapshots and recovery update protection from confirmed fills; newly uncovered
late fills discovered by reconciliation require manual Resume even with healthy quotes.
Marker edits retain cushions, resize only before buy activation against the
original dollar budget with the reviewed quantity as a ceiling, and lock quantities thereafter. Commands carry observed
held and entry phases so activation during a drag rejects a stale amendment.
A stop edit that would activate immediately on a confirmed print checks current
sell availability before saving. A blocked edit leaves the existing stop armed.
Activation still checks availability against current shares and working sells.
Protection failures and DAY expiry can leave shares open; the UI reports them.

Protection warnings live in the selected Account panel, once per symbol.
They use current broker-verified positions, rather than the historical entry
minus linked-exit sum. Unresolved problems trigger a five-second, read-only
broker snapshot, coalesced per venue and retried/rechecked every 15 seconds.
Concurrent order/position changes invalidate a result; failed checks remain
unverified. These observational snapshots never synchronize, resume, or
activate risk protection or restore a disrupted broker stream's readiness gate.
A confirmed flat or reversed position durably records
the entry's cumulative filled quantity, preserving its failure details while
retiring that exposure's warning. A later trade cannot revive it; additional
late entry fills can create a fresh warning.

An EXTENDED DAY STOP_LIMIT submitted during pre/postmarket is persisted as one
engine-held parent order; no venue order or buying-power reservation exists
before trigger. Only fresh Last-Eligible prints can trigger it. The engine compares
tick-aligned triggers at their canonical decimal value so chart rounding noise
cannot prevent an exact touch; market prints retain sub-cent precision. On trigger,
the same order row becomes a linked venue LIMIT child, with a durable child client
ID written before submission. Restart recovery adopts a found child but never
reposts an absent or ambiguous activation. Feed loss, restart, and clean exit
pause pretrigger custody for manual Resume; clean exit also persists cancel
intent for working children and asks before forcing exit if cancellation cannot
be confirmed. Live custody requires explicit per-account acknowledgement.

DAY Limit-if-Touched uses the same held-parent lifecycle in whichever PRE, RTH,
or POST segment is currently active. BUY/COVER activates at or below its
trigger; SELL/SHORT at or above. The trigger and limit are independent, sizing
is fixed at submission, and the child is always LIMIT. A previewed segment
deadline is checked again at submit; live LIT requires a separate identity-
scoped acknowledgement.

Venue cancel/replace results remain pending until an authoritative broker
event confirms them. Rejections restore the prior confirmed price; ambiguous
outcomes retain the requested value and block another replace until
reconciliation. Chart price changes update price only; allowable remaining
quantity stays governed by Core and the adapter. `Cancel Last Order` treats a
held parent and its child as one intention in the selected venue+symbol scope.

Position-% SELL STOP_LIMIT Action Templates from chart gestures, hotkeys and
Deck Buttons use a local DAY engine-held parent in RTH and pre/postmarket. The
parent holds no broker quantity until an eligible trigger; Core resolves the
configured percentage against the current long position in its ready venue
cache, then freezes that share count for the child LIMIT. A ready flat position
rejects the parent permanently; unavailable position or open-order data pauses
it until a fresh broker baseline and manual Resume. Every SELL submission and
held SELL activation reserves shares against local and external working exits.
Ambiguous SELL submits remain reserved until an ACK, lifecycle event or broker
snapshot resolves them. Account Flatten pauses held SELL parents and blocks new
SELLs until a ready snapshot confirms the venue flat. Explicit RTH is accepted
only during RTH; supported parents expire at regular open, scheduled regular
close (including early close), or DataClose for premarket, RTH, and postmarket
custody respectively. Deferred sizing is not available for GTC/overnight routes;
the manual ticket retains immediate sizing.
