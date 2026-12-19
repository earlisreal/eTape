# Immediate Chart Risk Entry

Design confirmed on 2026-12-18.
[Implementation plan](../../docs/plans/2026-12-18-immediate-chart-risk-entry.md)

## Trading workflow

When I know where I want to exit a trade, I want to select that stop and
enter at the current market with a limit I can see. I want eTape to size
the order against my risk budget and protect each confirmed fill.

1. Focus a linked U.S. stock chart. Press the preset hotkey or click its
   Deck Button. No order has been sent.
2. Point at a price or candle. Review the side, entry limit, stop, shares
   and estimated loss as the market moves.
3. Click once. eTape submits a DAY limit immediately if the reviewed setup
   is still valid. There is no entry trigger, second price, Enter key or
   confirmation dialog. This preset always submits on click, including
   when **Auto-send Chart Risk Entry** is off.

### Example on a whole-share route

Bid $10.00, Ask $10.02, latest eligible trade $10.01, risk budget $100,
entry cushion $0.03 and protection cushion $0.02. Assume sufficient funds
and short capacity.

| Direction | Selected stop | Entry limit | Protective limit | Shares | Est. loss from last to stop | Est. loss at limits |
| --- | --- | --- | --- | ---: | ---: | ---: |
| Long | $9.90 | BUY $10.05 | SELL $9.88 | 909 | $99.99 | $154.53 |
| Short | $10.12 | SHORT $9.97 | COVER $10.14 | 909 | $99.99 | $154.53 |

The sizing distance is $0.11 per share. The preview highlights the estimated
$0.17 per share at the two limits because that loss would exceed the budget.
An immediate submission can rest, fill partially or fail to fill. A
protective stop depends on the running engine and market data. The estimate
excludes fees, and actual loss can exceed it.

## Preset

In **Settings → Orders & hotkeys → Add → Chart Risk Entry**, select
**Stock immediate** under **Instrument and direction**. Show that one
click submits. Leave existing presets, bindings and Deck layouts unchanged.

| Control | Behavior |
| --- | --- |
| Direction | Auto by default, or explicit Long or Short |
| Stop selection | Exact price or Candle. Candle uses the existing protective wick offset, default one valid increment outside the wick. |
| Stock risk source | Global Risk or preset risk. Support fixed dollars, available cash % and buying power %. Capture the chosen mode and value when selection starts. |
| Entry and stock protection Limit Cushions | Configure each independently in dollars, % of price, % of stop distance or Book level 1–60. |
| Protection Mode | Fixed, Trail Price, Trail Percent or Candle Trail. The selected stop bounds trailing protection from the first fill. |
| Cancel unfilled shares after | Enabled by default at 2 seconds. Allow a positive configurable duration or disable the timer. |
| Market protection during regular hours | Optional, off by default. Only protective exits can use market orders in regular hours. Entries always use limits. Extended-hours protection uses limits. |

Use the active chart in the focused window and its
[Link Group's selected Execution Venue](../../docs/adr/0005-link-group-owned-execution-venue.md).
Retain stock Chart Risk Entry session, account, arming, acknowledgement,
eligibility, capacity and fractional-share rules. Allow shorts on Simulator
and eligible Alpaca Paper and Live routes. A pinned chart, wrong instrument
or unsupported side shows the reason and sends nothing.

## Choosing the stop

- **Auto** uses pointer height. Below Bid selects BUY, above Ask selects
  SHORT. At either quote or between them, block the click. If a market
  update would reverse direction under a stationary pointer, invalidate
  the preview until the trader moves the pointer. A fixed preset never
  changes side.
- **Exact price** uses the cursor price in the main plot, including empty
  future space, snapped to the chart's order increments. **Candle** uses
  the time slot under the pointer. For BUY, place the stop below the low.
  For SHORT, place it above the high. A fixed direction needs only the
  candle's time slot. Auto uses pointer height even for a candle spanning
  both quotes. Follow [Reference Candle selection](../../docs/specs/2026-12-09-bar-based-chart-risk-entry.md)
  for chart styles, forming and historical candles, empty slots and Data Gaps.
- Independently validate the resulting stop. A long stop must be strictly
  below both Bid and the Last-Eligible Price. A short stop must be strictly
  above both Ask and the Last-Eligible Price. Block a stop already touched.
- Show a green **BUY** or red **SHORT** badge in the bottom readout as soon as
  the side is known. Use **Select stop** while Auto is unresolved. For an
  actionable preview, show the Initial Stop Price beside the badge, read-only
  price guides for the entry limit and protective trigger, and the quantity,
  Last-Eligible Price, risk from last to stop, budget, entry limit and
  protective execution terms. Keep the reason a setup is blocked visible in
  the readout.
- Update while stationary as quotes, eligible trades, data age, chart scale,
  forming candles, funding or position state change. Escape, right-click,
  focus loss or a chart, symbol or venue change cancels unsent selection.

## Pricing and sizing

For entry pricing, use Ask for BUY and Bid for SHORT. Use the gap between
that unadjusted quote and the selected stop for both percentage-of-distance
cushions. Resolve it once for the reviewed
setup. When protection uses **% of stop distance**, retain its resolved
dollar amount after dispatch under the existing [stock sizing rules](../../ui/README.md).

| Limit Cushion | Entry | Protection |
| --- | --- | --- |
| Dollars | Adjust the quote by the specified amount. | Adjust the selected stop by the specified amount. |
| % of price | Use the entry quote as the percentage base. | Use the protective trigger as the percentage base. |
| % of stop distance | Apply the chosen percentage of the gap to the quote. | Apply the independently chosen percentage of the gap to the stop. |
| Book level | Show the resolved price from the nearest usable level on the entry side and use it for the order limit. | Estimate loss at the stop and resolve the exit level when triggered. Use the existing protective fallback. |

Add for BUY and COVER, subtract for SHORT and SELL. Round outward using
the existing stock grid. For example, 0.5% above $10.02 gives $10.0701,
which rounds up to $10.08. A 25% cushion on a $0.12 gap adds $0.03 to a BUY.
Buy and cover use asks, short and sell use bids. A missing requested level
uses the closest usable level on that side, preferring the shallower level
on ties. Missing usable entry depth blocks submission.

Size from the adverse difference between the Last-Eligible Price and the
Initial Stop Price. Apply the existing funding, short capacity and share
precision rules. Check funding for a long at the reviewed entry limit.
Block a nonpositive distance or zero quantity. At final admission, the
engine uses its current fresh Last-Eligible Price and the reviewed share
count as the ceiling.

Show the estimated loss at the two limits. For Book level or active
market protection, estimate from the reviewed entry limit to the selected
stop and label it accordingly. Highlight an estimate above budget and
allow the one-click entry when the admission checks pass.

## What a click authorizes

1. Require a healthy feed, current book coverage and positive Bid and Ask.
   Each side must be at most 1,000 ms old and Bid must not exceed Ask.
   Require a trusted eligible trade for this symbol at most 2,000 ms old.
   Use receipt ages and check again at dispatch. Never park an opening
   request to wait for a trade, quote or recovery.
2. Capture the displayed context, side, selected stop, entry limit,
   protective terms and quantity ceiling on primary press. Submit once on
   a valid click release in that context. A forming wick or price update
   cannot change the captured terms. Dragging and double-clicking cannot
   submit additional orders.
3. Keep the exact reviewed limit if still marketable. For a BUY at $10.05,
   an Ask of $10.04 still permits $10.05. An Ask of $10.08 rejects the
   click. For SHORT, require Bid at least the reviewed limit. Never chase
   the market, change sides or substitute a new Book level price.
4. An invalid selection sends nothing and allows correction. A submission
   attempt ends selection, including on rejection. Show the reason in the
   existing toast. Require a fresh invocation to try again. An uncertain
   result stays visible until reconciliation and cannot be blindly retried.

## Fills, cancellation and protection

Lock the opening limit and quantity after submission. Allow manual
cancellation of the remainder. Keep normal post-fill protective controls.
Use the existing [protective price evidence](../../engine/internal/exec/README.md#protective-price-evidence)
for stop touches, including before the first fill.

| Event | Required result |
| --- | --- |
| First or later fill | Protect the confirmed quantity immediately. Adjust coverage for subsequent fills and reductions. |
| Timer expires | Request cancellation of only the unfilled entry shares. Time starts at dispatch. Partial fills and delayed acknowledgements never restart it. If acceptance is pending, record the request and send it as soon as the broker order can be canceled. Disabling the timer retains normal DAY expiry. |
| Protection becomes unavailable | Request cancellation of the opening remainder even with the timer disabled. Surface unresolved exposure and follow existing recovery rules. |
| Stop breached before any fill | Cancel the entry. Send no zero-share exit. Retain the breach so each late fill gets a reducing exit even after a rebound. |
| Stop breached after a partial fill | Trigger protection for covered shares and cancel the remainder. Cover later fills separately without duplicating an exit. |
| Cancellation still pending | Keep tracking fills until broker confirmation. A timeout alone does not trigger an exit. Never represent a cancel request as confirmed cancellation. |

### Adding to a protected position

Allow one pending same-side add to a fully protected Chart Risk Entry
position. Use the add's own risk budget. Show existing, additional and
combined shares and the proposed shared stop. Inherit the original exit
policy, cushion, trailing progress and deadline. Reject opposite entries,
unrelated working orders, incomplete coverage or a changed protection owner.

Keep or raise the long stop, keep or lower the short stop. On the first
ordinary add fill, apply the tighter of the proposed and current stops to
the combined position. Before that fill, a breach of **only the proposed
stop** cancels the add. Keep the original protection unchanged and exit
any late added shares separately. A breach of the actual shared stop
triggers the existing position's exit and cancels outstanding openings.
Account for each share once if these events overlap.

## Acceptance checks

- Exercise both example trades with a hotkey and a Deck Button, with
  global Auto-send on and off. Verify one limit, no waiting entry trigger
  and coverage matching confirmed fills. Repeat on a fractional long route.
- Hold the pointer stationary while a forming wick extends, the spread
  crosses the pointer and quotes expire. Verify updated prices, no silent
  side reversal and no command from a blocked click. Change the market
  between press and release and again before dispatch.
- For 909 requested shares, fill 200 before the two-second deadline.
  Confirm protection for 200 and a cancel request for 709. A late fill
  of 20 after timeout raises coverage to 220. Repeat with a confirmed
  breach before that late fill and verify separate exit coverage for 20.
- Start long 500 shares protected at $9.80. Propose an add at a shared
  stop of $9.95. Before any add fill, confirm a $9.94 crossing, then a
  late fill of 20. Exit only 20 and retain the original 500 at $9.80.
  Repeat with the original stop also hit and mirror both cases for shorts.
- Verify a rejected attempt, delayed acknowledgement, feed outage and
  restart. Confirm there is no repeat submission or duplicate exit.
  Surface any unprotected shares and required recovery action. Run with
  controlled data and simulated fills. Existing two-point, candle-triggered
  and perpetual entries retain their behavior.
