# Market Data Core

## Execution evidence

With `ExecutionData` enabled, feed ingress and a dedicated execution event lane
apply backpressure. Eligible live prints, verified BBO replacements and completed
candles share that lane; chart/display channels remain independent. Candle
updates precede the live print that observes completion, and execution rejects
an automatic update against a causally earlier cached print.

OpenD subscription acknowledgements carry coverage revisions independently of
optional recording. Connection changes, transport losses and coverage changes
invalidate readiness. Book evidence must match the current acknowledged lease;
an unchanged quote remains usable during healthy continuity. Basic Quote
timestamps do not establish execution BBO readiness.

Execution prints and books preserve local source receipt independently of the
recorder; books also carry optional independent provider side clocks, including
unknown/zero values. Protective-price corroboration applies stricter age and
coherence limits in the [execution core](../exec/README.md#protective-price-evidence),
without changing the reported-price lane or existing quote-derived limit policy.

Execution candles use continuously observed real 10-second ranges and live
authoritative one-minute K-lines; contiguous verified minutes form larger
intraday references only after provider minute rollover proves completion.
Seeds, display synthesis, volume-only or incomplete ranges
do not establish execution references. After a new subscription or gap, Candle
Trail may wait for a fully observed qualifying candle. Once used, a reference's
identity and boundary snapshot cannot be rewritten by corrections or reloads.

## Market-data projections

A TICKER batch keeps its Reported Prints in order and applies their recording
and eligibility decisions individually. The chart projection publishes the
latest forming 10-second candle for a run of prints in the same bucket and
preserves completed candles in order. Shadow-minute buy/sell volume and trade
counts still update in the core. A change to those internal counters alone
does not republish the authoritative minute candle or recompute its studies.

An optional recorder observes existing MD decisions: dedup rejection, stamped
eligibility, independent 10s/shadow lateness, sparse bucket basis/finalization
and actual K_1M clamps. Evidence includes source references and engine-history
origins; it does not change price, candle, eligibility or dedup rules. Inbox
loss and shutdown boundaries keep missing processing coverage distinct from
rejected reports. See [tick archive](../tickstore/README.md).

`EstimatedLULD` is a display-only derived value. It uses only stamped
Last-Eligible prints, a bounded five-minute local window, the injected core
clock, Moomoo's previous close for the documented price bucket, and the dated
allowlist in `luld_registry.json`. It is available only during scheduled RTH;
unknown or expired symbols are unavailable, and provider/transport interruptions
freeze the last local result. It never gates orders, risk, trading state, or
official LULD claims. `EstimatedLULDUpdate` is coalesced by visible value, so
ordinary ticks do not create a derived update for every print.

Builds books, quotes, bars, ticks, and engine-computed indicators from normalized events. Chart Volume is a UI-local indicator derived from the displayed bar stream; it is not subscribed or calculated here. TICKER creates exchange-time 10-second bars after one centralized Trade-Report Condition policy stamps Range-Eligible, Last-Eligible, and Volume-Eligible permissions; one-minute K-lines support larger intraday resolutions; daily history supports daily/weekly/monthly. Same ordered events must reproduce state. `DropStats` distinguishes inbox/live-event drops from outgoing UI-update drops; keep-latest marks/books are intentionally not counted. Test: `go test ./internal/md`.

Stock seconds bars accumulate Dollar Turnover from each accepted
Volume-Eligible Print's price and share count. Tick coverage qualifies the
total, and recorded seconds use their captured completeness evidence on
recovery. Minute and provider daily candles carry their own reported
turnover. Larger periods sum the contributing amounts when all are available.

OpenD K_DAY pushes update the current US trading date's daily candle and
its weekly and monthly aggregates. The current daily candle stays forming
through regular trading hours. Cache and archive seeds preserve the current
day's live value once a push has arrived. One-minute bars can supply a
provisional daily candle before any provider daily data is available.

Indicator snapshots include a preview for the current real candle when the
study is warmed up. The calculator folds only closed candles, so repeated
updates to a forming candle recompute its value from the same closed history.
When a later one-minute candle crosses the end of a 5-, 15-, 30-, or 60-minute
candle, the aggregate closes during history loading and live updates. Indicator
snapshots include these completed candles and preview the current aggregate.

Volume-Only Bars retain eligible volume and use the trusted candle close.
Basic quotes can supply a fallback until a Last-Eligible Print or a trade bar
establishes that close. Unanchored buckets wait for a reference price, and the
timestamp check keeps older history from replacing a newer anchor.

Engine-held stop-limit and Limit-if-Touched triggers consume a separate bounded
execution lane of normalized Last-Eligible prints, preserving sequence and gap
provenance. A detected gap invalidates the cached trigger mark and pauses
pretrigger orders; coalesced chart bars and stale/replayed prices are never
used to trigger orders.

`CalculateVolumeProfile` is a pure captured-report calculation. It reuses the Volume-Eligible condition matrix independently of live candle acceptance. Symbol + ET date + positive int64 sequence identifies a report; identical time/price/size/eligibility repeats count once, direction changes do not matter, and conflicts or missing identities are excluded with Partial reasons. Equally spaced raw-price rows conserve safe-integer share volume. POC ties choose the nearest price midpoint then the lower row; a contiguous Value Area expands by larger adjacent volume, then nearest POC/lower price. Flat prices use one row; empty evidence has no levels. Tests: `go test ./internal/md -run TestVolumeProfile`.
