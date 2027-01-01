<div align="center">

<img src="engine/cmd/etape/assets/etape-mark.svg" width="96" alt="eTape logo">

# eTape

**A free, open-source day-trading platform — read the tape, work the ladder, fire orders from hotkeys.**

Real-time charts · Level 2 DOM ladder · Time & Sales · Pre-market scanner · Multi-broker execution
· Saved price alerts with sound

![Go](https://img.shields.io/badge/engine-Go%201.26-00ADD8?logo=go&logoColor=white)
![React](https://img.shields.io/badge/UI-React%2018%20%2B%20TypeScript-3178C6?logo=typescript&logoColor=white)
![Platforms](https://img.shields.io/badge/runs%20on-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-555)
![Local first](https://img.shields.io/badge/local--first-your%20machine%2C%20your%20keys-2ea44f)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/earlisreal/eTape)](https://github.com/earlisreal/eTape/releases/latest)

<!-- SCREENSHOT: drag your screenshot into the GitHub README editor (or any issue
     comment) to upload it, then replace the URL below with the generated
     https://github.com/user-attachments/assets/... link. -->
![eTape workspace — chart, DOM ladder, and time & sales](https://github.com/user-attachments/assets/1ef4bdf8-caa1-43ac-815f-d61805766bb8)

</div>

---

eTape is a trading platform built the way scalpers and momentum day traders actually work:
one screen with fast charts, a live order book, the tape, and one-keystroke order entry —
running **entirely on your own machine**. No subscription, no cloud middleman, no
per-month platform fee. Bring a [moomoo](https://www.moomoo.com/) account for market data
and the broker of your choice for execution, and everything else is free and open source.

## Why eTape?

- **Speed as a design rule.** The engine is pure Go; the chart, ladder, and tape are
  canvas surfaces painted imperatively and coalesced to one repaint per frame.
  High-frequency market data never touches React state.
- **10-second candles, built live from raw ticks.** Sub-minute momentum most retail
  platforms simply can't show — bucketed by exchange timestamp with live buy/sell
  direction. Completed candle ranges reconcile safely to OpenD's finalized one-minute
  envelope when its tick and K-line feeds disagree.
- **A real Level 2 DOM ladder.** Full-depth order book rendered on canvas, fed by
  moomoo's tick-and-depth feed — not a 1-level quote widget.
- **A clearly labelled local LULD aid.** During regular hours, supported symbols
  may show display-only `LULD` Boundary Rows built from the local eligible-print
  feed. They are never an official band, halt signal, order control, or risk
  control; unsupported/expired symbols remain unavailable.
- **Broker-agnostic execution.** The same order ticket, hotkeys, and risk gates drive
  TradeZero, Alpaca, or the built-in simulator. Fills come back as generic events and
  land on your chart as markers in real time, whatever the venue.
- **Ticketless hotkeys.** The order ticket is optional: hotkeys use the most recently
  user-activated grouped Dockview panel across open windows. The target is ephemeral,
  never saved in a workspace or restored across a full restart, and its read-only cue
  shows the linked symbol and resolved venue.
- **Chart Risk Entry.** A preset hotkey starts a two-point buy/stop tool on the
  active grouped chart. Dollar, Cash %, or BP % loss budgets size linked
  engine-held stop-limit orders; both prices can be adjusted from the chart.
  Optional auto-send accepts the pair on placement or a completed draft drag;
  missing recent trades leave it waiting in the engine for a fresh trigger.
  Add to an already protected long position with the same gesture and a new
  risk budget. One shared stop covers confirmed fills, keeps or raises its
  price on the first add fill, and retains its existing Protection Mode.
  Only one BUY may remain pending for that symbol and venue.
- **Engine-held trailing protection.** Price, percentage and completed-candle
  trails support long SELL and short COVER exits from the ticket or saved
  hotkey/Deck templates. Chart Risk Entry presets can start with trailing
  protection. To replace fixed protection, cancel it and submit a new trail.
  Trails belong to the current position cycle and engine run; triggers submit
  one LIMIT using a quote offset or stop-relative cushion. See the
  [execution guide](engine/internal/exec/README.md#trailing-stops).
- **Safety-gated by default.** Zero venues are configured out of the box. Every order
  must pass a two-layer risk gate (global caps + per-venue caps: max day loss, order
  value, position size, open orders), and the eTape master execution switch must be
  explicitly armed.
- **A live demo that actually feels live.** No account, no setup: a synthetic market
  with a warm year of history, a breathing DOM, and a moving scanner board,
  streaming indefinitely — not a fixed prerecorded session. The universe (which
  symbols run, which gap, which crash) reshuffles every launch, so spotting the
  mover is part of the practice, not something you memorize.
- **Local-first and private.** Config, credentials, and local state live in `~/.eTape/`
  on your disk. The UI is served from `127.0.0.1`. Your API keys talk to your broker
  and no one else.

## Features

**Charting**
- TradingView [Lightweight Charts](https://github.com/tradingview/lightweight-charts)
  candlesticks, from 10-second bars up to daily/weekly/monthly
- Indicators: VWAP, EMA, SMA, MACD, Volume
- Drawing tools — horizontal line, trend line, extended line, rectangle — with
  per-tool color/width/style memory
- Live fill markers (buy/sell diamonds) and fill sounds
- Pre-market, after-hours, and overnight U.S. stock data

**Order flow**
- Level 2 DOM ladder with full order-book depth
- Time & Sales tape with buy/sell coloring, virtualized over a ring buffer

**Scanning & context**
- Session-aware gap scanner with float, daily Vol, Session Volume, Dollar Turnover, REL VOL (Daily Rate), and inclusive Last-price bounds using the session-aware displayed price (zero disables, unknown/non-positive values fail active bounds, and admissions stay sticky), plus %-change filters, Reported Short Interest context, and per-Scanner column visibility/order
- Independent Scanner Panels with per-panel filters, sticky boards, sorting,
  seen state and sound; one shared quota-controlled service supplies discovery.
  Session Volume finds stocks outside the mover lists from the provider's top
  200 current-session-volume candidates; rows show discovery freshness.
- Session-aware scanner (gainers, losers, and most active)
- Stock Info panel: fundamentals grid plus a de-duplicated live news feed with
  publish times and type badges; headlines open in an unmaximized reusable reader

**Execution**
- Order ticket with market / limit / stop / stop-limit / limit-if-touched (LIT)
- Hotkey deck: configurable one-keystroke order templates with price offsets and
  position sizing by buying-power % or position %
- Account, positions, open/closed orders, and trade-history panels
- Built-in **paper simulator** with a persistent account, Level 2 book walks,
  estimated resting-limit fills from Time & Sales, and configurable slippage
  and fill latency

**Workspace**
- Dockable, drag-and-drop panel layout ([dockview](https://dockview.dev/)) — arrange
  chart/ladder/tape/scanner however you trade, with linked symbol groups
- Type a ticker anywhere to load a symbol — the engine subscribes on demand
- In-app settings for venues, credentials, hotkeys, and appearance

## How it works

```mermaid
flowchart TB
    MOOSRV(["moomoo servers"])

    subgraph MACHINE["Your machine — everything runs locally"]
        OPEND["moomoo OpenD — local gateway"]
        ENGINE["eTape engine — Go<br/>order books · bars · indicators · scanner<br/>SQLite journal · risk gate<br/>broker adapters · built-in simulator"]
        UI["eTape UI — React + TypeScript<br/>chart · L2 DOM ladder · time & sales<br/>order ticket · hotkeys · panels"]
    end

    BROKERS(["broker APIs<br/>Alpaca · TradeZero"])

    MOOSRV --> OPEND
    OPEND -->|"quotes · ticks · depth"| ENGINE
    ENGINE <-->|"orders · fills (moomoo)"| OPEND
    ENGINE <-->|"WebSocket + JSON<br/>127.0.0.1:8686"| UI
    ENGINE <-->|"orders · fills"| BROKERS
```

The engine speaks OpenD's wire protocol natively in Go (no Python SDK required),
builds books/bars/indicators, persists bars and execution state to SQLite, and serves the UI over a
localhost WebSocket. TypeScript types for the wire contract are generated from the Go
structs, so the two sides can't silently drift.

## Download

**[⬇ Download the latest release](https://github.com/earlisreal/eTape/releases/latest)** —
a prebuilt, self-contained binary with the UI embedded. Single file, no installer,
no Go or Node toolchain required.

| Platform | Artifact | Run it |
|---|---|---|
| Windows (x64) | `eTape-<version>-windows-amd64.zip` | Unzip and run `etape.exe`. Click "Try demo" in the app to start with a synthetic market (no setup needed) — or configure OpenD + venues in settings for live mode. `README-FIRST.txt` inside covers the details. |
| macOS (Apple Silicon) | `eTape-<version>-macos-arm64.tar.gz` | `tar xzf` it, then run `./etape-darwin-arm64`. Click "Try demo" in the app for a synthetic market, or configure settings for live mode. (Developers: `./etape-darwin-arm64 -demo` is equivalent.) |
| Linux (Ubuntu 24.04 or 26.04 LTS, x64) | `eTape-<version>-linux-amd64.tar.gz` | `tar xzf` it, then run `./etape-linux-amd64` in a terminal. It opens the default browser. If that fails, open `http://127.0.0.1:8686` manually. Press Ctrl+C to stop it. Use `./etape-linux-amd64 -demo` for synthetic data. Live quotes require a separate OpenD installation. |

The Linux archive is portable and does not install a desktop launcher or OpenD.
To upgrade, stop eTape with Ctrl+C, replace the extracted executable, and start
it again; leave `~/.eTape/` in place so settings and local state remain intact.

The binaries aren't code-signed (personal-use release, no certificate), so expect a
one-time warning on first launch: Windows SmartScreen says "unrecognized app" —
click **More info → Run anyway**; macOS Gatekeeper blocks it — right-click →
**Open** (or `xattr -d com.apple.quarantine etape-darwin-arm64`).

Prefer building from source? The quick start below has you covered.

## Quick start from source

Demo mode, no accounts needed. Prerequisites: [Go](https://go.dev/dl/) ≥ 1.26 and
[Node.js](https://nodejs.org/) 22 LTS on your `PATH`.

```bash
git clone https://github.com/earlisreal/eTape.git
cd eTape
./run.sh demo          # Windows: run.cmd demo
```

This builds the UI, boots a **live** synthetic market — no OpenD, no broker, no
config — and opens the full app at `http://127.0.0.1:8686` with a funded paper
simulator: charts warm with a year of history at every timeframe, the DOM ladder
breathes, the scanner updates as the (fictional) low-float names run, and
hotkeys are live. Place trades immediately; fills price against the live book. The
universe reshuffles every launch — pin it to a specific seed for a reproducible
session:

```bash
./run.sh demo 42       # Windows: run.cmd demo 42
```

### Book level pricing

In **Settings → Orders & hotkeys**, select Bid or Ask on a U.S. stock Limit
template and enter a Book level. An empty level uses the original best-quote
pricing. The same template applies to its hotkey and Deck Button. The selected
side uses the closest available level when the book is shallow. Choose
**Book level** in the Limit Cushion selector for an eTape-held conditional
order or either leg of a stock Chart Risk Entry. For a standalone Trailing
Stop, set the level under Quote Offset.

When an eTape-held stock stop triggers, it can use the selected Book level
even if the best bid is above the best ask. The selected limit can still rest
unfilled.

Chart Risk Entry uses the drawn trigger to size each leg set to Book level.
The resulting loss is an estimate and can differ from the risk budget.
See the [order book depth plan](docs/plans/2026-12-01-order-book-depth-pricing.md)
for trigger-time pricing and fallback behavior.

## Live market data: moomoo OpenD

During an eligible U.S. stock overnight session, the top bar shows **OVERNIGHT**.
Open a symbol such as AAPL in Chart, Time & Sales, and the DOM to see live
trades, candles, and book updates from OpenD. The stock calendar opens overnight
at 8 p.m. ET when the following date is a trading day. Exchange and SIP coverage
opens at 9 p.m. ET. Use a current OpenD with U.S. overnight quote permission.

All-session trades and minute bars are enabled by default when `[feed].extended_time`
is enabled. To keep the pre/post-only OpenD feed, set `overnight_data = false`
in `[feed]` in `~/.eTape/config.toml` and restart eTape. The startup log reports
an unsupported OpenD version or a provider rejection followed by fallback.

eTape's live market data comes from **moomoo OpenD**, the local gateway that ships with
moomoo's [OpenAPI](https://openapi.moomoo.com/) program. One-time setup:

1. **Create a moomoo account** at [moomoo.com](https://www.moomoo.com/) and enable
   OpenAPI access.
2. **Download and install OpenD** for your OS from the
   [OpenAPI portal](https://openapi.moomoo.com/).
3. **Launch OpenD and log in** with your moomoo credentials. By default it listens on
   `127.0.0.1:11111`, which is where eTape expects it.
4. Run eTape in live mode:

   ```bash
   ./run.sh live          # Windows: run.cmd live
   ```

Then just type a ticker in any panel — the engine subscribes on demand, and the
scanner keeps the day's leading symbols warm automatically.

When OpenD is unavailable, US charts can open from archived bars or fetch
history for a new symbol. With backfill enabled, Alpaca supplies daily and
one-minute history and Yahoo can supply daily history as a fallback. Choose
the daily, weekly, or monthly timeframe if only Yahoo is configured. See [Alpaca setup](#setting-up-alpaca)
for Alpaca paper credentials.

**Quote entitlements** (check what your moomoo account includes for US stocks):

| Your entitlement | What works |
|---|---|
| Level 1 quotes | Charts, time & sales, scanner, news — everything except book depth |
| Level 2+ depth | All of the above **plus** the full DOM ladder |

Notes:
- eTape only ever *reads* market data from OpenD. It never sends trade commands to it
  and never touches your moomoo trade password.
- The DOM's optional `LULD` Boundary Rows are a local approximation, not an
  official SIP band or trading-pause indicator. They warm from eligible prints,
  freeze on provider/transport interruptions, and never change order or risk
  behavior.

### USDT perpetuals

**Binance Futures Demo.** In **Settings → Venues & creds → Binance Futures Demo**,
enter an API key and secret from [Binance Demo API Management](https://demo.binance.com/en/my/settings/api-management).
Use **Test connection**, save, and restart eTape. Open **Crypto List**
and choose **Binance Futures Demo**, or enter `binance-demo.btc.usdt`.
Select the **binance-demo** execution venue in the linked Order Ticket and confirm
the **DEMO** badge. Charts, depth and tape for that symbol use Binance's demo feed.

The venue supports market and limit orders, managed-order cancellation, and
reduce-only closes in either direction. In Binance Demo, select one-way and
single-asset mode. Set the contract to isolated margin before opening, then
enter the same leverage in eTape. The ticket accepts lots or USDT position
value and previews the base-asset quantity. Chart Risk Entry and attached
stops are available on the MEXC Perpetual Simulator.

Add **Crypto List**, select an exchange, and search for a USDT perpetual.
Assign the list and Chart the same Link Group color to open a contract from the
list. Time & Sales, DOM Ladder, and Order Ticket also offer **Browse USDT perpetuals**
next to the symbol. You can also type
`mexc.btc.usdt`, `binance.btc.usdt`, or `bingx.btc.usdt` followed by Enter.
Binance and BingX supply candles, tape and depth. Binance tape displays the
venue's aggregate trades. Binance and BingX display fractional base-asset sizes.
Share a Link Group to follow the same contract across those panels. MEXC USDT
perpetuals use public Futures market data, UTC chart buckets and contract counts
for volume and depth. They work during weekends and with OpenD disconnected.
Enable the **MEXC Perpetual Simulator** under Settings → Venues & creds.
Set the starting collateral and any USDT risk limits, save and restart eTape,
then select its Execution Venue in the same Link Group.
The Order Ticket accepts contracts or USDT position value and isolated
leverage. It offers separate open and close actions for each direction. The
simulator uses live MEXC depth and maintains a separate USDT ledger. The chart
and ticket request depth automatically for the selected perpetual.

In Orders & hotkeys, create a **Chart Risk Entry** preset and choose **Auto
(chart and gesture)**, **Perpetual long**, or **Perpetual short**. Set the risk
budget and the **Leverage cap** for Auto leverage (10× by default on new
presets). Focus the contract's linked chart and select the entry trigger followed
by the protective stop. With Auto direction, drag or click down for a long and
up for a short. The preview shows the side, contracts, estimated loss, selected
leverage and initial margin. In the MEXC simulator, Auto leverage chooses the
lowest leverage that supports the risk-sized entry with liquidation clearance.
Live and BingX Virtual size at the contract's configured isolated leverage
within the preset cap. The chart loads live opening terms in the background.
Press Enter to arm, or enable **Auto-send Chart Risk Entry** to arm when you
finish drawing.

A long triggers when the last trade reaches or exceeds the entry line. A short
triggers when it reaches or drops below the line. An already-crossed trigger
can send immediately. At the trigger, eTape uses a fresh ask plus the entry
cushion for a long or a fresh bid minus the cushion for a short. It rounds to
the exchange tick, reduces quantity if needed to stay within the reviewed risk
budget, and sends a regular good-til-canceled limit. The setup expires after
24 hours and eTape requests cancellation of any working remainder. Confirmed
fills receive mark-price protection, and a protective crossing cancels the
remaining entry before the close. Paper positions and stops are stored in
the local eTape ledger.
On MEXC and BingX, drag either pending chart line or use the price pill's
arrow keys. The entry and stop must stay in the original long or short
direction. eTape recalculates contract quantity using the original risk budget
and admitted leverage. You can also adjust the fixed stop after a fill.
MEXC Chart Risk Entry starts from flat and uses fixed fair-price protection.
Stock Chart Risk Entry supports trailing protection and shared-stop adds.
Simulated funding uses the last observed rate and the published settlement time.
**Futures API Check** in Settings verifies USDT balance access and position mode
for MEXC, Binance and BingX. MEXC also reports counts for open positions, working
orders and active TP/SL orders.

Under **Settings → Venues & creds**, choose **MEXC Live**, **BingX Live** or
**BingX Virtual**. Enter the venue's Futures API credentials, run
**Test connection**, save, and restart the engine. Set the exchange account
to one-way mode and the contract to isolated margin. Set the intended leverage
on the exchange for manual entries and fixed-leverage presets. Find the exchange
in **Crypto List → Exchange**
or **Browse USDT perpetuals**, then select its **Execution Venue** in the
linked Order Ticket. BingX Live uses production USDT collateral and displays
the LIVE badge. BingX Virtual uses exchange-hosted simulated funds and
displays VST. Enter BingX size in lots or USDT position value. The ticket
shows the equivalent base-asset quantity.

These venues support market and limit orders, reduce-only closes, and
cancellation of eTape orders. After a lost response, eTape checks the
original client order ID and reserves the contract until the result is known.
New live perpetual openings are blocked while the global USD daily-loss limit
is enabled because eTape cannot reconcile USD day P&L for those accounts.
For **MEXC Live Chart Risk Entry**, open **Settings → Orders & hotkeys → Review
MEXC Live Chart Risk Entry** and enable Stop-Limit for the account. On a linked
MEXC chart, select that live venue and use an Auto, Perpetual long or Perpetual
short preset from a flat position with no working orders. The reviewed leverage
must match the effective isolated leverage on MEXC. The chart preview shows
**LIVE · eTape-held fair-price stop**. A breakout long can have its stop
between the current fair price and the entry trigger. At activation, the
entry pauses if fair price is already at or through the stop. The planned
SELL or COVER stop appears as **Pending fill** until MEXC confirms a fill
and the matching position. The entry prices lock on dispatch, and subsequent
fills update the position-bound stop. A fair-price
crossing sends a reduce-only market close. eTape needs to stay running and receive fresh market and account
data. Use **Account → Open Orders → Resume** after restarting or after a feed
or broker disconnect pauses the stop. Review Account for pending, paused or
uncovered protection. Disarming preserves working protection. Canceling the
stop removes it.

For **BingX Chart Risk Entry**, select BingX Virtual or BingX Live in the linked
Order Ticket. Live requires **Settings → Orders & hotkeys → Review BingX Live
Chart Risk Entry → Enable Stop-Limit**. Start flat with no working orders. The
preview shows lots, base quantity, risk, initial margin and the configured
isolated leverage. **Use BingX exchange leverage ceiling** lets the configured
leverage reach the exchange's cap. Change leverage on BingX before drawing
if you want a different setting. The signed opening settings refresh in
the background, and arming and sending the limit use local data.

Use Chart Risk Entry again on the same side to add with its own risk budget at
the position's current leverage. Keep or tighten the shared stop. A tighter
price takes effect on the first confirmed add fill. Use the Order Ticket to
sell or cover part of the position. The stop tracks the remaining position and
also includes same-side additions placed directly on BingX. The chart candles
show trades. The protective stop checks incoming BingX marks and sends a
market close for the original position ID once any resting entry remainder
has reconciled. The chart and Account show **Sending market close**, then
**Market close accepted** while fill confirmation is pending. A confirmed
fill clears the stop marker. Disarm leaves the stop active. eTape must be
running with fresh data. After a restart or a disconnect that pauses
protection, use **Account → Open Orders → Resume**.
[BingX Chart Risk Entry plan](docs/plans/2026-11-20-bingx-chart-risk-entry.md)

Forced-liquidation modeling is pending for the local simulator.

## Connecting brokers

| Venue | Environments | Status |
|---|---|---|
| **Built-in simulator** (`sim`) | paper | ✅ Persistent U.S. stock account with Level 2 and optional Time & Sales matching |
| **Alpaca** | paper + live | ✅ Fully supported (REST + streaming) |
| **TradeZero** | live | ✅ Fully supported (REST + WebSocket) |
| **moomoo** | paper + live | ✅ Fully supported (native OpenD trade connection) |

Execution is **off by default** — with no venues configured, every order is blocked.
The easiest way to add one is in-app: **Settings → Venues** lets you add a venue,
enter API credentials, and test the connection; it writes the config for you (with an
automatic backup of your previous `config.toml`).

### Built-in stock Simulator

In **Settings → Venues & creds → Simulator**, **Realistic fills** is on by
default when using live OpenD market data. Save and restart to change it. Both
modes use visible Level 2 liquidity for marketable orders. Realistic fills also
uses eligible Time & Sales prints to estimate how much volume trades ahead of
resting limits. The estimate uses aggregate depth and can differ from a broker
fill. Open Orders shows the estimated shares ahead and data waits.

The Account panel shows **Day P&L**, **Unrealized**, and **Realized**.
Day P&L and Realized start a new cycle at the scheduled regular-session close.
Unrealized tracks open positions from their average entry price.
Cash, positions, average cost, and executions survive restart. Working Simulator
orders are canceled at startup, so review protection on any restored position.
**Trade History**, **Fills**, and **Export** show activity since funding or
reset. Double-click an open position to focus its symbol in linked panels.

**Reset balance** cancels the selected Simulator’s orders and protection,
clears its positions, and restores the configured starting balance. Confirming
permanently deletes its order, trade, and fill history, including old archives
and legacy records. Chart execution markers clear across open windows. Use
**Flatten** or **Flatten All** to close positions and keep the executions.
The CSV preserves its Generic CSV columns and adds Simulator execution details.
Repeated imports through eJournal's current Generic CSV importer can duplicate
fills.

Credentials are stored locally in `~/.eTape/credentials.json` and are only ever sent
to the broker they belong to. moomoo is the exception — it has no API key/secret at
all; it authenticates over the same local OpenD connection as market data, keyed by
account ID, and trade unlock happens once per OpenD restart in the OpenD GUI itself
(never inside eTape).

Before any order reaches a broker it must pass the **two-layer risk gate** — global
caps (max day loss, per-symbol position value/shares) and per-venue caps (max order
value, position size, open orders) — and the eTape master execution switch must be
explicitly **armed** in the UI. Live venues trade real money; configure them
deliberately. Moomoo's separate trade-password unlock remains managed in OpenD.

### Setting up Alpaca

[Alpaca](https://alpaca.markets/) is the quickest venue to get running: a free
account gives you paper trading with no funding required, and eTape reuses the same
keys for deep chart history.

1. **Create a free account** at [alpaca.markets](https://alpaca.markets/). Paper
   trading works without depositing anything.
2. **Generate paper API keys** (Key ID + Secret Key) from the dashboard — steps 1–2
   of [Alpaca's connection guide](https://alpaca.markets/learn/connect-to-alpaca-api)
   show exactly where. Live keys are separate, generated from the live dashboard,
   and only needed if you configure a live venue.
3. **Add the venue in eTape**: **Settings → Venues → Add venue**, pick broker
   **Alpaca**, paste the Key ID and Secret Key, and hit **Test connection** — eTape
   verifies the keys and auto-detects the environment (paper/live) before saving.
4. **Arm the eTape master switch** in the UI when you're ready to send orders; until
   then the gate blocks everything. OpenD's separate trade unlock is still managed
   in OpenD.

As a bonus, once a paper Alpaca venue is configured the engine automatically reuses
its keys (read-only) for historical chart data — full daily history plus deep
1-minute backfill from Alpaca's free market-data API — no extra setup. The Scanner's
`Vol` and `Turnover` columns use the latest base daily totals from the Moomoo
snapshot. `REL VOL` uses that daily volume divided by the arithmetic mean of up to
50 preceding raw Alpaca SIP daily bars; it is a full-day ratio at every time of day.
Short listing histories use the available contiguous days, while missing or
unavailable history leaves REL VOL as `—`. Raw profile bars are temporary and are
not added to the chart archive. REL VOL requires Alpaca SIP historical access;
with IEX, missing credentials, or an unavailable historical client the column
remains `—`. Live keys are deliberately never used for this.

## Configuration

Everything lives in `~/.eTape/` (`%USERPROFILE%\.eTape\` on Windows):

| File | Purpose |
|---|---|
| `config.toml` | Engine config — optional; a missing file means built-in defaults |
| `credentials.json` | Broker API keys (managed by Settings → Venues) |
| `etape.db` | SQLite execution state + bar archives (created automatically) |
| `ticks/` | Separate bounded tick/BBO/MD-evidence SQLite archive |

Real-feed launches automatically record existing TICKER subscriptions, including
Scanner warm-pool activity. Recording does not change candle filters. Optional
BOOK captures available top bid/ask observations; it yields to ordinary demand
and may be unavailable. Failures warn through existing sys.events while the
live feed continues. Defaults retain up to 30 ET dates within a 10 GiB physical
cap and a 2 GiB free-disk reserve; heavy traffic can retain much less history.
See [archive operation and backup guidance](engine/internal/tickstore/README.md)
and [bootstrap settings](engine/internal/config/README.md). `-demo` is excluded.

**Settings → Data & storage** configures chart-history windows, scanner refresh,
the experimental Yahoo headline supplement, tick recording limits, 10-second
bar retention, the OpenD address, and eTape's subscription budget. Save changes
and explicitly restart the engine to apply them. Demo uses its own built-in
runtime defaults; edits there apply on the next live-mode launch. Reducing
retention can remove older data; a longer chart window cannot restore pruned bars.

Chart-history limits are calendar spans. The default 10-second limit keeps the
current trading cycle only, beginning at the latest NYSE close/post-market start.
`1s` charts use the most recent U.S. trading day whose premarket has begun.
They show the latest available candles and recover earlier activity from the
local tick archive. A `Partial history` status means eTape has incomplete
coverage. The chart starts a fresh day at 04:00 ET on the next trading date.
`intraday_days` applies to focused charts and generic scanner/watch archive warming;
it is not the Scanner REL VOL lookback, which requests up to the prior 50 NYSE
sessions from Alpaca SIP:

```toml
[backfill]
ten_second_days = 0
intraday_days = 70
daily_years = 0
```

A minimal hand-written config with a paper simulator and tight risk caps:

```toml
# ~/.eTape/config.toml — every omitted field falls back to a sane default

[[venue]]
id = "sim-paper"
broker = "sim"            # sim | alpaca | tradezero | moomoo
env = "paper"             # paper | live
starting_balance = 100000

[gate.global]
max_day_loss = 500
max_symbol_position_value = 10000
max_symbol_position_shares = 2000

[gate.venue.sim-paper]
max_order_value = 5000
max_open_orders = 10
```

The UI and WebSocket are served on `127.0.0.1:8686` by default (`[uihub]` section to
change it). On startup, eTape opens the UI in the default browser. OpenD is expected
on `127.0.0.1:11111` (`[opend]` section).

## Windows

The Windows title bar and taskbar previews show each workspace as
`eTape — Main`, `eTape — Monitoring`, `eTape — Crypto Monitoring`, or
`eTape — <saved workspace name>`. Renaming an open workspace updates its title
as soon as the name is saved. Custom windows show `eTape` while their saved
name loads.

Source and packaged Windows launches show a borderless eTape splash with the
current step and a progress bar that advances as major startup stages complete.
A subtle pulse marks steps that take longer. After 10 seconds or on startup
failure, **Details** shows elapsed time and step timings. The
workspace opens after execution recovery and server binding. A broker whose
startup check timed out appears as unverified until reconciliation succeeds.
The optional Auto-unlock setting still applies. Saved candles can appear while
the workspace shows that market data is connecting.

`run.cmd` mirrors `./run.sh` exactly — same modes, same arguments — and needs nothing
beyond Go, Node.js, and (for live mode) OpenD for Windows. Live and demo reuse
the UI bundle and Windows icon resource when the verified build inputs and
outputs still match. Go checks its own build inputs. Add `--rebuild` after
`live` or `demo` to force a rebuild. The launcher runs `engine/etape.exe`.
This stable path keeps
Explorer's saved taskbar icon and relaunch target valid across rebuilds. The
icon tool's first run may download it. For manual `go run`/`go build`, run
`make windows-icon` in `engine` first. For a self-contained distributable there's also:

```bash
cd engine && make release-windows
```

which produces `dist/etape-windows-amd64.exe` — a single binary with the UI embedded
and a system-tray icon, no console window, no installer. `make release-macos` does the
same for macOS (arm64), and `make release-linux` produces
`dist/etape-linux-amd64` for the supported Ubuntu LTS releases. The engine is pure Go
(no cgo), so cross-compiling from any OS just works. From the repository root, the
Linux release smoke check is:

```bash
bash scripts/smoke-linux-release.sh eTape-<version>-linux-amd64.tar.gz
```

Prebuilt binaries for all three platforms are attached to the
[latest release](https://github.com/earlisreal/eTape/releases/latest). The
[release workflow](.github/workflows/release.yml) runs the full CI suite on
the selected revision before building. A `v*` tag push publishes the release.
Manual runs produce artifacts only.

### Race tests with MinGW-w64

The regular Windows build and tests do not need cgo, but `go test -race` does.
For the native Windows race runtime, use a MinGW-w64 compiler; Cygwin's `gcc`
is not compatible. [MSYS2](https://www.msys2.org/) provides the recommended
toolchain.

1. Install [MSYS2](https://www.msys2.org/docs/installer/), using the default
   `C:\msys64` installation path.
2. Open **MSYS2 UCRT64** from the Start menu. Do not use Cygwin or the plain
   **MSYS** terminal; UCRT64 puts the native compiler first on `PATH`.
3. Update MSYS2 and install the compiler plus the Make executable:

   ```bash
   pacman -Suy
   # If the terminal closes during the core update, reopen MSYS2 UCRT64 and run
   # `pacman -Suy` again before continuing.
   pacman -S --needed mingw-w64-ucrt-x86_64-gcc mingw-w64-ucrt-x86_64-make
   ```

4. Verify the toolchain from the same UCRT64 terminal:

   ```bash
   which gcc
   gcc --version
   mingw32-make --version
   go version
   ```

   `which gcc` should resolve to `/ucrt64/bin/gcc`, not `/usr/bin/gcc` or a
   `C:\cygwin64\bin\gcc.exe` installation.

5. From the repository root, run the race test:

   ```bash
   mingw32-make -C engine test-race
   ```

   Or run Go directly from `engine`:

   ```bash
   go test -race -short ./...
   ```

See the [MSYS2 UCRT64 environment guide](https://www.msys2.org/docs/environments/)
for environment details. WSL/Linux and CI remain alternatives if a native
Windows race toolchain is not needed.

## Development

Codebase guides: [engine](engine/README.md) · [UI](ui/README.md) · [documentation](docs/README.md) · [external APIs](docs/external-apis.md) · [performance evidence](docs/performance.md) · [prototypes](prototypes/README.md) · [scripts](scripts/README.md)

```
engine/     Go engine — feed, books, bars, scanner, brokers, risk gate, WS hub
ui/         React + TypeScript + Vite UI — panels, canvas renderers, settings
docs/       Current architecture, dependency, evidence, and planning guides
prototypes/ Python research scripts (latency benchmarks, tick aggregation, …)
```

| Task | Command |
|---|---|
| UI iteration w/ hot reload | `./run.sh dev [fixture]` (mock engine + Vite on `:5173`) |
| Engine tests | `cd engine && go test ./...` (full) + `go test -race -short ./...` |
| Engine lint / vet | `cd engine && golangci-lint run` / `go vet ./...` |
| UI unit tests | `cd ui && npm test` |
| UI typecheck / lint | `cd ui && npm run typecheck` / `npm run lint` |
| E2E (Playwright, real engine in demo mode) | `cd ui && npm run e2e` |
| Regenerate TS wire types from Go | `mingw32-make -C engine gen-ts` (`gen-ts-check` to verify drift) |

### CI-equivalent validation on Windows

Routine tasks finish after [local checks](AGENTS.md#validation) and a verified
push, with a commit link and the hosted CI status. CI can still be pending.
Enable **Only notify for failed workflows** under Actions in
[GitHub notification settings](https://github.com/settings/notifications)
for the account that pushes. To request a repair, send the failed run link
or ask to fix CI on `main`.

For pushes to `main` and pull requests, [CI](.github/workflows/ci.yml) uses
[check-docs.ps1](scripts/check-docs.ps1) to compare both sides of renames
and every file in the change. Recognized guides can accompany either component.

| Changes | Hosted checks |
| --- | --- |
| Recognized guides alone | Whitespace and local Markdown links |
| Recognized UI sources, tests, golden images, web fonts and font licenses | Windows install, lint, tests including golden images, type checks and build |
| Go sources and tests under `engine/cmd` or `engine/internal` | Linux tests, short race tests, vet, lint, generated file checks and CI helper tests, plus Windows tests and launcher |
| Both components, shared contracts, calendar inputs, generated files, dependencies, tooling, unknown paths or an incomplete comparison | Full engine and UI suites |

Linux engine and race tests run in parallel. On Windows, the recorder and
synthetic feed packages run sequentially on a separate runner from the
general packages and launcher. One Windows runner handles the UI.
Manual CI and release runs always exercise both suites. See
[CI helpers](scripts/README.md#ci-helpers) for exact-commit verification,
failure diagnosis and reruns.

Use the checklist below for broader local verification and CI diagnosis.

Install the pinned linter once, then verify it before using the fast command:

```powershell
go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.12.2
Get-Command golangci-lint
golangci-lint version
```

The reported version must be `2.12.2`. To run the full local CI-equivalent suite,
start from the repository root:

```powershell
Set-Location engine
# Keep capacity tests from competing with other package load generators.
go test -p 1 ./...
go test -race -short ./...
go vet ./...
golangci-lint run
# If the installed binary is not v2.12.2:
go run github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.12.2 run
Set-Location ..
mingw32-make -C engine gen-ts-check
./scripts/test-windows-launcher.ps1
node --test scripts/ci.test.mjs
Set-Location ui
npm ci
npm run lint
npm test
npm run build
Set-Location ..
git diff --check
```

Native Windows `go test -race` requires the existing [MSYS2 UCRT64
toolchain](#race-tests-with-mingw-w64). The UI E2E suite (`npm run e2e`) is an
additional proportional check, not a step in the current CI workflow. For Go
changes, verify that changed files use LF line endings; for WebSocket contract
changes, verify that `ui/src/gen/wsmsg.ts` has no generated drift. Before every
handoff, run `git diff --check`, verify that no credentials or runtime data were
introduced, and list checks run and results plus every skipped required check
and its reason. Hosted CI remains authoritative for its Ubuntu and Windows
environments. For prose alone, stage new pages and run
`./scripts/check-docs.ps1` from the root in PowerShell 7. This includes
`git diff --check`.

The Go structs are the single source of truth for the engine↔UI protocol —
`ui/src/gen/wsmsg.ts` is generated, never hand-edited.

## Roadmap

- Desktop packaging (Wails)
- Smarter extended-hours order handling

## Disclaimer

eTape is a tool, not advice. Day trading involves substantial risk of loss. This
software is provided **as-is, without warranty of any kind**; you are solely
responsible for any orders placed through it and for complying with your brokers'
terms. Test against the simulator or a paper account before arming a live venue.

## Contributing

Issues, bug reports, and pull requests are welcome. If you're adding a broker
adapter or panel, open an issue first and consult the [subsystem guides](docs/README.md)
and [current specifications](docs/specs/README.md).

## License

[MIT](LICENSE) — free to use, modify, and distribute.
