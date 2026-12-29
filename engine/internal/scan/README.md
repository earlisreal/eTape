# Scanner

Rule 201 live triggers require the provider's latest-price update timestamp to be on the current ET date and at or after that day's regular-session open; chart/archive readers use temporary retryable caches where their provider data is incomplete.

Session-aware scanner polling, float/snapshot enrichment, filtering, and UI publication. Request/response scans consume no subscription slots; endpoint rate budgets still apply.

Extended-hours and RTH polling have independent configured intervals; changing
one does not round the other to its ticker. Panel changes and **Refresh
Scanner** can wake a poll between timer ticks. Provider pacing still applies.

Manual refresh uses the panel's applied filters to check fresh discovery,
the current board's symbols and, for regular-hours gainers and losers,
eligible earlier movers. It preserves the board until it can publish
confirmed matches or a confirmed empty result. Pending candidates can
join quietly once verified. If the initial result times out, the existing
board remains available. A successful refresh replaces the mover checkpoint,
including clearing it when there are no matches.

Registering a workspace or changing panel filters wakes discovery immediately; endpoint pacing and source caches still bound requests. Pollers start independently of optional Alpaca asset metadata. Managed panels with a positive REL VOL minimum warm otherwise-eligible discovery candidates through the existing bounded pool before board admission, retaining all other filters; missing baselines still exclude visible rows.

The Top Gainers and Top Losers boards follow one trading cycle from the
scheduled NYSE close through post-market, overnight, pre-market, and the next
regular session. Each admitted symbol stays until the next scheduled close,
a filter rebuild or a manual refresh. At the open, rows keep their last confirmed price and change
until OpenD supplies a current regular-session snapshot. The RTH percentage
compares that price with the previous regular close.

A Scanner collects while its workspace or linked Monitoring is active.
Same-cycle admissions and their last values are saved in SQLite and restored
when the panel reopens with the same filters. During RTH, incomplete earlier
rank pages can be recovered in the background. Panels share one top-100 page
per earlier phase and direction, up to six initial calls if both directions
are in use. A failed request pauses recovery for 31 seconds and can retry
once. Uses of an inactive rank page require corroboration against a matching
extended price and close reference on a current RTH snapshot. Recovery seeds
only rows that pass the current filters with the live RTH price and
percentage. Filter changes also rebuild prior admissions against the live
filter. Recovered rows seed silently.

Each snapshot pass uses the existing shared 400-symbol batch. Current RTH
rank symbols have priority and the rest of the board rotates through the
remaining slots. Rank volume and session turnover are discovery inputs only: published `Vol` and `Turnover` come from the snapshot's base daily fields, with valid zeroes preserved and unavailable values sent as null. Published `Session Volume` uses the matching provider session field (`PreMarket.Volume`, base RTH `Volume`, `AfterMarket.Volume`, or `Overnight.Volume`), retains only same-session rank/snapshot fallback, and never adds sessions together. A positive minimum Session Volume is a raw-share admission floor across ranking modes; unavailable values fail it, changed filters rebuild admissions, and existing rows remain sticky. REL VOL is the latest base daily volume divided by the arithmetic mean raw Alpaca SIP daily volume over up to the preceding 50 completed trading dates. It has no time-of-day adjustment and does not add separate session fields. Its process-local worker fetches one bounded `1Day` range only for the sticky Scanner pool, capped at 30 symbols, and discards raw bars after building a compact mean/sample count. A contiguous shorter history is accepted only when snapshot listing metadata proves the shorter boundary; missing dates, invalid values, and zero means leave REL VOL unavailable and retryable. Request errors retry after 1, 5, 15, then 30 minutes; cache entries are keyed by represented snapshot date and stale worker results are discarded. Chart/archive history and `intraday_days` are not REL VOL inputs. A positive minimum REL VOL filters only new board admissions; pool warming ignores that threshold so history can load, and admitted rows remain sticky until the normal cycle/reset. The same 3203 snapshot also enriches each row with a derived/manual Rule 201 short-sell restriction estimate; the marker is informational and does not change scanner sorting, filtering, subscriptions, or order behavior.

Scanner rows also expose the provider-reported base daily Dollar Turnover represented by the latest snapshot. It is independent of the board's session cycle; premarket may therefore show the previous trading day's completed total. `MinTurnover` is a raw-dollar admission floor; existing board rows stay sticky when later refreshes are unavailable or below the floor, and pool warming keeps its existing REL VOL behavior.

Scanner price filters use the same session-aware provider price published in the `Last` column: premarket, RTH, after-hours, or overnight as applicable. `MinPrice` and `MaxPrice` are inclusive raw-price admission bounds; zero disables each bound, an active bound excludes missing/non-positive prices, and existing board rows remain sticky after admission until the normal cycle reset.

Session Volume is published as a nullable sortable row field and remains independent of the Scanner Panel's per-panel column visibility/order settings. Hidden columns do not disable their filters.

OpenD updates the overnight block while the base snapshot can still carry the
preceding regular close's timestamp. Overnight Session Volume and turnover
use the nested fields when the snapshot was received in the active overnight
cycle and the base timestamp belongs to that cycle or its preceding regular
session. An absent or stale block can use the current overnight rank fallback.

**TPM** (trades per minute) counts distinct timely execution reports during the
last 60 completed seconds, sampled each second from existing US ticker
subscriptions. Trades stamped up to 10 seconds ahead of the engine's current
second are held until their exchange second completes. After 10 completed
seconds of verified coverage, Scanner and Scanner History show an estimate
scaled to one minute, rounded to the nearest whole trade and prefixed with
`~`. The tooltip gives the observed duration. At 60 seconds the Scanner
shows the rolling count. A dash means unavailable or warming, and zero means
the observed window was quiet. Watchlist shows the count after 60 seconds.
The Scanner column is sortable beside Session Volume by default. The sort
applies to the table. Scanner Following continues with its ordinary sort.
Scanner History saves the latest valid reading at admission. If coverage is
insufficient, it saves the hit immediately and fills its TPM once from the
first available reading sampled within 60 seconds after the hit. The tooltip
shows the time of a later sample in ET.

Scanner History captures new Scanner Board admissions in the engine, with
the admission timestamp, session, Last, Change %, Float, and Session Volume.
Change % is the Scanner row's session-aware value at admission and stays
fixed as the board updates. Older entries show a dash for Change %. Creating,
resuming, or changing a Scanner seeds the first successful discovery silently.
Earlier-session recovery rows and closed-market rows are excluded. Each Scanner
can record a symbol once per scheduled NYSE-close cycle. The new after-hours
board can record hits on its first poll when the Scanner was already active.
The recorder batches SQLite writes separately from polling and sends a History
refresh notice after commit. History adds no feed demand. Manual refresh
seeds its matches silently, including matches added from delayed quote
batches. Subsequent ordinary admissions can alert and record as usual.

Reported Short Interest is a board-only asynchronous 3249 enrichment. The worker requests one US symbol at a time, paces requests at least one second apart, keeps a process-local 24-hour cache, and preserves the provider's raw `sharesShort` plus `timestampStr` report date without split adjustment. Missing or failed refreshes stay unavailable or retain the last successful value; enrichment never blocks rank polling and successful results republish the complete `scanner.rank` payload.

Test: `go test ./internal/scan`.

## Crypto List

The perpetual-feed router supports exchange-scoped catalog requests and shares a
five-second ticker snapshot cache per exchange across all windows. Snapshots
publish fresh, exchange-reported Last, Change %, and 24-hour USDT turnover for
catalogued contracts. MEXC supplies `riseFallRate` as a fraction and `amount24` for
turnover. Binance, Binance Futures Demo, and BingX supply `priceChangePercent`
in percentage units and `quoteVolume` for turnover. The browser
loads the catalog independently and joins quotes by exact contract ID. Crypto
Monitoring follows fresh rows with values for the selected list's saved sort.
