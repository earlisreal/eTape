# OpenD Feed

Enabled recording observes market-data frames before pending-response routing
or raw push admission. The archive writer indexes original TICKER/K_1M lists;
cache sorting preserves original source indexes. Request descriptors classify
GetKL replies, including unmatched/timeout gaps. BOOK stores top sides and
their separate clocks, without full depth payloads.

Normalized push and snapshot books preserve each optional provider side clock;
absent and zero clocks remain distinguishable. Execution receives these clocks
and local frame receipt even with recording disabled. Protective stops request
optional background BOOK ownership through ordinary admission; quota shortage
does not delay their required TICKER lease. See [protective price evidence](../../exec/README.md#protective-price-evidence).

Recorder-only BOOK uses a separate admission worker, bounded snapshot queue
and snapshot worker. It reuses ordinary BOOK ownership, never enlarges ordinary
profiles, and admits only existing US TICKER symbols when fresh account quota
exceeds headroom and local budget allows. Ordinary pending work has priority.
An acknowledged recorder BOOK gets an execution coverage revision. When an
ordinary demand shares that subscription, the revision stays valid for the same
subscription, and Immediate Chart Risk Entry can use bids and asks that pass its
freshness checks.
BOOK-only rejection has its own retry/quarantine accounting. Minimum hold still
applies; acknowledged releases request authoritative quota refresh instead of
inventing free slots. Coverage records expose active/shared/unavailable,
connection-down and delayed/uncertain release states. This best-effort coverage
does not guarantee a bid/ask observation for every tick. No Level 2 replay is
retained. See [tick archive](../../tickstore/README.md).

Subscriptions and quota-free caches start without the rolling-request startup cooldown. Subscription batches retain one-second spacing, quota admission, headroom, and unsubscribe hysteresis. Static info, subscription quota, and history quota keep separate five-second local gates so metadata cannot delay quota admission. Rate-limited requests restore the remaining 31-second window from an atomic checkpoint beside the engine database; missing, corrupt, changed-provider, or clock-rollback state keeps the full conservative wait. The checkpoint covers this engine's requests, not other OpenD clients. Candle, book, ticker, and quote cache seeds run independently; cached ticker prints still precede buffered live ticker pushes.

Cache seeds are queued after the matching subscription acknowledgement. Pending
and quota-starved demands never occupy a seed worker; later admission queues
their seeds automatically. Existing active demands retain the short seed dedup
window, and retries cover cache propagation after acknowledgement. New admissions
wait for seed queue space without holding locks; active-demand refresh calls stay
nonblocking.

BasicQot preserves provider health separately from price data: `isSuspended`
is an affirmative suspension signal, while optional `secStatus` maps to the
source-neutral `ProviderStatusUnknown`, `ProviderStatusNormal`, or
`ProviderStatusNonnormal`. Presence matters: an absent status is neutral, an
explicit normal status is healthy, and every explicit non-normal or unknown
enum is abnormal. The market-data core uses these signals only to freeze or
restart its display-only Estimated LULD approximation; they are not official
halt or LULD state.

Native TCP framing and protobuf client. Handles handshake, serial-number correlation, keepalive, subscriptions, snapshots, K-lines, scanner/news, and trade messages. The live market-data client applies shared per-family pacing at the request seam; Scanner calls yield to foreground callers, and reconnect subscription replay waits for a fresh account-wide quota reading while preserving configured headroom. Ticker updates preserve OpenD's raw `TickerType`, `typeSign`, and `PushDataType`, while the market-data core applies the centralized Trade-Report Condition eligibility table; known unusual/derived reports retain their evidence and may be volume-only or conditionally price-forming, and unrecognized values fail closed as unknown. Cached ticker seeds are sorted oldest-first and capped at 1,000 before they share the live event path. The reader counts/rate-limits raw push-buffer overflow warnings; established disconnects and successful reconnect resyncs are logged. Default downstream: `127.0.0.1:11111`. `pb/` is generated; never hand-edit. Preserve reconnect resync. Test: `go test ./internal/feed/opend`.
