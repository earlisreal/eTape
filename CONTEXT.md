# eTape Trading Workspace

eTape presents live US-market data and trading controls while preserving the trader's chosen chart context.

## Workspace Layout

**Panel Group**:
A container for one or more eTape panels. A one-panel group presents a full-width Panel Header; a multi-panel group presents Tabs above the active panel's Panel Header.
_Avoid_: Pane, window

**Panel Header**:
The eTape control surface for a panel, carrying its identity and panel-level controls. It is a drag handle when alone; when its Panel Group contains peers, it appears beneath the group's Tabs.
_Avoid_: In-body header, title bar

**Top Bar**:
The global eTape control surface above the workspace, carrying application-wide time, Link Group focus, and workspace commands.
_Avoid_: Top header, app header, panel header

**Session Transition Countdown**:
A Top Bar time display showing the remaining time until the next scheduled market-session phase.
_Avoid_: Next session countdown, market open timer

**Session Transition Announcement**:
A spoken notification emitted once per market-session phase transition across all eTape workspaces sharing a browser profile. A workspace opened after the transition does not replay it; if cross-workspace coordination is unavailable, each workspace may emit the notification.
_Avoid_: Market open reminder

**Tab**:
A selectable, draggable panel selector within a multi-panel Panel Group.
_Avoid_: Panel header

**Link Group**:
A colour-named shared focus channel through which panels follow the same symbol and execution venue across windows. It is independent of a Panel Group; a panel with no Link Group is pinned and has no execution venue.
_Avoid_: Panel group, tab group

**Execution Venue**:
A configured broker account and environment (paper or live) that receives an order. A Link Group remembers an Execution Venue for stocks and for each perpetual exchange. The Link Group's selected market determines which account applies, including when no symbol is focused. Orders belong to the venue chosen when they were submitted.
_Avoid_: Active venue, global broker

## Venue Eligibility

**Venue Instrument Eligibility**:
A selected Execution Venue's asset-level classification of a symbol as Tradable, Marginable, Shortable, or Fractionable. Specific orders also depend on session, account, and risk rules.
_Avoid_: Order readiness, trading permission, asset status

**Tradable**:
A Venue Instrument Eligibility state indicating that the selected Execution Venue generally supports orders in the symbol. It does not account for market sessions, trading locks, or risk gates.
_Avoid_: Tradeable, order-ready

**Marginable**:
A Venue Instrument Eligibility state indicating that the selected Execution Venue classifies the symbol as eligible to be bought on margin. It does not indicate account margin authorization or available buying power.
_Avoid_: Margin-enabled account, margin available

**Shortable**:
A Venue Instrument Eligibility state indicating that the selected Execution Venue classifies the symbol as eligible for short selling. It does not indicate current borrow availability, locate status, or authorization to submit a short order.
The Alpaca Top Bar combines this classification with Alpaca's borrow status. Green means easy to borrow. Amber means hard to borrow and a locate is required.
_Avoid_: Borrowable, easy to borrow, short-authorized

**Fractionable**:
A Venue Instrument Eligibility state indicating that the selected Execution Venue classifies the stock as eligible for fractional-share quantities. The order's side, type, and session determine how it can use that eligibility.
_Avoid_: Fractional trading permission

## Positions

**Open Position**:
A non-flat position in one symbol held at one Execution Venue.
_Avoid_: Holding, open trade

**Position Cycle**:
One uninterrupted period during which an Execution Venue holds a non-flat position in a symbol on the same side. Returning flat or reversing ends that cycle; a later position begins a new one.
_Avoid_: Order lifetime, trading session

**Average Entry Price**:
The quantity-weighted cost basis of an Open Position at its Execution Venue. It survives a partial exit and resets when the position reverses direction.
_Avoid_: Avg price, average fill price, market average

**Average-Entry Row**:
A real DOM Ladder price row whose price equals the valid Average Entry Price of the Open Position at the Ladder's Link Group Execution Venue. It is a display-only position cue, never a LULD Boundary Row.
_Avoid_: Cost-basis marker, entry line

**Day P&L**:
The account-wide close-to-close profit or loss for the current trading cycle. Alpaca reports it; eTape calculates it for Moomoo from account equity, the persisted prior-close baseline, and signed cash flows. Paper accounts are excluded from Max Day Loss.
_Avoid_: Gross P&L, realized P&L

**Realized P&L**:
The eTape-tracked profit or loss from completed local trade cycles, retained after a position returns flat and reset at the scheduled trading-day close. Trades made outside eTape are not included.
_Avoid_: Broker Day P&L

**Simulator Period**:
The lifetime of one funded stock Simulator account between initial funding
and a reset, or between two resets. The active period owns cash, positions
and since-reset P&L. Reset deletes the selected Simulator’s execution history
and starts a new funded period.

**Monitoring Workspace**:
eTape's reserved stock workspace for following Scanner rankings or the shared Watchlist with Chart Panels. It cannot be renamed or deleted, while its Panel Groups remain user-editable.
_Avoid_: Monitoring window, monitoring layout

**Scanner Sync**:
A persistent, toggleable mode in a stock workspace driven by one Scanner Source that maintains that window’s pinned Chart Panel symbols from ranked Scanner results. Its top set contains as many symbols as the workspace has pinned Chart Panels; a Chart Panel keeps its current symbol until it leaves that set. It remains enabled but pauses when no pinned Chart Panel exists; unmatched Chart Panels retain their current symbols when the Scanner Source returns too few rows.
The Scanner Source's last sort other than Trades/min determines that top set. Trades/min orders the displayed Scanner table.
_Avoid_: Auto load, scanner auto-refresh

**Unassigned Chart Panel**:
A pinned Chart Panel with no current symbol. In a Monitoring Workspace it displays “Waiting for Following” until the selected source supplies a symbol or the trader assigns one.
_Avoid_: Blank chart, default chart

**Layout-only Export**:
A portable Workspace Layout export that preserves panel arrangement, panel settings unrelated to symbol selection, Link Group membership, and Following's enabled intent. An imported enabled setting pauses until the trader selects Watchlist or a Scanner.
_Avoid_: Workspace backup, symbol-free preset

**Scanner Panel**:
A Workspace panel with its own scan criteria and resulting ranked rows. Its settings and results are independent of other Scanner Panels.
_Avoid_: Scanner engine, Scanner Source (unless selected to drive Scanner Sync)

**Scanner Board**:
The stocks admitted by one Scanner Panel during its trading cycle. Admitted stocks remain on that board until a manual refresh rebuilds it, the panel's criteria change or the cycle resets.
_Avoid_: Shared Scanner results, subscription pool

**Session Volume Ranking**:
A Scanner ranking ordered by the active session's reported share volume. Stocks can rank highly even with little or no price change.
_Avoid_: Daily volume ranking, most-active movers

**Scanner Source**:
The Scanner Panel selected to drive Scanner Sync for its own Workspace. Each stock workspace selects one source at a time. The original Monitoring workspace can keep a legacy Scanner Source from another workspace after its host window closes. Deleting a selected Scanner pauses Scanner Sync.
_Avoid_: Active scanner, selected scanner

**Watchlist Following**:
A stock workspace mode driven by the shared Watchlist's saved manual order. It divides the list into pages sized by the workspace's pinned Chart Panel count. Each workspace remembers its active page. It keeps symbols from that page in their current chart slots and clears surplus slots after membership arrives. The Watchlist and Scanner are alternate sources for the same charts.

**Scanner Sound**:
An audible cue emitted by an open workspace window when one of its unmuted Scanner Panels reports a new hit. Multiple eligible Scanner Panels in one window produce one cue; separate windows may each produce a cue. Silent intervals never replay.
_Avoid_: Global Scanner alert, Scanner Sync sound

**Scanner Panel Mute**:
A saved per-Scanner Panel preference that excludes that panel from making its workspace window eligible for Scanner Sound. It defaults to unmuted and remains subordinate to the global sound controls.
_Avoid_: Global Scanner mute, sound off

**Crypto List**:
A Workspace panel for finding USDT perpetual contracts on a selected exchange and comparing their available market data in a sortable table.
_Avoid_: Crypto Scanner

**Price Alert**:
A saved, symbol-specific at-or-above or at-or-below condition on the Last-Eligible Price, shared across Workspaces and restored after eTape restarts. It fires once and has no automatic daily expiry.
_Avoid_: Stop order, price alarm, chart drawing

**Monitoring Price Alert**:
An enabled Price Alert whose live market data is available for evaluation during its selected sessions. Saving an alert alone does not establish that it is Monitoring.
_Avoid_: Saved alert, enabled alert

**Waiting for Data**:
A saved, enabled Price Alert's state when live data is not ready or was interrupted. Monitoring resumes automatically on fresh eligible data; a quiet symbol alone does not establish an interruption.
_Avoid_: Paused by you, expired alert

**Waiting for Data Capacity**:
A saved, enabled Price Alert's state when subscription capacity is unavailable for its symbol. It begins monitoring automatically when capacity and fresh eligible data become available.
_Avoid_: Monitoring, rejected alert

**Paused Price Alert**:
A Price Alert whose monitoring the trader explicitly suspended. Automatic data recovery does not resume it.
_Avoid_: Waiting for Data, Waiting for Data Capacity

**Triggered Price Alert**:
A saved Price Alert whose condition has fired and whose monitoring has stopped. It requires Rearm before another trigger; its past Price Alert Triggers are independent of that state.
_Avoid_: Active alert, canceled alert

**Price Alert Trigger**:
A retained record of one occurrence when a Price Alert met its condition. It survives Rearm or deletion of the saved alert and remains until its own history entry is deleted.
_Avoid_: Price Alert, current alert state

**Alerts Panel**:
A dockable Workspace panel for managing saved Price Alerts and reviewing Price Alert Triggers across all Workspaces.
_Avoid_: Alerts drawer, chart-local alerts list

**Price Alert Line**:
A dashed chart-level mark representing a saved Price Alert's absolute dollar target. The target remains unchanged by stock splits until the trader edits it.
_Avoid_: Order line, chart drawing

**Alert Price Tag**:
A bell-marked chart price-axis control for reviewing or editing a Price Alert's target. A drag previews a proposed price that requires Save before it replaces the target.
_Avoid_: Order Price Pill, Preview Price Label

**Price Alert Sound**:
The Beacon cue for a new Price Alert Trigger or burst of triggers, emitted once across open Workspaces and subject to the global sound enable and volume settings. Silently recorded triggers remain available for review without replayed sounds after a Workspace opens or sound is unmuted.
_Avoid_: Scanner Sound, order fill sound

**Target Met on Resume**:
A trigger reason indicating that the first fresh Last-Eligible Price after monitoring resumes satisfies a Price Alert. It does not identify when the condition first became true while monitoring was unavailable.
_Avoid_: Missed historical trigger, replayed alert

**Rearm**:
The trader's explicit return of a Triggered Price Alert to monitoring for another notification.
_Avoid_: Repeat, acknowledge

**Stock Info Panel**:
A symbol-bearing panel that displays fundamentals and news for the focused symbol of its selected Link Group. It is not a Scanner Sync target.
_Avoid_: News panel

**News Article**:
A source story displayed by a Stock Info Panel. Equivalent wire stories from mirror URLs are shown once.
_Avoid_: News row, duplicate news

**News Reader**:
A reusable, resizable browser popup for viewing a News Article. A newly created News Reader opens below full-screen size; while it remains open, subsequent News Articles preserve its user-selected size and window state.
_Avoid_: News window, article window

**Operating Country**:
The company profile country associated with the issuer's primary operating or headquarters location; it is not the listing market or legal incorporation jurisdiction.
_Avoid_: Incorporation country, listing country

**Sector**:
A broad provider classification of a company's business; it is distinct from a narrower Industry classification and is not assumed to be GICS unless the source says so.
_Avoid_: Industry, sub-sector

**Industry**:
A provider-specific business classification for a company; it is narrower than Sector and is not interchangeable with it.
_Avoid_: Sector

**Free Float**:
Shares available for public trading rather than held by restricted or controlling owners.
_Avoid_: Free-float market cap

**Free-Float Market Cap**:
The market value calculated from the share price multiplied by Free Float shares.
_Avoid_: Free Float

**Reported Short Interest**:
The aggregate shares held short for a security at a provider's reporting settlement date. eTape preserves the provider-reported share count and its as-of date; it does not adjust it for subsequent stock splits. It is a periodically reported position, not daily short-sale volume, borrow availability, or a short-sell restriction.
_Avoid_: Short volume, shortable shares, borrow availability

**Reported Short Interest As-of Date**:
The provider's reporting settlement date associated with a Reported Short Interest value. It describes the delayed position report, not a live quote time or Scanner refresh time.
_Avoid_: Quote timestamp, live timestamp

**Scanner Metric Day**:
The trading date represented by the latest reported daily volume and Dollar Turnover used by Scanner. It can be the previous trading date during premarket and is independent of the Scanner board's trading cycle.
_Avoid_: Current session, Scanner board cycle

**Session Volume**:
The provider-reported share volume for the active Scanner session: pre-market, RTH, after-hours, or overnight. It is kept separate from the latest daily `Vol`, is nullable when the matching session field is unavailable, and is filtered as a raw-share minimum; session fields are never added together.
_Avoid_: Daily volume, pre-market volume (when referring to the active session generally)

**Relative Volume (Daily Rate)**:
A Scanner multiplier of the latest reported daily volume divided by the arithmetic mean raw daily volume of up to 50 completed trading days preceding the Scanner Metric Day, using shorter history when fewer days genuinely exist. It has no time-of-day adjustment or separately added overnight volume; the Scanner column is labelled `REL VOL` and is not a percentage.
_Avoid_: Volume Ratio

**Relative Volume (Daily Rate) Filter**:
A Scanner minimum Relative Volume (Daily Rate) multiplier. It is off at zero; when active, a row with an unavailable value does not match.
_Avoid_: Percentage filter, volume filter

**Dollar Turnover**:
The total US-dollar value of shares traded over a specified period; the Scanner uses the Scanner Metric Day. It measures traded value, rather than shares traded or the fraction of Free Float traded.
_Avoid_: Turnover rate, float rotation

**Rolling Change**:
The percentage price change from a selected duration ago to now, with the comparison window advancing over time. It is distinct from the change within the last completed candle.
_Avoid_: Previous-candle change

**Scanner Previous Close**:
The regular-session closing price preceding the Scanner's trading cycle. After-hours belongs to the next trading day's cycle, so Monday after-hours and Tuesday premarket both use Monday's regular-session close.
_Avoid_: Previous extended-session close

## Order Entry

**Chart Risk Entry**:
An entry sized to a loss budget using an entry trigger and a linked protective stop. Stocks support long entries with the selected Protection Mode. Simulator and Alpaca Paper and Live also support short entries. Alpaca short entries require easy-to-borrow stocks. MEXC and BingX perpetuals support long and short entries with a fixed mark-price stop. On BingX Virtual and Live, eTape holds one shared stop for the entire position identified by BingX. Same-side entries and partial exits change the size covered by that stop. An Auto preset takes the instrument from the chart and resolves the direction from the entry and stop prices within those supported sides.
_Avoid_: Risk confirmation, bracket (when referring to this entry tool)

**Reference Candle**:
The chart candle whose high and low supply the price references for a bar-based Chart Risk Entry. It can be completed or still forming.

**Auto Leverage**:
The perpetual Chart Risk Entry preset option that sizes within a leverage ceiling and a required clearance between the stop and estimated liquidation. The MEXC simulator selects the leverage. MEXC Live and BingX use the contract's configured isolated leverage.
_Avoid_: Auto direction

**Protection Mode**:
A Chart Risk Entry preset's choice of fixed-stop, dollar-distance, percentage-distance or Candle Trail protection for its linked SELL or COVER exit.
_Avoid_: Order type, sizing mode

**Immediate Chart Risk Entry**:
A U.S. stock Chart Risk Entry that submits the reviewed marketable limit as
soon as the trader selects the Initial Stop Price. The gap from the
Last-Eligible Price to the Initial Stop Price sizes the shares. The entry
Limit Cushion uses Ask for BUY or Bid for SHORT. Confirmed fills receive
linked protection.

**Initial Stop Price**:
The chart-selected protective trigger used to size Chart Risk Entry. For a preset that begins with trailing Protection Mode, it bounds the protective trigger from below for a long and from above for a short.
_Avoid_: Execution limit, Trail Distance

**Limit-if-Touched (LIT)**:
A conditional order that activates a Limit Order when the trigger price is reached or passed: at or below for BUY/COVER, at or above for SELL/SHORT. Its trigger price and execution limit are distinct; activation does not guarantee a fill.
_Avoid_: Limit if touch, stop-limit, market-if-touched

**Engine-Held Stop-Limit**:
A conditional order retained by eTape until a Last-Eligible Price reaches its stop price, when it creates a linked Limit Order at its Execution Venue. Before triggering, no broker order exists and no broker protection applies.
_Avoid_: Synthetic stop-limit, broker stop-limit, local stop order

**Engine-Held Limit-if-Touched**:
A Limit-if-Touched instruction retained by eTape until a Last-Eligible Price satisfies its trigger, when it creates a linked Limit Order at its Execution Venue. Before activation, no broker order exists.
_Avoid_: Native LIT, broker-held LIT

**Engine-Held Trailing Stop**:
A position-reducing conditional exit retained by eTape whose stop price follows favorable market movement or a Candle Trail. Its trigger creates a linked Limit Order at its original Execution Venue.
_Avoid_: Broker trailing stop, trailing entry order

**High-Water Mark (HWM)**:
The highest Last-Eligible Price observed since a long-position Engine-Held Trailing Stop began trailing. It is independent of the position's entry price and the trading day's earlier high.
_Avoid_: Day high, entry price

**Low-Water Mark (LWM)**:
The lowest Last-Eligible Price observed since a short-position Engine-Held Trailing Stop began trailing. It is independent of the position's entry price and the trading day's earlier low.
_Avoid_: Day low, entry price

**Trail Distance**:
The dollar or percentage distance between a trailing stop's favorable price watermark and its stop price.
_Avoid_: Limit Cushion, Quote Offset

**Candle Trail**:
An Engine-Held Trailing Stop whose stop price follows the protective boundary of completed real candles on its selected timeframe, moving only in the direction that tightens protection.
_Avoid_: Current-candle trail, indicator stop

**Live Held LIT Acknowledgement**:
A trader's explicit acceptance that an Engine-Held Limit-if-Touched has no broker order or protection before activation, scoped to one live Execution Venue account identity. It is separate from Stop-Limit acknowledgement.
_Avoid_: Stop-Limit acknowledgement, global LIT enablement

**Live Held Stop-Limit Acknowledgement**:
A trader's explicit acceptance that Engine-Held Stop-Limits provide no broker protection before triggering, scoped to one Execution Venue's live account identity. It enables that custody across all order-entry methods without placing an order.
_Avoid_: Gesture acknowledgement, global stop-limit enablement

**Effective Order Session**:
The order session used to determine custody and venue behavior after resolving an AUTO request against the authoritative market-session clock. An explicitly selected session is already effective.
_Avoid_: Requested session, displayed session

**Held Phase**:
The current pre-terminal stage of an Engine-Held Stop-Limit, LIT or Trailing Stop, such as Waiting, Armed, Paused, Activating or Working. It is distinct from the Order's accepted, filled, canceled, expired or rejected status.
_Avoid_: Order status, broker status

**Deferred Position Sizing**:
A stop-sell size expressed as a percentage of the latest broker-confirmed long position at its Execution Venue when its stop triggers. It is independent of any particular entry order.
_Avoid_: Planned buy quantity, linked entry sizing

**Limit Cushion**:
The non-negative distance applied to set an execution limit, added for BUY/COVER and subtracted for SELL/SHORT. A perpetual Chart Risk Entry applies it to the ask for a buy or the bid for a short when the entry triggers. Stock Chart Risk Entry applies it to the corresponding trigger price.
_Avoid_: Price offset, slippage

A stock Chart Risk Entry can set the Limit Cushion as a percentage of the
distance between the entry and protective triggers. After entry dispatch,
protection uses the resolved dollar cushion.

**Quote Offset**:
A signed dollar or percentage adjustment to a selected market-price reference, such as Bid or Ask, used to calculate an execution limit.
_Avoid_: Trail Distance, Limit Cushion

A **Book level** selects a price from an ordered bid or ask side, beginning
with the best price at Level 1. Quote Offset can adjust the selected price.
On an eTape-held conditional order using Book level in the Limit Cushion
selector, the qualifying trigger determines when eTape reads that price.

**Chart Order Gesture**:
An exact keyboard-modifier and primary-click binding that invokes one Stop-Limit or Limit-if-Touched Action Template, using the clicked chart price as its trigger. One modifier press can create at most one order.
_Avoid_: Click trading, modifier click

**Native Crosshair Price Label**:
The chart's price-axis label for its horizontal crosshair position, independent of order selection.
_Avoid_: Preview price label, order price pill

**Order Preview Line**:
A temporary buy- or sell-colored horizontal guide at the prospective trigger price during Chart Order Gesture or Chart Risk Entry price selection or adjustment.
_Avoid_: Horizontal crosshair, placed order line

**Preview Price Label**:
A read-only price-axis label for the prospective Chart Order Gesture or Chart Risk Entry trigger price, colored to match its Order Preview Line and without a × action.
_Avoid_: Native crosshair price label, price pill

**Order Price Pill**:
The price control on the chart's price axis for a selected Chart Risk Entry draft endpoint or an existing order, with side indicated by color and described in hover details. Single pills include a scoped × action; grouped orders show a count and an individual-order chooser.
_Avoid_: Preview price label, chip

**Action Template**:
A trader-authored saved recipe for placing or managing an order, available through a hotkey, Deck Button, and/or Chart Order Gesture.
_Avoid_: Macro, preset action

**Hotkey Deck**:
A configurable button surface embedded in an Order Ticket that exposes Action Templates without creating another execution mode.
_Avoid_: Toolbar, dockable panel

**Deck Button**:
A clickable reference to one Action Template in a Hotkey Deck; it is not an independently defined action.
_Avoid_: Deck action, macro button

**Deck Row**:
An ordered, user-managed horizontal collection of Deck Buttons in a Hotkey Deck.
_Avoid_: Strip, toolbar row

**Deck Placement**:
The sole position of an Action Template in a Deck Row; an Action Template may have zero or one Deck Placement.
_Avoid_: Copy, duplicate

**Deck Layout**:
The ordered, non-empty set of Deck Rows in an OrderConfig that determines the Hotkey Deck's button arrangement.
_Avoid_: Template order, workspace layout

**Hotkey Label Visibility**:
A Hotkey Deck-wide preference that determines whether bound hotkey combinations appear on every Deck Button; it defaults off.
_Avoid_: Per-button shortcut display, keycap setting

## Chart Viewport

**Bar Close Timer**:
The intraday chart's read-only price-axis badge combining the latest eligible chart price with the time remaining until the current bar closes.
_Avoid_: Bar timer, session countdown

**Crosshair Sync**:
A saved, opt-in Chart Panel preference for sharing crosshair time and stock-price positions across open workspaces with other enabled Chart Panels in the same Link Group displaying the same symbol.
_Avoid_: Scanner Sync, symbol sync

**Live View**:
The chart state in which incoming bars keep the newest displayed bar visible while preserving the trader's chosen zoom. Its default position has four empty bar-widths of right padding.
_Avoid_: Live edge, auto-scroll mode

**Future Buffer**:
Extra empty space deliberately created by panning toward future time. Incoming displayed bars consume this space without moving the viewport until only the standard four-bar right padding remains.
_Avoid_: Future-detached mode, blank bars

**Historical View**:
The chart state while the newest displayed bar is outside the viewport. Its position and zoom remain fixed as data changes; automatic movement resumes when the newest bar becomes visible again or Reset Chart View is invoked.
_Avoid_: Scrolled-back mode, detached mode

**Reset Chart View**:
The explicit action that restores the default time scale, re-enables price autoscaling, and returns the newest displayed bar to view.
_Avoid_: Jump to live, reset zoom

**Volume Indicator**:
The single, default Chart Indicator that displays each bar's traded share volume. Its compact Chart Panel legend label is `Vol`; other surfaces use `Volume`.
_Avoid_: Built-in Vol, Volume overlay

**Volume Overlap**:
A Chart Panel display mode in which the Volume Indicator shares the lower price-plot area with price rather than reserving that area for volume alone.
_Avoid_: Volume overlay indicator, Volume Profile

**Volume Profile**:
A distribution of traded share volume across price rows over a defined time range, distinct from the Volume Indicator's volume per time bar.
_Avoid_: Volume Indicator, order book, liquidity profile

**Visible Range Volume Profile**:
A Volume Profile whose time range follows the bars intersecting a Chart Panel's current viewport.
_Avoid_: Session profile, fixed-range profile

**Partial Volume Profile**:
A Volume Profile for a range whose capture coverage is missing or uncertain. Its total volume, POC and Value Area describe the available captured prints.
_Avoid_: Complete session volume, zero-volume gap

**Captured Volume**:
The total shares included in a Volume Profile after report selection and deduplication. It describes available captured prints within the selected range rather than provider-reported full-session volume.
_Avoid_: Session Volume, total market volume

**Volume Profile Row**:
A price interval that groups the Captured Volume of included prints in a Volume Profile.
_Avoid_: DOM Ladder row, single trade price

**Point of Control (POC)**:
The price row with the greatest total share volume in a Volume Profile.
_Avoid_: Highest price, average price

**Value Area**:
A contiguous set of Volume Profile price rows around its POC selected to represent a chosen percentage of the profile's total share volume.
_Avoid_: Price range, buy/sell imbalance

**Value Area High (VAH)**:
The upper price boundary of a Volume Profile's Value Area.
_Avoid_: Profile high, session high

**Value Area Low (VAL)**:
The lower price boundary of a Volume Profile's Value Area.
_Avoid_: Profile low, session low

**Tick-Derived Bar**:
A candle formed from Reported Prints within a fixed interval of exchange time. Each print can contribute independently to the high and low, the open and close, and the traded volume.
_Avoid_: Tick-count bar

**No-Trade Bar**:
A completed one-second or ten-second interval with trustworthy coverage and no eligible price or volume activity, displayed as a flat candle at the preceding close in the same session with zero volume. A delayed eligible bar replaces it in place.
_Avoid_: Blank bar, empty placeholder, synthetic candle

**Volume-Only Bar**:
A completed one-second or ten-second interval containing Volume-Eligible Prints but no Price-Forming Print. Its candle is flat at the previous last-eligible close and retains its volume, delta, and tick count.
_Avoid_: No-trade bar, odd-lot candle

**Data Gap**:
An interval known to lack trustworthy market data, including a confirmed feed interruption. It remains visually empty and is never represented by No-Trade Bars.
_Avoid_: Halt, no-trade interval

**Partial History**:
A chart history whose available candles cover only part of the requested trading period or whose trade coverage is uncertain. An interval with trustworthy coverage and no eligible activity is still covered.
_Avoid_: Partial Volume Profile, forming candle

## Chart Drawings

**Chart Drawing**:
A trader-authored annotation for one symbol, defined by one or more Drawing Anchors and retained across sessions.
_Avoid_: Indicator, overlay

**Drawing Anchor**:
A time-and-price point that defines a Chart Drawing. In the Future Buffer, it refers to a future chart position that becomes a real bar as data arrives.
_Avoid_: Screen point, marker

**Measure**:
A temporary comparison between two Drawing Anchors that displays price, percentage, and bar distance. It is not retained as a Chart Drawing.
_Avoid_: Measurement drawing, ruler

**Drawing Tool Style**:
A reusable visual default for one type of Chart Drawing—color, width, and line style—retained across symbols, panels, and sessions.
_Avoid_: Palette, per-symbol style

## Market Tape

**Reported Print**:
A transaction report received from the market-data feed, whether or not its trade-report condition makes it eligible to form consolidated price statistics.
_Avoid_: Order, raw trade

**Trade-Report Condition**:
The market-data classification attached to a Reported Print that determines how it contributes to price and volume statistics.
_Avoid_: Order type, trade type

**Price-Forming Print**:
A Reported Print whose Trade-Report Condition makes it eligible to update at least one consolidated price statistic. Price eligibility is independent of volume eligibility.
_Avoid_: Valid trade, normal trade

**Range-Eligible Print**:
A Price-Forming Print eligible to update consolidated high and low statistics.
_Avoid_: Wick trade, outlier trade

**Last-Eligible Print**:
A Price-Forming Print eligible to update consolidated open, close, and last-price state, including the execution mark.
_Avoid_: Latest print, mark trade

**Last-Eligible Price**:
The current trusted market price established by the most recent Last-Eligible Print. It can differ from the newest reported transaction when that report is not eligible to update last-price state.
_Avoid_: Last price, latest price

**Last Reported Price**:
The price of the newest Reported Print accepted into Time & Sales order, regardless of its statistical eligibility. It is informational and can differ from the Last-Eligible Price.
_Avoid_: Last-eligible price, candle close

**Estimated LULD Band**:
A display-only, locally calculated approximation of a U.S. Limit Up-Limit Down price band derived from non-SIP market data. It can be unavailable or frozen; it is never an official LULD band, Limit State, Straddle State, Trading Pause, or order-entry control.
_Avoid_: Official LULD, halt signal

**LULD Boundary Row**:
A display-only DOM Ladder row that identifies the lower or upper price of an Estimated LULD Band. It is not market liquidity or an order-entry control.
_Avoid_: Depth level, book quote, LULD event

**Configured Depth**:
The number of real bid or ask price levels a DOM Ladder makes available for scrolling. A LULD Boundary Row is additional to Configured Depth.
_Avoid_: Total ladder rows, LULD-inclusive depth

**Volume-Eligible Print**:
A Reported Print whose Trade-Report Condition makes its shares eligible for consolidated volume and tick-derived volume statistics, independently of its price eligibility.
_Avoid_: Price-forming print, valid volume

**Aggressor Direction**:
The side inferred to have crossed the spread for a trade: buy, sell, or neutral when neither side can be assigned. It does not identify the market participant.
_Avoid_: Buyer, seller, trade side

**Significant Print**:
A trade whose size is unusually large relative to recent comparable trades for the same symbol and trading session. Its direction describes the aggressor side, not the identity or intent of a market participant.
_Avoid_: Big buyer, big seller, whale trade
