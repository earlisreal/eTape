# Refresh Alpaca eligibility in the Top Bar

When a trader selects a U.S. stock, show what the selected Alpaca Paper or
Live account currently reports for that symbol. Keep the four existing
**T M S F** tiles advisory. A green tile cannot guarantee that Alpaca will
accept a particular order.

## When to check

Request a fresh [Alpaca asset](https://docs.alpaca.markets/us/reference/get-v2-assets-symbol_or_asset_id)
in the background for the [Top Bar target](../../ui/src/chrome/hotkeyTarget.ts)
and its [exact Execution Venue](../adr/0005-link-group-owned-execution-venue.md).

| Event | Expected behavior |
| --- | --- |
| Workspace opens with a ready target | Check as soon as the symbol and venue are available. |
| Symbol or venue changes | Check immediately. A → B → A always gets a new check for A, even within one minute. |
| Workspace reconnects or the selected Alpaca venue reconnects | Check the current target again, even if the symbol stayed the same. |
| Alpaca rejects the current symbol for an eligibility reason | Flag the affected tile immediately and request a fresh check. |
| Target is cleared or no longer eligible for this lookup | Drop pending work for the old target and remove its tiles. |
| Target stays selected | Make no periodic Alpaca requests. At session boundaries, recalculate F from the latest flags and the engine calendar. |

Windows showing the same selection share the work. Ignore panel changes
that preserve the symbol and venue, quote updates and account balance
changes. Keep Scanner, Watchlist, pinned charts, Stock Info, Locates, other
brokers and perpetuals outside this change.

## What the trader sees

Keep **T** for Tradable and **M** for Marginable. **F** retains its current
session rules, including extended-hours eligibility. For **S**, explain both
Alpaca's Shortable flag and its [borrow classification](https://docs.alpaca.markets/us/docs/margin-and-short-selling)
in the tooltip. Apply these rules in order.

| S appearance | Alpaca response |
| --- | --- |
| Red, crossed out | Inactive, explicitly non-tradable or explicitly non-shortable |
| Green | Active, tradable, shortable and `borrow_status=easy_to_borrow` |
| Amber | Active, tradable, shortable and `borrow_status=hard_to_borrow`. A locate is required. |
| Gray | The available fields do not establish any of the above. |

Keep unknown flags distinct from an explicit **No**. An inactive listing
cannot show a green T. While checking, disconnected, rate-limited or after a
failed lookup, show gray tiles. Show the reason and the last successful check
time in ET for that venue and symbol, or **Never checked**. Keep the time
visible in successful tooltips too. Include the same information in accessible
labels. Never show a previous symbol's flags or timestamp.

### When the order and the asset disagree

Use new order rejections for the exact target. Match specific Alpaca reasons
such as “asset … is not tradable” for T and “cannot be sold short” or “not
shortable” for S. A non-tradable asset also rules out a green S. HTTP 422
and code `42210000` alone are ambiguous and also occur for pricing errors.
Ignore unrelated failures, duplicate events and historical order snapshots.

Mark the affected tile with **!** and include the broker's reason in its
tooltip. If the automatic check still says yes, show **!** alongside that
result. Keep the warning through a failed check or reconnect. Clear it only
after a successful fresh check when the trader switches away and returns.
Scope the warning to the venue and symbol so another account or stock never
inherits it. Never retry an order or request a locate.

## Protect trading capacity

Alpaca's [standard Trading API limit](https://alpaca.markets/support/usage-limit-api-calls)
is **200 requests per minute per account**. The asset request shares that
allowance with orders and account reads. The [account poller](../../engine/internal/exec/account_poller.go)
can use about 60 requests per minute for a live or demanded account.

- Allow at most **20 Top Bar asset requests per rolling minute per account**
  across windows, including reconnects, rejection checks and failed attempts.
  Count each outbound attempt once. Keep Paper and Live separate. Share the
  allowance across venue aliases for the same account. Reuse existing
  account responses to identify aliases without extra account requests.
  Keep account identifiers out of the UI payload and logs.
- Give orders, cancellations, risk checks and account polls priority. In the
  [Alpaca REST client](../../engine/internal/broker/alpaca/rest.go), admit
  background work only when the shared five-token bucket is full. Consume
  one token with `AllowWithReserve(4)` and send directly through
  `doHTTPWithHeaders` to avoid a second charge.
- Observe [Alpaca's limit, remaining and reset headers](https://forum.alpaca.markets/t/executing-orders/12029)
  across that account's Trading API responses. Defer background work when
  headroom is low. On HTTP 429, wait for reset or use a one-minute fallback
  if the reset is missing or invalid. Check this explicitly because
  [AllowWithReserve](../../engine/internal/broker/netx/ratelimit.go) does
  not check the bucket's blocked-until time.
- Keep only the latest pending target. When capacity returns, recheck that
  it is still selected and perform the deferred lookup once. Cancel obsolete
  waits on switch, disconnect or close. An ordinary network or decoding
  failure waits for the next qualifying event. There is no polling loop.

## Implementation sequence

1. **Isolate the display lookup.** [TopBar.tsx](../../ui/src/chrome/TopBar.tsx)
   currently queries every minute. The [hub](../../engine/internal/uihub/query.go)
   caches eligibility for a minute, then the [Alpaca adapter](../../engine/internal/broker/alpaca/alpaca.go)
   reads the same [startup directory](../../engine/cmd/etape/main.go) again.
   Add a read-only Top Bar capability to the exact adapter resolved by the
   [venue registry](../../engine/cmd/etape/boot.go). Use a bounded
   `GET /v2/assets/{symbol}` with the admission rules above. Reuse the
   [asset decoder](../../engine/internal/broker/alpaca/stock_margin.go)
   where practical. Validate the returned symbol and asset status, preserve
   omitted fields and treat a 404 as unavailable. Keep display results
   separate from the startup map used by [fractional orders](../../engine/internal/broker/alpaca/fractional.go)
   and the shared query used by route previews and [order sizing](../../ui/src/chrome/exec/commands.ts).
   Preserve [short-capacity checks](../../engine/internal/broker/alpaca/stock_short.go)
   at arming and activation. Order submission never waits for this lookup.
2. **Share a check across windows.** Define a dedicated asynchronous query
   and result in [Go WebSocket types](../../engine/internal/uihub/wsmsg/payloads.go).
   Include the exact target, refresh identity, nullable asset flags, borrow
   status, successful check time, session information and any deferral or
   failure. Regenerate [wsmsg.ts](../../ui/src/gen/wsmsg.ts). Coalesce
   equivalent requests in Go using the shared target revision or rejection
   event identity. A newer selection, reconnect or rejection must supersede
   an older request, even for the same symbol. Keep only bounded in-memory
   state. Provide a phase-only read for F that makes no broker request.
3. **Wire the Top Bar.** In [AppShell.tsx](../../ui/src/chrome/AppShell.tsx)
   and Top Bar, watch the engine connection, the selected venue's broker
   metadata and [ExecStore.onOrderRejected](../../ui/src/data/ExecStore.ts).
   The shell's current `appShellExecSignature` omits venue connectivity.
   Subscribe narrowly to the selected venue's `connected` flag so reconnects
   reach the tiles without re-rendering the shell on every account update.
   Keep existing rejection notifications. Avoid buffering lookups in the
   [offline outbox](../../ui/src/wire/WsClient.ts). Discard late responses,
   cancel superseded timers and retain the existing query for other brokers.
4. **Update the guides when shipping.** Document the display rules in the
   [glossary](../../CONTEXT.md) and [UI guide](../../ui/src/chrome/README.md).
   Update the [adapter](../../engine/internal/broker/alpaca/README.md),
   [hub](../../engine/internal/uihub/README.md) and
   [external API guide](../external-apis.md) with the lookup and its budget.

## Verification and rollout

- With a fake clock and HTTP server, change the asset after startup. Verify
  that switching back reads the new flags while order checks stay unchanged.
  Test inactive, missing, mismatched and partial responses, timeout, 429
  with and without reset, token reserves and independent account budgets.
  After 20 calls, select several more symbols and verify only the last one
  is fetched when capacity returns.
- Extend [hub tests](../../engine/internal/uihub/venue_eligibility_test.go)
  and [Top Bar tests](../../ui/src/chrome/TopBar.test.tsx). Exercise all S
  colors, T/M/F, timestamps, warning lifetime, irrelevant rejections, an
  out-of-order A → B → A response and session rollover. Advance time with
  an unchanged target and verify zero additional asset reads.
- In two browser windows with controlled data, switch symbols and accounts,
  reconnect and simulate a conflicting rejection. Verify one shared lookup,
  matching tiles, no replay of old rejections and no extra order or locate.
  Run focused Go and race tests, `gen-ts-check`, applicable lint, type,
  build and UI tests per the [validation guide](../../AGENTS.md#validation).

Ship the UI and engine together. A stock left selected can change at Alpaca
between checks. The timestamp and rejection warning make that limitation
visible. Other applications can consume account quota, so the local cap
cannot guarantee capacity. Rollback restores the previous Top Bar lookup.
No workspace, database or credential migration is required.
