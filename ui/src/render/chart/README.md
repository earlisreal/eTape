# Chart Renderer

`ChartController` keeps `BarStore` and the engine's bars authoritative while
the chart derives its display series imperatively. High-frequency updates do
not flow through React state.

On the Daily chart, a dashed `Post` price line follows the latest live 1-minute
close during the chart's 16:00–20:00 ET post-market window. It disappears when that window
ends or the symbol/timeframe changes. The official Daily bar remains unchanged.

VWAP defaults to green (`#089981`) in light and dark charts. A saved custom line
color takes precedence.

## 10-second display

The stock `1s` chart uses the same viewport behavior with one-second
slots and the engine's trading-date boundaries. Recovered real bars and
coverage are loaded after the initial candle window. The renderer leaves
Data Gaps blank and synthesizes flat No-Trade Bars only in covered sessions.
Price remains visible on the native axis without a Bar Close Timer.

The `10s` display contains real bars, explicit Volume-Only Bars, and completed No-Trade Bars, plus explicit
time-scale whitespace for confirmed Data Gaps. The current incomplete interval
is never fabricated. A No-Trade Bar is flat at the previous same-session real
close with zero volume; it is not carried across premarket, regular, postmarket,
overnight, or weekend boundaries, and a new
session needs a real bar before quiet intervals can be filled.

A Volume-Only Bar is a real eligible-volume bucket with no Price-Forming Print.
It is flat at the prior trusted last-eligible close, retains real volume, and
keeps ordinary candle styling. TypeScript does not infer this state from candle
shape or volume. No-Trade Bars remain zero-volume synthetic display fills.

When the OpenD link is down, provisional No-Trade Bars are suppressed. A real
bar marked `gap` confirms a Data Gap since the previous trustworthy real bar;
the interval remains visually empty and any provisional No-Trade Bars in it are
removed. A delayed real bar replaces a No-Trade Bar at the same timestamp.

## Chart legend

Stock and perpetual legends start with OHLC and candle change. The panel header
shows the ticker and timeframe. On stock charts, Float follows Volume and
Turnover. Use **Chart settings → Show Float** to toggle the row. Float is
visible by default. Click **OK** to save the choice for that chart in its
workspace and layout exports.

The stock chart legend shows the hovered bar's Dollar Turnover, or the latest
displayed bar when the crosshair clears. Turnover sits beside Vol and wraps
as a label and value on narrow charts. The Volume eye hides both values and
the histogram, and shows Turnover again if **Show turnover** is checked.
Removing Volume leaves enabled Turnover visible on its own. Both values use
the chart theme's primary text color. All stock
timeframes show compact dollar amounts such as `12.5M`, with `0` for a
confirmed No-Trade Bar and an em dash for missing or incomplete totals.

## Volume Indicator

Each Chart Panel normalizes one canonical `VOLUME` instance with a stable
per-panel ID. The controller owns its local histogram and reads the same
`DisplayBar[]` as the candles, so it uses no engine indicator subscription,
`IndicatorStore` key, or chart-window hydration. Real and Volume-Only bars keep
their directional colors; synthetic No-Trade Bars and Data Gaps remain empty.

Volume stays within the lower 25% of the price pane. By default price reserves
that band. With Volume Overlap enabled, price extends into the volume band with
8% bottom padding to keep the lowest wick clear of the floor, and paints above
volume. Overlap caps rendered volume opacity at 50%, preserving lower
alpha and saved colors; colors resolve on style/palette/settings changes, never
per tick. Hidden or removed Volume restores ordinary price margins in either
mode. Showing or re-adding it uses the current overlap preference and data.

The controller applies overlap imperatively across candle, bar, line and area
styles, preserving the time viewport and the user's autoscale choice.

## Stock price precision

Each displayed stock price uses four decimals below $1 and three at $1 and
above. The main series and price overlays share this formatter because
Lightweight Charts can select an overlay as the axis source. Tick label
rounding and duplicate suppression preserve the grid coordinates and price
scale steps. Synced cursors, the legend, and chart price guides follow the same
display rule.

## Viewport behavior

The right price axis retains a wider measured gutter as its minimum, preventing
autoscale near zero from repeatedly including/excluding an edge candle and
shifting the whole plot. Longer labels can still widen the gutter.

For `10s`, an appended bar follows when the previous newest displayed slot is
at least partially visible. If it is completely outside the view, the current
range and zoom are preserved. Future Buffer space is consumed until four empty
bar widths remain; after that, the range shifts by the number of appended
slots while preserving its width. Corrections and gap repair preserve the
current viewport and zoom; a disappearing provisional tail keeps its logical
Future Buffer, while a generation replacement stays timestamp-anchored. While
a pointer or wheel gesture is active, bars keep painting but structural updates
preserve the gesture's current range; release reclassifies that final range
without replaying missed movement.
Symbol/timeframe changes start in Live View, and
Reset Chart View restores default spacing, four-bar right padding, and price
auto-scaling. The chart menu exposes Reset Chart View; it has no separate live
navigation command.

The visible 1-minute behavior remains unchanged: raw bars paint immediately
and its existing boundary-follow behavior is retained.

Sessions, drawings, and the legend consume the same display bars. The countdown
uses the newest eligible raw price from the active ET
trading day, so it remains useful through quiet or delayed buckets and ignores
far-future data. The market clock is estimated from OpenD's upstream server
timestamp and synchronized to the browser through WebSocket ping/pong; without
a valid sample, charts use browser time and retain the last valid offset across
a failed probe. A rate-limited `chart market clock boundary` trace records the
clock inputs used for diagnostics.

The merged price/countdown badge is the last React child in the chart host, so
React appends it after Lightweight Charts' native DOM. Its z-index 1 then paints
above the base axis canvas at the same level while the native crosshair canvas
at z-index 2 remains above it.

Order Price Pill graphics share a passive host slot after the native chart DOM
and before the countdown badge. Resting graphics at level 1 sit behind the
timer, native crosshair price and colored Preview Price Label. One pill rises
above those labels during drag, hover or keyboard focus, in that priority order;
release restores hover/focus priority without waiting for acknowledgement.
The original transparent DOM buttons retain drag, ×, keyboard and chooser
behavior above the native canvas. Graphics mirror their content and bounds
imperatively, are inert and hidden from accessibility, and add no focus stops.
Horizontal order lines are clipped at overlapping pill bounds so dashes stay
behind wide or displaced pills, including risk drafts and pending-price guides.
Risk Entry preview labels follow the actual snapped candidate price with only
pane-edge bounds; collision spacing applies to resting pills alone.

Chart drawings consume the Future Buffer as future chart positions. Their future
Drawing Anchors are not clamped to the newest loaded bar; incoming displayed bars
eventually align with those anchors.

A symbol open waits for the engine's `chart-ready` barrier and queries the
prepared candle window. Timeframe changes on a prepared symbol request the new
candles immediately. Each engine indicator gets a fresh runtime subscription
when its symbol, timeframe, calculation parameters or socket changes. Once
the candle window and the subscription's `indicator-ready` event arrive, the
chart fetches that indicator's history and updates its plot and legend. Live
updates that arrive during the fetch take precedence at matching timestamps.
The chart retires old subscriptions on a selection change and retains its saved
indicator layout and settings. Pan and zoom use the loaded history.
Older provider backfill is archive-only and appears on the next symbol open.
After a WebSocket reconnect, the chart restores the candle window without
resetting its viewport and re-subscribes engine-computed indicators. It pulls
their values through the newest candle after their individual ready barriers,
then resumes processing live candle and indicator updates.
Main-pane indicators autoscale against visible candles, while live bars continue
through imperative store/controller updates. Preserve chronological merge/dedupe
and controller disposal. Focused tests run with `npm exec vitest -- run
--project chart-core src/render/chart/ChartController.test.ts`; the full UI suite
runs with `npm test`.

## Visible high/low

Chart updates reuse the selected history and apply ordinary forming-candle
and indicator changes to the current point. Identical deltas leave the
series revision alone. Store revisions for older corrections and replacements
stay visible to every chart that reads the store. The 10s controller reuses
the unchanged display prefix during normal streaming and recomputes the
affected suffix. History replacement, uncertain continuity and clock or feed
changes can still rebuild from the full series.

The chart controller projects the eligible high/low anchors from its displayed
bars and current visible logical range. `VisibleExtremaPrimitive` renders the
projection imperatively on the main price series, so live updates and viewport
changes do not enter React state; synthetic No-Trade Bars and Data Gaps are
excluded.

## Crosshair Sync

The chart publishes pointer time and exact main-pane stock price to the UI-only
cross-window coordinator. Indicator-pane pointers share time only. In right
padding or the Future Buffer, the chart estimates time using its interval and
the newest displayed bar. Receivers map that time to a displayed bar or to a
visible future slot on their own timeframe. The future crosshair is a passive
overlay that leaves the viewport, scales, and chart data unchanged.

The receiver legend selects its mapped candle and shows the latest values over
blank space or after the cursor clears. No-Trade Bars and Volume-Only Bars are
eligible candles. Historical Data Gaps and off-screen positions hide the shared
cursor. Cursor movement stays outside React state. Legend and future crosshair
updates are coalesced to animation frames.

`orderCrosshair.ts` hides native horizontal feedback while risk/gesture overlays
paint their Order Preview Lines. Its setter accepts the current pointer event
so captured Risk Entry input still moves the normal vertical crosshair/time
label, including future blank space. Horizontal suppression composes with
Crosshair Sync visibility requests and restores on placement/cancellation.
Working-order drags retain native side coloring and order-tick snapping; normal
formatting/theme return on release. Action colors remain local to the active
chart. Full-line order hit testing uses `nearestPriceLines` with an eight-pixel
tolerance and returns all exact nearest ties for explicit selection.

## Volume Profile Indicator

The optional singleton `VOLUME_PROFILE` uses whole displayed buckets intersecting the viewport, including clipped edges; the last bucket ends at its nominal duration. Synthetic slots select time only, and Future Buffer-only views contribute no interval. It supports intraday raw prices across all sessions and is unavailable on D/W/M and in demo.

`VolumeProfileController` owns panel-private imperative snapshots, coalesces changes for 50 ms and refreshes committed data about once per second while visible and connected. New selections clear old graphics with Loading; same-selection failures retain Stale data; obsolete responses are ignored. There is no `IndicatorStore` key, ordinary subscription or React market-data state. `VolumeProfilePrimitive` draws a passive edge histogram inward to 20% width and POC/VAH/VAL pane guides; it supplies no autoscale or hit-test contribution. Placement defaults left and can be right; rows default 100 and Value Area 70%. Saved/imported inputs and styles normalize and collapse duplicate profiles. Tests cover selection, controller lifecycle, bitmap/DPR placement, coincident labels and subscription bypass.
