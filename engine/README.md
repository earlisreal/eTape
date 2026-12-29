# Engine

The live-data stock Simulator consumes verified Level 2 and Time & Sales
through a bounded lane separate from live order triggers. Durable transactions
write fills and simulator account changes together. See the
[execution guide](internal/exec/README.md#stock-simulator).

Enabled real-feed launches automatically start the separate
[tick archive](internal/tickstore/README.md) under `~/.eTape/ticks/`.
Startup/storage failure warns through existing sys.events while market data
continues. Shutdown joins recording producers before draining the archive;
execution SQLite schema and persistence remain independent.

Stock `1s` charts aggregate stamped TICKER prints independently from `10s`
and execution. The tick archive supplies earlier trades and coverage evidence.
The market-data core holds the chart's working bars in memory. See the
[history decision](../docs/adr/0010-reconstruct-one-second-stock-history.md).

Engine-held protective stops corroborate suspicious prices against separate
trade/book evidence with a 100 ms receipt budget. Unresolved adverse crossings
retain the exit fallback; unconfirmed favorable prices cannot tighten trailing
watermarks. Raw chart/alert prices and native broker stops retain their existing
behavior. See [protective price evidence](internal/exec/README.md#protective-price-evidence).

Startup launches pollers while optional per-venue Alpaca asset directories load concurrently. OpenD subscriptions and independent candle/book/ticker/quote seeds can start immediately; only rate-limited requests retain restart cooldowns. OpenD and Alpaca history save atomic request timestamps beside the database to reuse expired windows on ordinary launches and preserve remaining waits on rapid restarts. Unknown state retains the initial 31-second OpenD / one-minute Alpaca history fallback. Level 2 and Time & Sales have no chart-history readiness dependency.

Go process owns external connections, normalized market state, persistence, scanning, execution, and UI transport.

Flow: OpenD/broker/history inputs enter `internal`; `cmd/etape` composes services; `uihub` emits JSON topics and accepts commands. Focused history warms OpenD K_1M then K_DAY first; optional Alpaca/Yahoo providers fill only persisted uncovered ranges before those seams. OpenD cache seeds enter the market-data core losslessly, ticker pushes wait behind an in-flight ticker seed per symbol, and finalized bars archive before the droppable UI update stream. The core preserves Reported Print evidence, stamps condition eligibility once after deduplication, protects bars/marks from ineligible prices, and safely trims finalized 10-second ranges to the authoritative K_1M envelope when the two OpenD streams disagree; execution recovery folds the existing event log into live orders plus a targeted 20:00 ET closed-order projection; the UI-hub mirror publishes both read-only order views. Inputs: TCP/HTTP/WebSocket, config, SQLite. Outputs: UI server, broker requests, durable state, logs.

From `engine/`, build with `go build ./cmd/etape`, run the suite with
`go test ./...`, and check the generated WebSocket contract with
`mingw32-make gen-ts-check` on Windows or `make gen-ts-check` elsewhere.
The same target checks the UI's generated stock calendar against Go's holiday
and early-close rules. Focused charts fill missing minutes in the most recent
overnight session with quota-aware OpenD history within their retained range.

| Area | Guides |
| --- | --- |
| Startup and diagnostics | [eTape command](cmd/etape/README.md), [OpenD tick probe](cmd/tick_sub/main.go), [engine scripts](scripts/README.md) |
| Market data | [feed contracts](internal/feed/README.md), [history and backfill](internal/backfill/README.md), [market-data core](internal/md/README.md), [scanner](internal/scan/README.md), [storage](internal/store/README.md) |
| Orders and brokers | [execution core](internal/exec/README.md), [external API contracts](../docs/external-apis.md), [moomoo adapter](internal/broker/moomoo/README.md), [broker network helpers](internal/broker/netx/README.md) |
| Configuration and transport | [config](internal/config/README.md), [UI hub](internal/uihub/README.md) |

Scanner Panels share one engine poller, discovery cache, enrichment workers,
subscription warm pool and provider budgets. Each `(workspaceId, panelId)` owns
its filters and sticky board. Session Volume uses one shared page of 200
provider-ranked current-session-volume candidates outside the mover lists.
Closed workspaces release scanner-only warm demand; the panel selected as
Monitoring's Scanner Source stays active while Monitoring is open. OpenD
requests pass through per-family pacing with foreground calls ahead of Scanner
work, and subscription admissions require fresh account-wide quota with
configured headroom. See [external API limits](../docs/external-apis.md) and
the [executed plan](../docs/plans/2026-10-03-independent-scanners.md).

Eligible EXTENDED DAY stop-limits in pre/postmarket remain engine-held until a
fresh Last-Eligible print triggers one linked venue LIMIT child. The engine
persists the parent lifecycle, pauses pretrigger orders across restart/feed
loss, and reconciles uncertain child outcomes without resubmitting. See the
[execution core guide](internal/exec/README.md).

DAY Limit-if-Touched orders are engine-held during the active PRE, RTH, or
POST segment. BUY/COVER triggers at or below the trigger; SELL/SHORT at or
above. A fresh Last-Eligible print creates one linked venue LIMIT child, and
the live-account acknowledgement is separate from stop-limit enablement.

Chart Risk Entry links two engine-held STOP_LIMITs through scheduled DataClose,
sizes shares from a saved risk budget, and protects confirmed entry/add fills.
A fully protected position can accept one same-side add with its own budget.
The shared stop retains its mode and progress and can tighten on the first add
fill. Coverage follows confirmed fills and partial sells or covers. Simulator
and Alpaca Paper and Live support stock shorts. Alpaca openings require fresh
easy-to-borrow status and shorting capacity at arming and activation.
Acceptance requires fresh account data and successful ticker subscriptions;
missing or stale trades leave the accepted entry waiting for a fresh eligible
trigger print. Immediate activation rechecks print freshness after subscription.
See the [execution core guide](internal/exec/README.md) for partial/late fills,
disarm, cancellation, recovery and phase-checked chart amendments.

Engine-held trails add price/percentage watermarks and verified completed
intraday candles to the same durable lifecycle. SELL/COVER share commitments
include quote-wait reservations. Position-cycle changes and engine termination
retire trailing intent; recovery reconciles children without reposting. See
[trailing stops](internal/exec/README.md#trailing-stops) and the
[execution data lane](internal/md/README.md#execution-evidence).

## Price alerts

Saved price alerts run independently of open charts, browser windows, trading
arm state, and execution venues. Fresh Last-Eligible prints evaluate one-shot
thresholds during each alert's selected daytime sessions. Background ticker
demand waits behind ordinary demand; history persists even when a definition is
deleted. See the [price-alert lifecycle](internal/pricealert/README.md).

## Release builds

On Windows, the `.exe`, tray, and owned Chrome taskbar icons share the tiled mark
at 75% width. Chrome's title-bar favicon stays transparent. The
[browser adapter](internal/openbrowser/README.md) sets an explicit eTape taskbar
identity and executable icon resource, follows DPI changes and new owned windows,
and releases its native handles on exit or engine handoff. The PE icon resource
is regenerated by `make windows-icon`. The Windows launcher builds and runs the
persistent `engine/etape.exe` so saved taskbar shortcuts survive rebuilds.

The release targets build the UI, embed it, and cross-compile with CGO disabled:

```bash
make release-windows
make release-macos
make release-linux
```

`release-linux` produces `../dist/etape-linux-amd64` for Ubuntu 24.04 and 26.04
LTS on amd64. It is a terminal-launched portable binary: use `-demo` without
OpenD, or configure OpenD separately for live mode. The default browser opens the
local UI; if it cannot be opened, use `http://127.0.0.1:8686`. Ctrl+C stops the
process. The package smoke check lives at
`../scripts/smoke-linux-release.sh` and validates an extracted archive.

Visible-range Volume Profile reads the existing tick archive through a bounded owner-coordinated read-only reader and asynchronous UI query. It adds no market-data subscription or capture-schema change. Recording-disabled sessions can read retained clean sealed history; demo exposes no archive reader. See [tickstore reads](internal/tickstore/README.md#volume-profile-reads) and [UI query behavior](internal/uihub/README.md).
