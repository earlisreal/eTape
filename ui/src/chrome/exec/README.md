# Execution UI

In **Settings → Orders & hotkeys**, a stock Chart Risk Entry preset can enable
**Stock triggers send market orders in regular hours**. The setting applies to
entry and protection, and defaults to off. The cushion still factors into
position sizing and supplies the limit price for extended-hours triggers.
Market fill prices can exceed the estimated risk through slippage.

When a stock stop triggers, its chart line turns yellow. A working limit appears
at the limit price. An active market order shows **MKT** at the trigger price
until the order completes.

Trailing Stop in the ticket and saved order templates shares Price, Percent or
Candle settings, position-percentage sizing, PRE/RTH/POST windows and quote or
cushion execution. No positive distance is invented. Chart Risk Entry presets
default to Fixed and can choose trailing protection while retaining both chart
prices and the initial stop floor. Replacing fixed protection is manual: cancel
it, confirm cancellation, then submit a separate standalone trail. Retired
conversion templates and their Deck cells are removed on settings load/import.

Grouped charts draw the engine's derived stop with mode/state, hover details,
Edit/Resume/Cancel controls.
Derived prices cannot be dragged or arrow-moved. A missing initial reference
creates no fabricated line; Open Orders retains waiting reasons and Resume.
Progress uses an imperative ExecStore lane and frame-coalesced chart/ladder
painting; chrome snapshots coalesce to 250 ms while lifecycle changes publish
immediately. Live trails reuse the existing account-held-stop acknowledgement.

Order ticket, hotkeys, sizing, venue selection, and arm/disarm presentation.
Inputs: user intent plus account/position stores; outputs: typed wire commands.
Grouped panels use the account saved for the Link Group's selected market.
Select Stocks or Crypto in the Account header. Its Execution Venue dropdown
lists configured accounts for that mode. Selecting a crypto account also
selects its exchange for the Link Group. The Order Ticket lists accounts
compatible with the group's current market. An explicit symbol selection also
changes the group's market as needed.
Symbol-specific entry requires a focused symbol. Pinned panels need a Link
Group before they can submit. Returning to stocks restores the saved stock
symbol and account. Selecting a live account from paper
or returning from paper to a saved live perpetual account requires confirmation.
Existing orders stay with their original venue and are called out until they
finish. Account panels publish panel-scoped demand so the engine polls only displayed
paper accounts in addition to its live risk venues. The Account strip exposes
the single broker/calculated Day P&L, eTape cycle Realized P&L, source label,
and stale timestamp. Test: `npm test -- exec`.

Account and Order Ticket Panel Headers show the selected venue's static LIVE,
PAPER, or SIM badge beside its selector, using the same display classification
as the Top Bar hotkey target. LIVE uses the existing red chip; PAPER/SIM are
neutral. Classification comes from the exact venue's `exec.status` environment
and simulator broker identity, never its ID. Unknown metadata and pinned panels
show no badge. Trading locks and connection state do not change an available
environment badge; it describes the account rather than submission readiness.

Risk Action Templates save dollar risk, Risk Cash %, or Risk BP %, separate buy
and sell Limit Cushions, and a hotkey. The hotkey starts only the active grouped
Chart Panel in the foreground window. The chart publishes account demand for
paper sizing without an Account panel. Settings saves the default-off initial
auto-send toggle together with presets; normal chart marker amendments always
send on release. Right-click the chart while drawing or reviewing the preview
to discard the draft. The following right-click opens the chart menu.

Protected long positions can accept one pending Chart Risk Entry add, with a
separate budget and the existing stop's mode/cushion. The two-point SELL keeps
or raises the shared stop on first fill; preview shows combined shares.
Both custody triggers are linked to the strategy's confirmed entry/add fills, and
before/after estimated-risk previews do not guarantee execution or a loss cap.

Dollar, Cash %, Buying Power %, Shares, and Position sizing use the selected
venue's live account and position data; Cash % uses the same available cash
shown by the Account panel.

Alpaca Paper and Live use fractional sizing on eligible long orders, including
existing dollar and risk templates. The Top Bar `F` follows the
engine's market session for the selected venue and symbol. Hover shows both
Alpaca asset flags. A 50% sale of 0.75 shares sizes to 0.375 shares on an eligible
route. A 100% close uses the confirmed balance. The linked Chart Risk Entry
stop follows fills, and a regular-hours-only fractional pair expires at the
scheduled regular close.

Position-% SELL STOP_LIMIT templates defer share sizing through Chart Order
Gestures, hotkeys and Deck Buttons. Their DAY held parent shows percentage
intent before trigger and the resolved shares after activation; a ready flat
cache rejects on trigger with a symbol/venue/reason toast. An unready cache is
shown as unavailable and prevents admission or Resume. The manual Order Ticket
keeps its existing immediate sizing behavior.

The order ticket is optional for hotkey execution. A revisioned, in-memory
`BroadcastChannel` target follows the most recently user-activated Dockview panel
across open windows and carries its owner window, panel id, link group, linked symbol,
and resolved venue. A focused window may seed its restored active panel at startup;
programmatic restores, window focus, top-bar clicks, and modals do not retarget it.
Group, symbol, venue, panel removal, and normal window close updates are coordinated,
but the target is never persisted across a full restart. The top-bar cue is read-only;
it is blocked for no target, an ungrouped panel, a missing symbol, or a missing venue.

Place, Cancel Last, and Cancel All Focused require a grouped target; focused cancels
also require its symbol. Scoped bindings pause silently in modals and editable fields,
and OS key-repeat is consumed for active shortcuts. Editable fields accept ordinary
typing, including Space when it is bound to a shortcut. Kill Switch and Cancel All
Everything remain available without a target and while disarmed. Combinations such as
Ctrl+Shift+K also work while a modal or editable field has focus. Arming, quote/pre-check
validation, venue fallback, engine risk gates, and sounds are unchanged. Action-template
Cancel Last and Cancel All show immediate request feedback and aggregate blocked or
ambiguous outcomes; ordinary Account-panel cancellation remains unchanged.

Action Templates own the saved order recipe, hotkey, and optional Deck Button
color. `OrderConfig.hotkeyDeck` owns the normalized, non-empty ordered Deck
Rows and the global Hotkey Label Visibility preference; Settings stages both
alongside template edits and persists them together. Legacy `deck` flags
migrate into one row, then remain only as a compatibility membership
projection. Hotkeys exports carry the Deck Layout but never `activeVenue`, and
imports regenerate template ids before remapping row references. Deck Button
clicks still use the shared `fireTemplate` path with `gateArm: false`; engine
arm and risk gates remain authoritative. Order configuration changes are
rebroadcast by key so open workspace windows reload templates, hotkeys, venue,
and safety preferences together.

Action Templates may carry a dollar or percent Limit Cushion for STOP_LIMIT or
LIT; the final limit is directionally rounded to the venue tick and revalidated
by Core. For LIT, the source price is the trigger and sizing uses the resulting
limit. An exact one- or two-modifier Chart Order Gesture can bind to one
STOP_LIMIT or LIT template, with bindings shared between the two types.
Hotkeys, Deck, ticket, and chart entry use the same route preview and submit
path. Engine-held orders are shown as having no broker order before activation;
only a fresh Last-Eligible print submits the linked venue LIMIT child. UI
preview is not execution authority and cannot silently change the resolved
Link Group venue.

Adding or changing a Chart Order Gesture opens a Settings disclosure; continuing
stages the binding until Save. Bound templates expose **Review / enable live
accounts** so each live account can be acknowledged separately. STOP_LIMIT and
LIT acknowledgements are independent; account enablement applies across all
order-entry methods and appears enabled only after ExecStore receives
authoritative venue status. Paper/sim routes do not require acknowledgement.

## Full position exits

A manual SELL or COVER, a 100% position hotkey or Deck Button, and the Account
row's **Flatten** all use the same protection cleanup. Partial fills keep
protection for the remaining owned exposure. Confirmed flatness or reversal
retires the old Position Cycle's protection and linked opening remainders
at that symbol's Execution Venue. The chart and Working Orders follow each
order's terminal update. Pending cancellations remain visible in Account.
