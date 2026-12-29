# External API Dependencies

MEXC Futures serves USDT perpetual market data through public REST and WebSocket
endpoints. The engine qualifies contract IDs as `PERP.MEXC.<contract>`, shares
subscriptions across panels, and uses integer native contract counts in bars
and depth. It builds 10-second bars from individual matches, seeds intraday and
daily history from MEXC, and resyncs depth with snapshots and contiguous depth
commits. [MEXC Futures docs](https://www.mexc.com/api-docs/futures/integration-guide) ·
[Depth synchronization](https://www.mexc.com/api-docs/futures/websocket-api/incremental-order-book-maintenance-mechanism)

Protective-price corroboration carries OpenD's separate optional bid/ask
server clocks and local frame receipt through execution independently of
recording. It does not assume provider/local synchronization or NBBO coverage.
Optional background BOOK demand cannot block required protective TICKER
coverage; unknown book evidence retains the bounded adverse fallback. See
[execution policy](../engine/internal/exec/README.md#protective-price-evidence).

Tick recording uses received OpenD TICKER and K_1M data, plus best-effort BOOK
for existing US TICKER subscriptions. BOOK is provider-specific, not certified
NBBO; retain independent bid/ask clocks and optional presence. Cached reports
do not acquire a fabricated historical BBO match. Recorder-owned BOOK has
separate admission/seeds, shares account subscription quota and minimum hold,
and yields to ordinary demand. See [recording contract](../engine/internal/tickstore/README.md).
No new provider, external storage service, depth archive or subscription tier
is introduced.

## Runtime dependencies

- **moomoo OpenD:** primary US quote, ticker, order-book, K-line, scanner, news, stock-info, quota, and moomoo execution gateway. Engine uses raw TCP framing plus protobuf at `127.0.0.1:11111`; `InitConnect` and keepalive establish session. Trade unlock stays in OpenD GUI. See [OpenD package](../engine/internal/feed/opend/README.md).
- OpenD overnight uses `Session.ALL` for US TICKER and K_1M subscription and
  minute history requests. BOOK and daily candles have independent requests.
  OpenD reports independent bid and ask receive times. Its snapshot base
  update time can remain at the preceding regular close while the nested
  overnight data updates. [OpenD subscriptions](https://openapi.moomoo.com/moomoo-api-doc/en/quote/sub.html)
- **Alpaca:** paper/live REST and trade-update WebSocket execution, plus
  read-only asset eligibility/borrow metadata used by Stock Info. Each
  configured Alpaca adapter loads its active asset directory concurrently at engine
  startup with `GET /v2/assets?status=active`, without blocking pollers. Stock
  Info revalidates the displayed symbol's margin percentages via
  `GET /v2/assets/{symbol}` after 15 minutes. The Alpaca Top Bar checks that
  endpoint on target changes, reconnect and eligibility rejections. It shares
  a 20-per-minute background allowance per trading account and yields to
  orders, account polls and rate-limit resets. Stock Chart Risk Entry shorts
  read the selected account and symbol at arming and activation for borrow
  status, shorting permission and buying power. Paper credentials may also provide
  daily and one-minute history; live credentials are not reused for history.
  Alpaca SIP raw daily history also supplies the Scanner's process-local
  up-to-50-day REL VOL baselines when configured; IEX and unavailable clients
  leave that column unavailable. See [adapter](../engine/internal/broker/alpaca/README.md)
  and [history provider](../engine/internal/hist/alpaca/README.md).
- **TradeZero:** live REST execution plus portfolio WebSocket events. No market-data dependency. See [adapter](../engine/internal/broker/tradezero/README.md).
- **Yahoo Finance:** unauthenticated fallback daily history plus an
  off-by-default, experimental headline supplement (`[news].yahoo_enabled`),
  plus the optional Stock Info profile metadata path
  (`[stockinfo].yahoo_metadata`, enabled by default). The profile endpoint is
  undocumented and best-effort: Country and Sector are cached daily, and
  Industry is used only when Moomoo's Industry plate is blank. It follows the
  existing `US.<ticker>` symbol convention and is never part of the quote
  path. See [news](../engine/internal/news/README.md), [history provider](../engine/internal/hist/yahoo/README.md), and [Stock Info](../engine/internal/stockinfo/README.md).

## Contract facts

- U.S. stock one-second charts reuse the existing TICKER subscription and
  recent cache. Local tick recordings can recover earlier seconds.
  OpenD minute and daily history cannot recover one-second prices or volume.

- Symbols crossing OpenD use `US.<ticker>` form.
- OpenD 3203 `SnapshotBasicData.volumeRatio` remains an optional provider field at the feed boundary; the Scanner does not consume or expose it. Scanner `Vol` and dollar turnover use the snapshot's base daily fields; `Session Volume` uses the matching nullable `PreMarket`, base RTH, `AfterMarket`, or `Overnight` volume field and never adds session components. REL VOL is the snapshot daily volume divided by the mean raw Alpaca SIP daily volume from up to 50 preceding completed trading dates.
- OpenD 3249 `Qot_GetShortInterest` is the source for Reported Short Interest. It accepts one US security per request; eTape requests `num = 1`, uses the newest returned `timestampStr`/`sharesShort` record, validates a JavaScript-safe share count, and preserves the raw value without split adjustment. The Scanner worker only requests admitted board symbols, caches results in memory for 24 hours, runs one request at a time at least one second apart, and stays within OpenD's 30-requests-per-30-seconds limit.
- OpenD rank responses 3410/3413/3411/3412 remain Scanner discovery sources for price, change, and an initial matching-session volume. Snapshot 3203 supplies the base daily volume/dollar turnover and matching-session volume used for rows and filters; phase/pool-day provenance prevents stale session fallback. The UI thresholds remain raw shares/USD, while daily and Session Volume display units are saved independently.
- During RTH, Top Gainers and Top Losers can recover earlier-session rank
  candidates through the existing paced client. Each missing session/direction
  uses one shared top-100 page and at most one retry after a 31-second recovery
  cooldown. Inactive ranks carry no date. A live RTH snapshot and compatible
  extended price and previous-close reference corroborate an inactive rank
  candidate before admission. The normal shared snapshot rotation refreshes
  recovered candidates, with room reserved for current top movers.
- Extended-hours Scanner Session Volume uses OpenD Stock Screening V2 (3252),
  sorted descending by the matching pre-market, after-hours, or overnight
  volume factor, with a US-market filter and a single 200-row page. It can
  discover flat-price stocks outside the mover ranks. This is a bounded top-200
  candidate set, not exhaustive market coverage; an unavailable screen is
  shown as delayed rather than replaced by mover-only results. RTH reuses its
  existing volume-ranked source. See [Stock Screening V2](https://openapi.moomoo.com/moomoo-api-doc/en/quote/get-stock-screen.html).
- The live OpenD market-data client paces rate-limited request families at a
  shared seam across Scanner, chart, Watchlist, Stock Info, quota, and retry
  callers. It uses margins below published maxima, restores the remaining
  31-second request window from a durable checkpoint beside the database,
  retains the full startup wait when previous state is unknown, and uses foreground-first scheduling when
  Scanner requests compete for the same family. `Qot_Sub` has a separate
  one-second local spacing guard; the provider documents subscription slot
  quotas and the one-minute minimum before unsubscribe, but its subscription
  page publishes no call-frequency maximum. Subscriptions and caches are exempt
  from the initial rolling-request wait. Static info and the two quota counters
  retain independent five-second local gates. Checkpoints cover eTape's own
  requests; other clients can consume shared quota or provider capacity. The
  documentation does not establish frequency-counter ownership across connections.
  See [provider frequency and quota rules](https://openapi.moomoo.com/moomoo-api-doc/en/intro/authority.html), [subscriptions](https://openapi.moomoo.com/moomoo-api-doc/en/quote/sub.html), and [subscription status](https://openapi.moomoo.com/moomoo-api-doc/en/quote/query-subscription.html).
- Alpaca history restores the remainder of its one-minute request window and
  any observed longer reset/Retry-After from a durable checkpoint scoped to a
  hash of the paper key ID. Expired state permits immediate history/REL VOL
  work; unknown state retains the conservative minute. Runtime pacing remains
  150/minute with a reserved foreground token and response-header backoff.
  See [Alpaca market-data limits](https://docs.alpaca.markets/us/docs/about-market-data-api).
- TICKER ticks drive time-and-sales and live exchange-time-bucketed 10-second bars. K-line data drives one-minute and larger intraday bars. Once both versions of a minute finalize, a mismatch remains diagnostic and the K_1M range becomes a conservative envelope for its completed 10-second bars: highs/lows outside it are trimmed only when that candle's open and close already lie inside it. Open, close, volume, and unsafe candles remain untouched. The same rule applies when archived 10-second history loads after finalized K_1M history.
- OpenD K_1M and K_DAY turnover comes from the same K-line as the chart's
  OHLCV. An omitted turnover field is unavailable. The existing Alpaca and
  Yahoo chart history adapters deliver OHLCV and leave turnover unavailable.
- The chart's OpenD K_DAY subscription provides live OHLCV for the current US trading date. Historical daily bars come from history and cache reads. Weekly and monthly candles use both the historical and live daily bars. See moomoo's [real-time candlestick callback](https://openapi.moomoo.com/moomoo-api-doc/en/quote/update-kl.html).
- OpenD `TickerType` is preserved as an exact raw value plus a stable `Trade-Report Condition` enum at the feed boundary. The single-writer market-data core stamps independent Range-Eligible, Last-Eligible, and Volume-Eligible permissions from the US condition matrix; unknown and unsupported values fail closed while remaining visible. `typeSign` and `PushDataType` are retained as diagnostics/provenance, and delivery source never changes eligibility. The UI-hub Significant Print classifier keeps its existing transaction-category rules; Aggressor Direction remains the feed's liquidity-taking side, not participant identity.
- Cached OpenD ticker seeds are decoded and ordered chronologically before entering the same normalized tick path as live pushes. The startup seed is capped at 1,000 prints.
- Stock subscription and historical-K-line quotas are separate and tiered. A live subscription consumes one slot per symbol and subtype, so `K_1M` and `K_DAY` for the same symbol use separate slots. Stock history consumes one slot per symbol across periods in a rolling seven-day window; repeated requests within that window do not add slots. The documented stock tiers are 100, 300, 1,000, and 2,000 slots for each quota; option quotas are separate at 20, 60, 200, and 400. OpenD's account-wide counters are authoritative, while eTape's separately configurable `feed.quota_slots` admission cap defaults to the observed 300-slot entitlement. See moomoo's [quota rules](https://openapi.moomoo.com/moomoo-api-doc/en/intro/authority.html), [subscription status](https://openapi.moomoo.com/moomoo-api-doc/en/quote/query-subscription.html), and [historical quota](https://openapi.moomoo.com/moomoo-api-doc/en/quote/get-history-kl-quota.html).
- Broker adapters normalize venue payloads into `exec` domain types. Risk gates and venue arming run before adapter submission.
- In pre/postmarket, an eligible EXTENDED DAY STOP_LIMIT is held by the eTape
  engine and is not sent to any venue before trigger. The execution-grade
  OpenD Last-Eligible print lane triggers one linked venue LIMIT order; this is
  local custody, not broker protection. RTH and unsupported TIF/session
  combinations retain the existing broker-native route. See
  [execution core](../engine/internal/exec/README.md).
- A moomoo native Limit-if-Touched order in account snapshots retains its LIT
  type for display; eTape does not submit native LIT or infer a local trigger
  lifecycle for externally created orders. eTape-created LIT uses engine
  custody and reaches adapters only as a LIMIT child.
- Historical chart/backfill requests use completed offline-NYSE-calendar horizons and persisted explored-range coverage. Scanner REL VOL is separate: for sticky-pool symbols it requests one bounded Alpaca SIP raw `1Day` range covering up to the prior 50 trading dates, excluding the represented snapshot date. Raw Scanner bars are not persisted; only the compact in-memory mean/sample count survives until the represented-date cache expires.
- Focused charts combine the configured archive windows with concurrent OpenD K_1M and K_DAY cache reads in one ordered core seed and one UI snapshot. Scanner/watch warming is archive-only and cannot occupy the focused foreground slot. Alpaca fills uncovered ranges into the archive asynchronously and Yahoo is the optional daily fallback. If OpenD cannot validate a new US symbol, recent bars from either history provider can admit it. If a focused OpenD cache read fails, the chart refreshes after the background fill. `intraday_days` applies to focused charts and generic scanner/watch warming, not REL VOL. Both that setting and `daily_years` are plain calendar spans, including weekends and holidays.

## Estimated LULD boundary

The DOM's Estimated LULD Band is a local, display-only approximation. It does
not use Alpaca SIP data, does not call an official LULD band endpoint, and must
not be interpreted as a Limit State, Straddle State, Trading Pause, reopening,
or order/risk signal. It consumes OpenD's normalized Last-Eligible prints and
provider-health fields plus Moomoo's previous close; feed differences around
openings, corrections, reopenings, and halts can produce different values from
the SIPs.

Tier and ETP treatment come only from the dated checked-in registry at
`engine/internal/md/luld_registry.json`. The registry records its review date,
valid-through date, provenance, and explicit multipliers. The initial snapshot
is reviewed against the [LULD Plan](https://www.luldplan.com/), Nasdaq's [Tier 1
ETP section](https://www.nasdaqtrader.com/Trader.aspx?id=ETPSection1), and the
dated Nasdaq [ETP update notice](https://www.nasdaqtrader.com/TraderNews.aspx?id=ETA2026-34).
It is intentionally an allowlist: unknown or expired symbols show no band,
and there is no runtime fetch or name-based Tier 2 fallback. Moomoo's
[real-time quote fields](https://openapi.moomoo.com/moomoo-api-doc/en/quote/get-stock-quote.html)
and [security status values](https://openapi.moomoo.com/moomoo-api-doc/en/quote/quote.html)
are provider signals only.

## USDT perpetual exchanges

Binance Futures Demo uses `PERP.BINANCE-DEMO.<contract>` for public data and
execution. REST is pinned to `demo-fapi.binance.com`. The
`demo-fstream.binance.com` market and public WebSocket routes provide mark,
aggregate trades, candles and partial-depth snapshots. The demo catalog supplies
price and quantity filters, including separate market-order lots. Archive sizes
use the same 10⁻⁸ base-asset scale as Binance production.

Signed account reads require a one-way, single-asset Demo account. Opening
orders require isolated margin and matching exchange leverage. Closes use
`positionSide=BOTH` and `reduceOnly=true`. The adapter persists its client order ID
before submission and reconciles exchange order status with matching trade IDs
before publishing fills or a terminal state. It polls signed account, position
and working-order snapshots and allows cancellation of its own managed orders.
[Binance Futures Demo endpoints](https://developers.binance.com/en/docs/products/derivatives-trading-usds-futures/general-info#testnet-api-information)
· [Futures trade API](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/trade)

The perpetual router sends history and subscriptions to each instrument's
exchange and preserves its native symbol in stored observations. Binance uses
USDⓈ-M exchange information and candles, market streams for aggregate trades,
mark and one-minute candles, and public partial-depth snapshots. BingX uses
the swap catalog, trading-schedule exclusions, candles, and the public swap
socket's trade, mark, one-minute candle and depth snapshots. Binance and BingX
archive fractional base quantities as integers at a fixed 10⁻⁸ scale. eTape
decodes them for display at the WebSocket boundary. MEXC sizes remain native
contracts. Depth snapshots replace the board, and reconnects mark gaps in tape.
[Binance USDⓈ-M market data](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/market-data)
· [BingX swap market reference](https://github.com/BingX-API/api-ai-skills/blob/main/skills/swap-market/api-reference.md)

MEXC Live signs the exact Futures POST body, validates one-way isolated terms and
the effective leverage tier, and sends close orders with the confirmed position
ID and reduce-only flag. It reads executions by exchange order ID and verifies
their total against the order queried by external ID. The Settings check reads
positions, working orders and active TP/SL. MEXC Live openings are blocked when
the USD daily-loss cap is active, pending transfer-aware USD account valuation.
Chart Risk Entry refreshes private risk limits in the background and sizes at
the configured isolated leverage. It applies the preset cap and liquidation
buffer in Auto mode. The triggered GTC limit uses a fresh quote and the cached
signed terms. MEXC code 6002 records a definitive opening rejection. The
durable order journal reconciles fills by external ID after a lost response or
restart. The first confirmed fill and matching position bind the fair-price
stop to the position ID. The reduce-only market close rechecks that ID
against the live position before submission. [MEXC signing](https://www.mexc.com/api-docs/futures/integration-guide)
· [Order placement](https://www.mexc.com/api-docs/futures/account-and-trading-endpoints/place-order)
· [Account risk limits](https://www.mexc.com/api-docs/futures/account-and-trading-endpoints/get-risk-limits)
· [Futures error codes](https://www.mexc.com/api-docs/futures/error-code)
· [Active TP/SL records](https://www.mexc.com/api-docs/futures/account-and-trading-endpoints/get-current-take-profitstop-loss-order-list)

BingX Live uses `open-api.bingx.com` and USDT collateral. BingX Virtual uses
`open-api-vst.bingx.com` and VST collateral. Each venue binds its credentials
and order journal to its own environment. Ordinary orders use `positionSide=BOTH`
and sized exits add the reduce-only flag. The adapter converts integer lots to exact base
quantities and verifies one-way mode, the account position, collateral, mark and
the configured isolated leverage before opening. Both venues use the public
BingX feed for charts and depth. The BingX Live credential test reads balance,
position mode, positions and working orders. eTape accepts both the documented
JSON boolean and the quoted position-mode flag returned by BingX Live. The
generic Binance and BingX Futures API checks use their production read-only
endpoints. [BingX API environments](https://github.com/BingX-API/api-ai-skills/blob/main/skills/references/base-urls.md)
· [Swap orders and fills](https://github.com/BingX-API/api-ai-skills/blob/main/skills/swap-trade/api-reference.md)

Each BingX execution venue uses its own authenticated order WebSocket. An
execution update for a journaled order triggers an immediate, order-filtered
REST fill-history read. The stream's exchange order ID and cumulative
quantity let eTape skip the separate order-detail request when the event and
journal provide enough evidence. `TRADE_UPDATE` and `ORDER_TRADE_UPDATE`
notifications for the same order and cumulative fill are coalesced. eTape
persists the REST execution records once, after their quantities reconcile.
Incomplete history is retried with backoff. Order-detail and fill-history reads
are paced at BingX's documented 30 and 5 requests per second per UID,
respectively. The adapter honors rate-limit cooldowns.

The account snapshot continues to refresh equity, buying power and positions
every three seconds. Startup, reconnect, and discrepancies in working orders
use signed order-detail and fill-history recovery. While the private stream is
unavailable, the three-second order poll still reconciles pending orders.
Orders that require verified position ownership use signed order-detail
lookup. [BingX private order updates](https://bingx-api.github.io/docs-v3/#/en/Swap/Websocket%20Account%20Data/Order%20update%20push)
· [Order-detail limit](https://github.com/BingX-API/api-ai-skills/blob/main/skills/swap-trade/api-reference.md#9-query-order-details)
· [Fill-history limit](https://github.com/BingX-API/api-ai-skills/blob/main/skills/swap-trade/api-reference.md#13-trade-fill-history)

BingX Chart Risk Entry reads isolated margin, leverage and capacity, and
notional maintenance tiers from each account's environment. Signed position
rows supply the actual isolated `margin`, `liquidationPrice` and exact
`positionId`. The side capacity applies at the configured leverage. eTape
refreshes it in the background alongside margin mode and maintenance tiers,
with separate per-endpoint pacing. The signed account snapshot and public
BingX mark supply current position and price inputs. Chart entry dispatch
uses cached settings and posts a standard GTC limit at the buffered bid or ask.
Virtual and Live BTC-USDT marks agreed within five basis points in the rollout
check.

Use `POST /openApi/swap/v1/trade/closePosition` for whole-position stops. eTape
checks one-way mode, direction, isolated margin and the original position ID
using a signed account snapshot less than six seconds old. If the snapshot
cannot verify the position, eTape reads mode and the position before sending.
The journal stores the acknowledged `orderId` and schedules a fill lookup
immediately. The adapter rejects sized
position-ID closes because a one-way Virtual test filled a regular reduce-only
order with a mismatched ID. The dedicated route rejected a stale ID after a
reopen in Virtual. Missing close acknowledgements remain unresolved while the
original position is present, with no duplicate market close.
[Chart Risk Entry plan](plans/2026-11-20-bingx-chart-risk-entry.md) ·
[BingX close by position ID](https://github.com/BingX-API/api-ai-skills/blob/main/skills/swap-trade/api-reference.md#15-close-position-by-positionid)

The authenticated adapters save pending submissions next to the local database
before writing to an exchange. They retain ambiguous outcomes and query the
original ID after restart. eTape imports individual fills once and uses account
polls as the source of position quantities. Only eTape-managed orders can be
canceled from these routes. HTTP fixtures cover the request and reconciliation
protocols. The BingX Virtual Chart Risk Entry adapter also passed an exchange
cycle with a same-side add, half close and close of the remaining position.
BingX Live opening terms were verified with read-only requests.

## Research-only alternatives

Tiger, Polygon, Finnhub, Alpha Vantage, FMP, Benzinga-class feeds, and direct EDGAR/press-wire ingestion were evaluated only. No production runtime depends on them. Historical research remains at `41aa9993777cab4ea59e711775094c516032ebf2^:docs/`.

Volume Profile introduces no provider call or subscription. It reads retained normalized OpenD ticker observations, applies the existing Volume-Eligible condition matrix and conservatively deduplicates symbol/ET-date/sequence identities. It does not infer linked corrections/cancellations or treat candle history as proof of print coverage. Captured share volume and raw-price levels may differ from provider totals; neutral direction is included. See the [archive reader](../engine/internal/tickstore/README.md#volume-profile-reads).
