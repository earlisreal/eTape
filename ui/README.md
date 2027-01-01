# UI

Press **Ctrl+Alt+P** in a workspace to show its local performance measurements.

The workspace shows a warning while an Execution Venue's positions and orders
are unverified. A separate warning identifies a paused or unavailable tick
recorder. The master trading lock has its own status.
The overlay reports recent animation callback gaps, estimated cadence,
input dispatch and next-frame timing, time spent checking panels for changes,
panel paint times, message and print rates, and chart reload counts. It counts
gaps above 1.5 times the estimated cadence from quiet frames. That reference
stays fixed while the window is busy. Visible high-refresh windows can be
compared using milliseconds and cadence. Press the shortcut again to clear
the measurements and close the overlay. Toggle it off and back on after a
display change to measure the new cadence. Samples stay in memory and the
overlay starts off.

Settings -> General -> Charts -> Overlap volume controls the application-wide
default (off initially). Each Chart settings dialog offers Follow app default,
On and Off; Ok saves a chart override and Follow app default removes it. Global
changes update following charts across open workspaces through existing config
sync, while explicit overrides stay fixed. Layout exports preserve inheritance
and overrides, so imported following charts use the destination app's default.
Volume Overlap keeps volume in the bottom quarter behind price, caps its opacity
at 50% without changing saved colors, and lets price use that space in every
supported chart style with 8% bottom padding below price. Volume visibility
remains in its indicator controls.

Use **Chart settings → Show trade markers** to show or hide fill diamonds for
buys, sells, short sales, and buy-to-covers. Open the dialog from the chart
gear or right-click **Settings…** and click **OK** to apply. Markers are visible
by default. Each chart saves its choice in the workspace and in layout exports.
Turning markers back on also reveals fills received while they were hidden.

Use **Drawings** in each Chart Panel header to show or hide its floating drawing
toolbar. Drag the grip to save its position for that panel. If the panel gets
smaller, the toolbar moves inside the visible area and wraps in narrow panes.
The saved position is used again when the panel has room for it.

Settings groups appearance, sound, workspace backup, trading controls, and broker
connections behind persistent navigation. Dialogs share light/dark styling and
close with Escape, their close button, or a click outside; nested confirmations
close first. General preferences save as you go. Orders & hotkeys requires Save
before closing or switching sections. See the [chrome guide](src/chrome/README.md)
for the interaction conventions.

**Settings → General → Trading → Show Lock Trading button** is checked by
default. Uncheck it to free space in the Top Bar while trading is unlocked.
**Unlock Trading** appears whenever trading is locked. Check the preference
again to restore the manual lock button. The setting saves across workspaces.

Search **Crypto List** for USDT perpetuals and open a contract in its Link Group.
Time & Sales, DOM Ladder, and Order Ticket also offer **Browse USDT perpetuals**
next to the symbol. Add the MEXC
Perpetual Simulator in Settings → Venues & creds, then select it as the Link
Group's Execution Venue for paper orders on MEXC markets. Choose **Stocks** or
**Crypto** in the linked Account header, then pick a configured account from
the **Execution Venue** dropdown. The crypto account determines the exchange.
Each Link Group remembers its last crypto exchange and restores its last
symbol and account for stocks or for the selected exchange. If the group has
no saved symbol for that market, pick one from Crypto List or the market picker.
MEXC paper and live share the MEXC feed, and BingX Virtual and Live share the
BingX feed. Binance Futures Demo uses its demo feed. You can browse exchanges
without a trading account from the market picker or a standalone Crypto List.
Explicitly switching from paper to live or returning from paper to a saved live
perpetual account requires confirmation.
For MEXC Live Chart Risk Entry, review and enable Stop-Limit for the account in
Orders & hotkeys. The preview reads the contract's isolated leverage and size
limit from the selected account for the entry direction. Auto sizes at that
leverage when it fits the preset cap and liquidation buffer. A fixed leverage
preset must match MEXC. Change the contract's isolated leverage on MEXC if the
chart flags a mismatch or cap. The linked chart and Account show the planned sell or cover
stop as pending until a fill and its position reconcile. The engine-held stop
then covers the confirmed quantity, including while the limit remainder rests. Account lets
you resume paused MEXC orders.

The Windows title-bar favicon stays transparent and uses the original small-icon
grid so all five bar rows stay separate at 16–40 px. The engine gives its owned
Chrome windows an explicit taskbar identity and icon resource matching the
`.exe`/tray's pale rounded tile, with the mark filling 75% of its width. Fallback browsers keep their
normal favicon behavior. Favicon and manifest derivatives remain transparent.
Regenerate browser assets with the [icon generator](../scripts/gen-icons.sh).

Choose **Trailing Stop** in the order ticket, or save a `TRAILING_STOP` order
template for a hotkey/Deck button. Configure a positive price/percent distance
or an intraday candle reference, position percentage, daytime sessions and
LIMIT execution recipe. Chart Risk Entry presets offer Fixed (default), Trail
Price, Trail Percent and Candle Trail protection; both chart prices still size
the entry. To replace fixed protection, cancel it and submit a new Trailing Stop
from the ticket or a standalone trail template. Derived stops expose
Edit/Resume/Cancel and cannot be dragged. See the
[execution UI guide](src/chrome/exec/README.md) for run-bound lifetime and data
readiness behavior.

Add **Alerts** through Add Panel to manage engine-owned price alerts across all
workspaces. Its Alerts tab holds saved definitions; History retains every trigger,
including entries whose definition was deleted. Create via the chart's bell tool
or context menu; drag a dashed amber level to preview, then confirm in the shared
exact-price editor. Cancel and Escape discard proposals. Click a symbol in
Alerts or History to load the panel's selected Link Group. Choose a color first;
ungrouped Alerts and Watchlist panels cannot navigate. Watchlist retains its
double-click row navigation and single-click selection.

Enter a ticker in **Add symbol…** in the Watchlist header and press **Enter**.
In a narrow panel, click **+** to open the field. It stays open after a successful
add so you can enter another symbol. Press **Escape** or click outside to close it.

Drag from any cell in a Watchlist row and drop on another row's upper or lower
half to save the move above or below it. With a row focused, use **Alt+Up** or
**Alt+Down** to move it one place. Clicking a column header cycles through
descending, ascending, and saved order. Return to saved order to move rows.

**Session %** and **Session Vol** show Scanner’s current US-stock session
change and share volume. Regular trading compares price with the prior regular
close. Pre-market, after-hours, and overnight use moomoo’s matching session
figures. The **Session %** and **Session Vol** column tooltips identify the
session. Dashes mark closed or unavailable values. Some extended-hours quotes need another trade
to confirm that the figures belong to the active session. In the Watchlist
gear, use **Return to saved order** if the active sort column is hidden and
you want to move rows.

**TPM** shows a rolling 60-second trades-per-minute count in Watchlist.
Watchlist shows TPM only for symbols already streaming live trades. A dash marks
missing coverage or warm-up, and zero marks a fully observed minute with no
trades. TPM appears beside **Session Vol** by default and can be sorted or hidden
like the other columns.

The Scanner results table uses the standard arrow cursor. Click a column
header to sort or a row to select it. Single-clicking a row in Scanner or
Watchlist applies the same thin accent outline. Clicking a new Scanner hit
clears its left-edge marker.

Use the Panel Header’s settings gear to show or hide **Columns** in Scanner,
Scanner History, Watchlist, Crypto List, Account, Locates, and Connection.
Account’s gear lets you choose any of its five tables. In Scanner,
**Filters** and **Columns** share the gear. Scroll the filter fields in a
short window to reach **Apply**. Escape or an outside click discards the
filter draft. Column visibility changes take effect immediately.

Drag a column label to move it, or press **Alt + Left/Right** with its label
focused. Drag its right edge to resize, double-click the edge to auto-fit, or
press **Left/Right** on the focused separator. Hiding a column keeps its
position, width, and active sort. The gear shows any hidden sort and offers
the table’s usual order where applicable. **Reset columns** restores the
selected table’s default widths, order, and visibility. Each panel instance
saves its own layouts with the Workspace and its exports.

Click **↻ Refresh Scanner** beside the speaker to run the applied filters
again for this panel. The Scanner rechecks its existing symbols as well as
fresh rankings. It keeps the previous rows and marks while waiting, then
replaces the list and clears both the amber new-hit highlights and the
selected row outline. The reload is quiet, including matches confirmed by
later quote batches. New hits can alert again, even after an empty result.
If the refresh fails, keep scanning from the previous board and try again
with the same button. Refresh is disabled during the closed-market preview.

Add **Scanner History** to review when a symbol first appeared on one
Scanner Board. Choose a Scanner from the workspace and a New York date.
The newest hits are first, with the hit time, price, Change %, float, and
session volume as they appeared at the hit. Change % uses the source Scanner's
session-aware value and stays fixed as prices move. Missing values, including
Change % on older hits, appear as dashes. Double-click a
row or press Enter on it to load its symbol into the panel's Link Group and
clear the symbol's current amber highlight in the selected Scanner. Opening
a row from an earlier date also clears the current highlight. Single-click
selects the History row. A fresh hit can highlight the symbol again.

**Time (ET)** displays hours and minutes. Hover over a hit time for the exact
time including seconds. Drag a column header to move it, or use **Alt + Left**
and **Alt + Right** while its label has focus. The header uses the arrow
cursor on hover. Drag the right edge to resize,
use the arrow keys while the edge has focus, or double-click the edge to
auto-fit. Hold a header drag near either side of the table to scroll to
off-screen columns. The workspace saves the layout for each History panel.
Open the panel’s settings gear to show, hide, or reset its columns.

Active Scanners record independently of this panel and sound settings.
Startup and filter changes seed the board silently. Local history covers
30 trading days and includes removed Scanners until their hits expire.

In a stock workspace, use **Use this Watchlist** or the Scanner header's
**Follow Scanner** switch to fill that window's pinned charts. On a Scanner that's off,
the switch starts Following that Scanner. Turning it off holds the chart
symbols. The Scanner's gear menu shows the current session and filter settings.
Each window has its own **Following** switch in the top bar and saves its own selection. The Watchlist uses the shared
saved order. While Watchlist Following is on, use the arrows beside
**Following** to move through pages. **Next** wraps from the last page to the
first, and **Previous** wraps from the first page to the last. Each page fills
as many charts as the window has pinned, and a short last page clears the
extra charts. The window remembers its page across reopening, turning
Following off, and switching sources. If that page disappears when the list
or chart count changes, the window moves to the last available page. Turning
Following off holds the current symbols. To build a second chart wall,
choose **New window → Monitoring layout**, or start with **Blank** and add panels.

In the built-in stock **Monitoring** workspace, a floating number in the lower
left of each ranked chart shows the symbol's Following rank. Its background
appears on hover or keyboard focus. The source Scanner or Watchlist shows the
same number beside its ticker. Scanner ranks use the Following sort, and
Watchlist ranks use saved positions across all pages. Click a chart number to
find its source row. Pick a color from **Main** beside **Following**, then
double-click a chart number to load that symbol through the chosen Link Group
and bring Main forward. A numbered Watchlist row opens Main through the
Watchlist panel's own Link Group.

Find the TradingView Lightweight Charts attribution and license in
**Settings → About**.

Popup symbols prefer the most recently used grouped Alerts Panel across open
Workspaces in the same browser profile, including background windows and
inactive tabs. Without a grouped Alerts Panel, they use the source color saved
when the alert was created. Edit and Rearm preserve that color, and trigger
snapshots retain it after definition deletion. Older or ungrouped-source alerts
remain valid; if neither destination exists, choose a color in an Alerts Panel.
View alerts remains available. Symbol activation updates existing group followers
without creating charts, changing venues, or bringing another workspace forward.

The low-rate alert store is separate from live tick rendering. Live burst popups
and Beacon audio use engine connection claims so windows cannot duplicate sound.
Use General → Sounds for Beacon enable/Preview and existing master volume.

Named workspaces are cataloged in engine config (`windows.v1`) by stable UUID; `main` is unnamed and immutable. `monitoring` is the reserved permanent Monitoring Workspace: the catalog opens or reuses its named browser window, and its first missing document is seeded with four unassigned charts, a Scanner, and unassigned Stock Info. Browser Web Locks serialize catalog edits and prevent deletion while a workspace is open.

React/Vite shell around imperative market-data stores and renderers. Wire messages enter `src/wire`, route into `src/data`, then panels/controllers schedule chart or canvas work. The Account panel keeps live Open Orders and the read-only Closed Orders projection in the imperative execution store; the upper tab is session-local while each table's sort preference is persisted. Time & Sales ticks retain the engine-stamped Significant Print level in the imperative tape ring; the separate `md.tape.status` read model feeds read-only settings text. React owns layout/settings, never high-frequency payload state.

**New window → Crypto Monitoring** opens four pinned charts and a Crypto List.
Add **Crypto List** to any workspace and choose MEXC, Binance, Binance Futures
Demo, or BingX. The full contract catalog is searchable as soon as it loads.
The list shows Last, exchange-reported Change %, and 24h Turnover in USDT.
Missing quotes display as a dash. Click a column header to sort. Each list
saves its exchange and sort, with highest turnover first by default.

Assign the list and Chart the same Link Group color, even across windows.
Search by coin, pair, or contract ID. Double-click a row or activate its Market
button with Enter to load the exact contract. Press Enter in search when there
is one match. If using **Follow Account**, give both panels the same Link Group
color. The list follows the Account exchange and pauses while the group is on
Stocks or lacks an account for the exchange.

Use **Sync to Following** to fill the pinned charts in Crypto Monitoring.
**Use this List** selects a different Crypto List as its source. Following ranks
the full list by its saved sort and uses fresh quotes with a value for that
column. Typing in search only narrows the table. Stock and Crypto Monitoring
follow their own sources. Charts keep their symbols when Following is off or
quotes are stale.

Set **Default crypto exchange** in **Settings → Data & storage**. The market
picker and Crypto Lists set to **App default** follow this preference.
**Settings → Venues & creds → Preferred crypto account** adds an explicit
**Use preferred account** action to a compatible linked Order Ticket.
For a contract on a different exchange, **Open on** loads the matching contract
on the preferred account's exchange. The account selection is a separate action.

Each Scanner Panel persists its own filters with its workspace document and
keeps a separate sticky board, sorting, seen state and sound eligibility in
`ScannerStore`. The engine shares discovery and request budgets across panels.

Older saved or imported layouts drop the retired end-of-day Screener tabs and
keep the other panels in their existing groups.

Closing a workspace pauses its Scanner demand; an enabled Monitoring workspace
keeps a saved legacy cross-window Scanner Source active while its host window
is closed. Session Volume sorts by current session shares and reports the age
of its shared top-200 discovery page.
The oldest quote timestamp appears inside the Scanner's filter settings.
Clicking, double-clicking or right-clicking a new arrival acknowledges it only
in that Scanner Panel and clears its amber fill and bold text. Single-click
selection keeps a thin outline without an amber fill; double-click loads the
symbol into the linked group.

Grouped charts project open orders into an imperative overlay with compact
`price ×` controls on the right price axis, without B/S prefixes. BUY/COVER uses chart
green and SELL/SHORT chart red across LIMIT, STOP_LIMIT, LIT and draft previews.
Hover the price for shares, side, order type, execution limit and current status;
routine left-edge labels and risk amounts are hidden. Same-side, same-type
orders at one price share a `price (count)` chip and individual-order chooser; opposing
sides stay separate. Nearby chips are spaced without moving their price lines.
Drag a working price or use its arrow keys to adjust; × keeps the existing cancel
target. The overlay follows the execution store; market ticks stay outside React
state. Engine-held orders expose local custody in the tooltip before triggering
and become venue LIMITs only after a fresh eligible print. Chart Order Gestures
retain modifier-click submission. Holding a bound modifier shows a side-colored
Order Preview Line and a read-only Preview Price Label. Preview labels match the
normal crosshair label font, size and left alignment on the price axis, with white
text on a BUY/COVER green or SELL/SHORT red background. Clicking restores the normal
crosshair and uses the existing submitted Order Price Pill. Escape discards the
preview until modifiers are released. Selection hides the native horizontal
crosshair and Native Crosshair Price Label, while vertical/time feedback stays
normal. Blockers and uncertain outcomes remain visible.

Settings → Orders & hotkeys → Add → Chart Risk Entry creates a risk preset and
hotkey. Choose **Auto (chart and gesture)** under Instrument and direction to
use one preset on stock charts and MEXC or BingX perpetual charts. Focus a grouped
chart, press the hotkey, then click the entry trigger and protective stop or
drag between them. A lower stop gives a long. A higher stop gives a short on
Simulator, Alpaca Paper, Alpaca Live and supported perpetual venues. The preview shows the side, which locks on release or
the second click. Auto uses a fixed risk amount in USD, USDT or VST or a percentage
of cash or collateral. New perpetual presets default to **Auto** under
**Perpetual leverage**. Choose a cap, or select **Fixed** to enter the isolated
leverage yourself. Existing fixed-leverage presets retain their values. The
preview includes estimated loss, leverage and initial margin at the drawn
trigger. BingX Auto uses the configured isolated leverage and can use the
exchange ceiling as its cap. The chart warms signed opening terms before the
gesture. With **Auto-send Chart Risk Entry** enabled, completing the drawing
arms the entry immediately when its opening data is ready.

For one-click U.S. stock setups, choose **Stock candle long** or **Stock candle
short** in the preset's **Instrument and direction** selector. Bind each preset
to its own hotkey and set the risk budget, Limit Cushions, Protection Mode, and
the entry and protective wick offsets. Each offset defaults to one price
increment outside its candle edge.

In a linked Candlestick or OHLC Bar chart, press the preset's hotkey to show
**LONG** or **SHORT** in the bottom readout. Hover over a candle to see the
stop beside the badge, along with shares, estimated loss, and entry.
The readout follows a forming candle as its range changes.
Click the candle to arm the displayed setup. An already-crossed trigger can
activate immediately through the preset's execution rules. Press Escape to
discard the selection. [Bar-based Chart Risk Entry specification](../docs/specs/2026-12-09-bar-based-chart-risk-entry.md)

Choose **Stock immediate** to submit a risk-sized DAY limit by selecting
only the protective stop. Set **Auto**, **Long** or **Short**, then choose
**Exact price** or **Candle**. On a linked stock chart, start the preset
with its hotkey or Deck Button. In Auto, point below Bid for BUY or above
Ask for SHORT. A candle selection uses the low for BUY and high for SHORT
with the preset's protective wick offset.

The bottom readout shows **BUY** or **SHORT** as soon as the side is known and
places the previewed stop beside it. While Auto is unresolved, it shows
**Select stop**. The readout also shows why a setup is blocked.

The chart sizes shares from the Last-Eligible Price to the selected stop.
It highlights estimated loss above budget at the two execution limits. For
Book-level or active market protection, the estimate uses the selected stop
as the exit price. Click once to send the reviewed limit and protect confirmed
fills. The engine rechecks sizing against the latest eligible trade with
the displayed shares as the ceiling. If the market moves past that limit
before dispatch, start a new setup. Both quotes
must be at most one second old and the symbol's eligible trade at most two
seconds old. If the chart says **fresh bid and ask required**, the same
selection becomes actionable again when both quotes are current.
A stationary pointer never silently reverses the preview.
An optional timer requests cancellation of unfilled shares after two
seconds by default. Stop breaches and protection interruptions can also
cancel the remainder. All four stock Limit Cushion options are available.
Regular-hours market execution is optional for the protective exit.
[Immediate Chart Risk Entry specification](../.scratch/immediate-chart-risk-entry/spec.md)

Open **Chart Risk** in the Top Bar to set one active Global Risk budget for
linked U.S. stock presets in every workspace window. Choose **Fixed dollar**,
**Available cash %**, or **Buying power %**. Each mode remembers its last
applied value. The percentage modes show an estimated dollar budget using
the linked stock chart's execution account when a fresh balance is available.
**Apply** sets the budget for the next chart entry. An in-progress gesture
keeps the risk mode and value it captured when it started.

The Top Bar editor shows how many stock presets use Global Risk. Select
**Manage stock presets**, set **Stock risk source** to **Global Risk** on each
existing Chart Risk Entry, Candle Long, or Candle Short preset you want to link,
then **Save**. The two-point stock preview shows the estimated risk for the sized quantity.
The Top Bar shows the active Global Risk budget. Existing presets start with their saved sizing.
New stock presets default to Global Risk once configured. A linked Auto preset uses its local
perpetual budget on perpetual charts. Hotkey backups carry the preset's risk
source. Imported Global Risk presets use the destination's global budget once
it is configured.

Stock Chart Risk Entry offers **% of stop distance** independently for entry
and protection. For example, 5% of the distance between a $100 entry and a
$99 stop gives a $0.05 cushion. The drawn setup shows estimated risk. Hover the entry or stop price pill
during manual review to see its calculated limit when it differs from the trigger. Editing an armed
trigger recalculates the setup before dispatch. A dispatched entry leaves
protection with the last reviewed dollar cushion.

The selected Protection Mode applies to stocks. For a drawn setup, instructions
and warnings appear over the bottom Volume area. The stock preview shows side,
shares, and estimated risk beside the drawing arrow. **RTH market** indicates
that at least one leg can execute at market in regular hours. Hover either
price pill during manual review for its Book level or calculated limit, market
policy, custody, expiry, and Enter/Escape shortcuts.
On MEXC or BingX, drag either pending line or use Up/Down on its price pill to resize the
entry. BUY pairs with a lower SELL stop and SHORT pairs with a higher COVER stop.
Either pending cancel button cancels the setup before the limit is sent.
At the trigger, the order uses ask plus cushion for BUY or bid minus cushion
for SHORT. After a confirmed fill, the separate protective stop can be moved
on its own. An amber triangle in the stock protective stop's price label
appears after a confirmed fill when estimated loss exceeds the original risk
budget. Hover over the label to see the percentage over budget. The estimate
uses the average entry fill, the protective exit price, and the remaining
protected shares. A Book level stop uses its trigger until activation resolves
the exit limit. The triangle and percentage update during a stop drag and
clear when the estimate comes within budget.
On a fully protected Chart Risk Entry long position, the same two points create
an add with its own risk budget and one shared stop. The SELL must keep or raise
the current stop and remain below BUY. The preview shows the added shares, total shares if filled, and any shared
stop move. The stop move takes effect on first fill.
Existing Protection Mode, Sell Limit Cushion and trailing progress are retained;
one pending BUY (including a partial/cancel-pending remainder) blocks another add.
For a protected short, the COVER keeps or lowers the shared stop on first
fill. Alpaca checks that the stock is easy to borrow at arming and activation.
Auto-send applies when Alpaca Live is selected and armed.
Canceling an add leaves filled shares protected. Pending BUY hover details show
the proposed shared stop; a stale protection owner requires a new chart draft.
Stock protective stops resume after a market-data gap on the next eligible
trade for the stock once broker positions are ready. **Account → Open Orders**
offers **Resume** for paused protective stops. Hover a fixed stop's **Paused**
badge to see the reason.
On BingX Virtual and Live, use the same chart gesture to add to a long or short
with a healthy shared stop. The preview shows existing, added and total lots.
The stop may stay at its current price or tighten on the first add fill. A
partial sell or cover from the Order Ticket reduces the size shown on the
whole-position stop. Use **Resume** in Account when the held stop is paused.
A green BUY or red SELL Order Preview Line follows the proposed risk trigger,
with a read-only Preview Price Label and no × action. Selected draft endpoints
retain their Order Price Pills, including while another price is being selected
or edited. Fixing the pair or finishing an edit restores the normal crosshair.
A centered red arrow connects the BUY and protective SELL trigger levels without
a shaded rectangle. Whole shares and estimated dollar risk update beside it as
SELL follows the mouse and remain through draft review and edits. The estimate
uses cushion-adjusted limits, funding constraints and the completed preview's
submission quantity cap; invalid or stale sizing shows a placeholder and blocker.
The readout stays inside the main price pane, follows price-scale changes and
passes pointer input through. Notional stays hidden. Drag either endpoint or its axis chip to
adjust; Enter submits and Escape or either draft × discards the entire setup.
Right-click, focus loss and context changes cancel.
The global auto-send setting defaults off. When enabled, completing placement or
releasing a moved endpoint of a completed draft submits automatically. Adjusting
only the first BUY, clicking an endpoint without moving it, and keyboard draft
edits do not auto-send. Enter remains available for manual submission.
Both paths refresh the route and revalidate account, position and execution
checks. Missing or stale eligible trades allow the engine to accept the pair;
its chart marker's hover details show `Waiting for market data` until a fresh
trade arrives; no waiting label covers the chart.
A trusted fresh trade that already meets BUY can activate immediately. Otherwise
the accepted entry waits for a qualifying fresh trade until normal expiry or
cancellation. A failed route query or another admission blocker retains the
draft with its reason; Enter or a completed price correction starts another
attempt. Unknown outcomes cannot be resent, and there is no UI retry loop.
Each failed attempt also shows one standard four-second error toast with its
symbol, Execution Venue, and reason, including closed-session blockers. Auto-send
reports after completing SELL or a price correction; manual mode reports on Enter.
Late failure replies still identify the original submission after changing chart
context. Entry rejection, linked protection rejection, and unknown entry
activation show once per new outcome in every open workspace window.
Unknown outcomes warn to verify Orders and avoid
resubmitting; a later confirmed rejection is a distinct alert. Repeated deltas,
repaints, and initial/reconnect snapshots do not replay failure toasts. Persistent
draft/order status remains available after dismissal.
Submitted linked markers request edits on release, showing updated shares
on hover and an above-budget warning after activation. Bottom chart order notices
clear after five seconds; a repeated notice restarts the timeout. Changing the
chart symbol or Execution Venue clears the notice immediately. Pending and
unknown order status remain on their markers. If a moved stop would
trigger immediately but working sells leave too few shares available, the chart
shows the rejection and the existing stop stays armed. Waiting linked protection
shows planned shares; deferred position sizing shows its percentage until the
trigger determines actual shares. Cancel Protection leaves
filled shares open. Current protection problems appear once per symbol in the
selected Account panel across its tabs, using broker-verified position quantities.
The engine automatically checks unresolved problems; pending/failed checks show
checking/unverified text and retry automatically. Confirmed-flat exposure stays
resolved through restart and later trades, while new late fills remain visible.
Unavailable position data shows `Positions (?)`. No manual Refresh is required.
Cash % and BP % configure loss budgets, excluding fees and execution risk.

Built-in and newly added symbol-bearing panels start unassigned. General Layout downloads preserve workspace structure and non-symbol settings while removing panel and Link Group focused symbols; Monitoring Sync intent remains enabled but imports paused without a portable Scanner Source. Existing saved workspaces and downloaded files are left untouched.

The 10-second chart renders missing weekday 04:00–20:00 ET buckets as client-only synthetic flat bars at the preceding real close, with empty volume. These marked display bars are not stored or included in engine-computed indicators. The local Volume Indicator reads the same display stream, so it omits synthetic bars while retaining real Volume-Only bars; generation pauses at the session close until another real bar arrives.

| Area | Guides |
| --- | --- |
| Workspace, settings, and panels | [Chrome](src/chrome/README.md), [Panels](src/chrome/panels/README.md) |
| Market data and rendering | [WebSocket lifecycle](src/wire/README.md), [renderers](src/render/README.md), [sound](src/sound/README.md) |
| Development and tests | [Development commands](../README.md#development), [browser tests](e2e/README.md), [test runner](test/README.md) |

`npm test` discovers every Vitest file outside `e2e` and requires exactly one
project per file. Unassigned tests join the `unit` project automatically; native
canvas tests retain separate processes. Run `npm run lint` and `npm run typecheck`
for static checks, and `npm run e2e` for browser tests.

Each chart shows timeframe buttons while all its choices fit. Resize the pane to
switch automatically to a dropdown showing the active timeframe. The dropdown
offers the same choices and takes priority over other chart tools in very
narrow panes. Widen the chart to restore the buttons and toolbar controls.

U.S. stock charts offer `1s` before `10s`. They show seconds and the current
price label. Earlier trades load in the background from the local tick
archive. While that happens, candles and Volume stay live. The other studies
appear after recovery settles. `Partial history` indicates uncertain coverage.
Switching a `1s` panel to a perpetual uses `10s` until you return to stocks or
choose another interval.

### Stock Simulator account

The Simulator settings show the saved and running fill model. Save and restart
to apply a change. Account shows **Day P&L**, **Unrealized**, and **Realized**.
Day P&L and Realized roll at the scheduled NYSE regular-session close, including
early closes. Unrealized uses actual entry cost. A P&L amount appears as `—`
when its close baseline is unavailable. Open Orders shows matching
details. Trade History requests selected periods and older pages on demand.
Simulator fill markers follow the active period when a reset arrives, including
in windows with charts only.
