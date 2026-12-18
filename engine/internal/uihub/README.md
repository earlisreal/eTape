# UI Hub

WebSocket handshakes require a loopback IP or exact `localhost` request host.
Browser origins must match that host and port; external, opaque and malformed
origins receive HTTP 403 before a connection is registered. This also rejects
DNS-rebound external hostnames. Native clients may omit Origin. The Vite `/ws`
proxy preserves Host and Origin, so development uses the same policy at any
local port without an origin allowlist. Remote UI access is unsupported.

Chart indicator subscriptions belong to the requesting WebSocket connection.
Saved indicator IDs may repeat across layouts. Live points and readiness events
go to the owning connection, and chart window queries read that connection's
indicator history. Unsubscribe and disconnect release the calculator and its
cached series. Reconnecting charts subscribe and hydrate again with their saved
IDs.

`alerts.state` is a low-rate full snapshot of saved price alerts and the newest
100 independent history records, with a revision, total history count, and
storage error. `alerts.trigger` carries live-only burst notifications and has no
snapshot replay. The generated Go-owned DTOs are in `wsmsg/pricealerts.go`.
`UpsertPriceAlert`, `PausePriceAlert`, `DeletePriceAlert`, and
`DeletePriceAlertTrigger` mutate this notification-only domain; version checks
reject stale definition edits. `PreviewPriceAlert` returns only a recent trusted
eligible price (zero means unavailable). `QueryPriceAlertHistory` pages older
records using `beforeId`. `ClaimPriceAlertNotification` grants popup/sound rights
against the authenticated connection identity, once per live engine burst.
`UpsertPriceAlert.sourceGroup` optionally captures red/green/blue/yellow at
creation; the engine preserves it on edits/Rearm. Both definition and trigger
DTOs expose the optional field, including history pages and live notifications.
An omitted color supports legacy/ungrouped alerts. The browser uses it only
when no open grouped Alerts Panel provides a navigation destination.

`exec.status` includes optional per-venue `protectionWarnings`, projected by
Core with verified current quantities or checking/unverified state. Account
renders this single projection without joining independently coalesced order
and position frames. Empty warning lists retire resolved alerts for current
and late subscribers.

Config commands include typed `GetConfig`, `SetConfig`, and `DeleteConfig`; the workspace catalog remains a UI-owned versioned document in the existing config store. `SetWindowState` records each browser workspace's changed-only bounds in the per-database `window-state.v1` document. A connection's first registration returns existing saved bounds before accepting later geometry updates, so a cold-restored browser cannot overwrite its intended monitor placement with Chromium's startup position. Connection ownership removes a manually disconnected workspace only after its last connection closes; engine shutdown leaves the final open set available for the next cold launch.

`globalChartRisk` and `orderConfig` writes wait for the config queue before acknowledgment so other workspaces can immediately read the global budget and linked preset settings. The browser also verifies the saved `globalChartRisk` value before notifying other workspaces.

Venue instrument eligibility, locate, quote, list, and recovery reads are UIHub
queries. Venue instrument eligibility is an optional exact-venue capability
with a shared 60-second engine cache; unsupported venues fail closed rather
than falling through to another account, and provider failures are diagnostic
only. The fee-bearing `RequestLocate` path is a command and returns the
broker-confirmed locate record in `AckMsg.Value`. Broker-backed queries and
requests run off the connection reader with correlation-preserving deferred
replies, so a slow external call cannot delay unrelated commands.

The Alpaca Top Bar uses `QueryTopBarEligibility` for a fresh display
check. The hub shares matching refresh requests from multiple workspaces.
The exact venue and symbol are echoed with each result. Capacity deferrals
carry a retry delay, and `QueryTopBarSession` supplies the engine's session
phase independently of the asset endpoint.

Local HTTP/WebSocket bridge. Publishes topic snapshots/updates; dispatches typed commands. Go `wsmsg/` structs own contract; generated TypeScript follows generator. The `exec.positions` payload carries `openedMs` when a position's opening fill is known, and `0` when it is unavailable. Mirror supplies snapshot-on-subscribe and forwards the core-stamped Reported Print condition, raw type symbol, delivery source, and eligibility permissions unchanged; Significant Print remains the existing classifier. `md.tape.status` is a separate low-frequency per-symbol read model for pool, warmup, thresholds, and closed state. WebSocket pongs optionally carry the latest OpenD upstream-clock offset, sample age, and request RTT so managed charts can share one boundary clock; clients without that source fall back to browser time. On final clean engine shutdown, live WebSockets receive close code `1001` with reason `engine stopped`; self-restarts use `1000/restarting` so the preserved startup window reconnects; crashes and forced termination retain the normal reconnect behavior. Test: `go test ./internal/uihub`; `make gen-ts-check`.

`GetDataSettings` returns the saved file, running settings, and built-in defaults
from `config.Default()`. Resetting the UI draft uses those defaults; only
`SetDataSettings` persists changes, with the saved-file snapshot checked before
writing. Applying saved bootstrap changes still requires an explicit restart.
The empty-argument `FocusMainWorkspace` command is accepted only when the
engine owns the Windows Chrome startup profile and has queued native activation;
otherwise it is blocked so the UI can use its browser-controlled fallback. The
owned adapter retains and validates main's native HWND, restores minimized state,
flashes the taskbar when foregrounding is denied, and serializes replacement
launches so a closed main produces one window.
The `SetAccountDemand` command is connection- and panel-scoped: Account panels
announce their selected Link Group venue and release it on venue change,
unmount, or disconnect. The engine deduplicates these demands before polling;
the account row carries one Day P&L plus its broker/calculated source marker,
provisional-baseline marker, and timestamp.

The display-only Estimated LULD value is nested in the existing `md.book`
payload as optional `estimatedLuld`. The mirror caches it by symbol, merges it
into the cached book, republishes the ordinary book replacement, and includes
it in snapshots even when the derived update arrived before the first book.
There is no new WebSocket topic and no client-side market-data merge.

Feed connectivity is surfaced to subscribed UIs as low-frequency `sys.events`
`feed-up`/`feed-down` transitions. The periodic `sys.health` OpenD RTT probe
remains diagnostic and does not override the feed state shown to users.

`QueryStopLimitRoute` previews custody and session deadline for the exact
venue/symbol/order type; omitting type preserves STOP_LIMIT behavior for older
clients. LIT submit carries the preview deadline so Core rejects a PRE/RTH/POST
boundary race. With a symbol, the query may also return the current price of a
recent, trusted Last-Eligible print; it is only a preview and Core validates
route and trigger again on submit. Order payloads carry optional held lifecycle
and durable cancel/replace action status on the same parent row. Generated
TypeScript types remain derived from `wsmsg/`.

`QueryVolumeProfile` is an asynchronous, cancellable request with typed `wsmsg` selection/result DTOs, not a topic or indicator subscription. It accepts US symbols on six intraday timeframes, whole half-open bar spans, 1–200 rows and 1–100% Value Area. Two query slots cover both read and calculation, with a two-second deadline. Results echo the selection and report captured volume, raw-price bins, optional POC/VAH/VAL, committed freshness, first/last prints and Partial reasons. Busy, oversized/timed-out, invalid, unavailable and error results contain no prefix bins. Live selections are clipped through now; demo configuration supplies no archive reader. Contract regeneration: `go tool tygo generate`.
