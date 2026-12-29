# Chrome

Settings uses the shared dialog surface with a pinned header, section navigation,
and footer. Content scrolls independently; narrow windows move navigation into
a horizontal row. Orders & hotkeys, Venues & creds, and Data & storage keep
their Save button in the same fixed footer, beside Done. General changes save
immediately. Broker cards test connections; Save persists venue and limit edits.
The **Show Lock Trading button** preference applies to every Top Bar. The
unchecked setting hides **Lock Trading** while unlocked. **Unlock Trading**
appears whenever the engine reports that trading is locked.
Closing or leaving Orders & hotkeys discards unsaved template edits. Adding a
template creates an independent card. Saved templates that share an ID become
independently editable on load, and existing Deck buttons keep their targets.
Imports ask for confirmation in a nested dialog; dismissing it leaves Settings
open. New Window renames workspaces inline and uses the shared two-click delete
confirmation.

Data & storage edits bootstrap settings with an explicit Save and restart.
Reset to defaults uses the engine's built-in defaults, requires confirmation,
and updates only this section's draft until Save. Stale file snapshots are
rejected and can be reloaded. Demo saves the live
config but continues using demo defaults. The live moomoo card never claims a
paper venue, which remains in Other venues with its existing gate state.

App dialogs and chart settings share the workspace light/dark palette, typography,
buttons, focus rings, and backdrop. Outside clicks and Escape dismiss the current
surface; modal focus returns to its opener. Pending alert/trail saves and demo
startup block dismissal until their outcome arrives. Add Panel, Link Group,
Scanner filters/columns, indicators, exports, context menus, and drawing-clear
confirmation use the same outside-input and Escape handling. See
[shared controls](controls/README.md). Browser coverage:
[`ui-consistency.spec.ts`](../../e2e/ui-consistency.spec.ts).

Alert popup routing reads live per-window panel snapshots in browser storage.
Each AppShell holds an `etape.alert-panels.<instance>` Web Lock; only snapshots
with live owners are eligible. User interaction and color changes update a
shared logical clock, so the most recently used grouped Alerts Panel wins;
restored ties use stable workspace/panel/owner ordering. Closed saved layouts
and crashed owners are excluded, while inactive tabs and background windows
remain eligible. Missing or unreadable live-owner state disables navigation
temporarily instead of guessing a fallback. Presence is separate from hotkey
targeting, sound claims, and persisted workspace layouts. LinkGroups continues
to broadcast the chosen symbol. Test: `chrome/alerts/navigation.test.ts` and
`e2e/alert-navigation.spec.ts`.

Workspace shell, dock layout, settings, controls, and execution surfaces. Inputs: imperative stores plus user actions; outputs: wire commands and panel/controller lifecycle. Children: [execution UI](exec/README.md), [panels](panels/README.md), `controls`. React state stays low-frequency. Test: `npm test`.

The OpenD feed banner follows `feed-up` and `feed-down` events. A non-empty
live `md.tape` delta also confirms recovery. Periodic `sys.health` RTT checks
feed the latency display.

Dockview's component map changes only when panel identities change. Scanner
refreshes, Scanner Sync symbol assignments, and panel settings edits preserve an
active divider drag. Completed layout changes update the workspace snapshot so
later saves retain the chosen panel sizes. Browser regression:
[`scanner-resize.spec.ts`](../../e2e/scanner-resize.spec.ts).

The global Top Bar places the browser-derived ET clock and weekday session-transition countdown immediately after connection latency, centers the active hotkey target (Link Group dot, symbol, venue, environment badge, and the non-interactive T-M-S-F Venue Instrument Eligibility group), and keeps shell actions on the right in every workspace window. The exact target venue's status supplies a static red LIVE badge or neutral PAPER/SIM badge, including while trading is locked or the venue is disconnected. Missing or unknown environment metadata hides the badge; venue IDs never determine its classification. Environment-only status changes refresh the cue without shell renders for account/P&L updates. Alpaca eligibility is checked for the exact ready target when the symbol or venue changes, on reconnect and after a relevant rejection. The S tile distinguishes easy-to-borrow from hard-to-borrow. The tiles show the last check time and turn gray while information is unavailable. A broker rejection warning survives any conflicting asset response until a fresh successful check after returning to the target. Other brokers retain their existing eligibility display. Workspace launches request Chromium popup windows sized to the current monitor's available bounds so additional workspaces open app-like and maximized instead of as tabs.

The main workspace registers the stable browsing-context name `etape-workspace-main` and publishes a short-lived same-origin presence heartbeat. A Scanner double-click in any secondary workspace updates its Link Group, then requests the empty-argument `FocusMainWorkspace` command. Engine-owned Windows Chrome retains and validates main's native HWND, restores minimized state without changing geometry, requests foreground activation, flashes the taskbar when Windows declines it, and opens exactly one replacement when main was closed. When the engine does not own the browser, a blocked command selects the existing heartbeat/`BroadcastChannel`/named-window fallback; focus remains best effort on those browsers and on non-Windows platforms. A Scanner hosted in main performs no activation request.

Every workspace reloads in place after an engine self-restart, so all windows rebuild from persisted state together. Each workspace reports changed-only screen bounds outside React state; on first registration, a restored secondary applies the engine's saved bounds before reporting its actual geometry. The owned Windows Chrome launch restores valid secondary workspaces on the next cold start and leaves main focused last. Manual secondary closes remove that workspace from the saved open set, while self-restarts keep existing windows in place. A clean engine stop closes each eTape window and any News Reader popup owned by that window; browsers may refuse to close a manually opened fallback window.

At PRE and RTH transitions, SessionClock asks the shared sound engine to play the
selected bundled female-voice recording. These Session Transition Announcements respect
the Session voice toggle, Enable sounds, and volume. Web Locks and a stored ET-date/session token allow
only one audible workspace to announce; without coordination, playback is best
effort per workspace. Opening a workspace mid-session never replays the clip.
The existing weekday-only clock schedule remains the source of these cues.

Dockview owns tabs, activation, native drag-and-drop, merge/split, floating/popout, overflow, and close behavior. A multi-panel group uses Dockview's default tabs above the active Panel Header; a singleton group uses `PanelHeaderTab` as a full-width host for the live `.ledger-header`. `PanelFrame` remains the sole header owner. The host registry is scoped to each Dockview instance, and the inline header fallback exists for standalone panel tests.

Panel header tickers and their type-to-load drafts use the bundled IBM Plex Mono Bold face at weight 700. Displayed tickers use the theme text color regardless of panel focus. The Latin-1 WOFF2 comes from [IBM Plex Mono 2.5.0](https://www.npmjs.com/package/@ibm/plex-mono/v/2.5.0) and ships with its [Open Font License](../../public/licenses/ibm-plex-mono-OFL.txt).

Persisted workspaces require `layoutVersion: 8`. `WorkspaceStore` replaces an unmarked or older saved workspace with a blank version-8 workspace and writes that reset immediately. Built-in presets are trusted version-8 layouts. Imported layout payloads must declare version 8 after envelope and shape checks; older or missing versions are rejected as `Invalid layout` and never applied. Hotkey-only imports remain independent. Saved and imported charts drop retired Volume Profile entries and retain other indicator settings.

`monitoring` is a reserved workspace identity, not a replaceable preset. The catalog and New Window modal open it through the named popup target `etape-workspace-monitoring`; rename/delete controls are omitted. A missing Monitoring document is seeded once with four pinned, unassigned charts, a Scanner, and unassigned Stock Info. Existing Monitoring data is kept, and unassigned Monitoring charts show `Waiting for Following` without creating a chart or symbol demand until a symbol is typed or linked.

General Layout downloads are structural: they keep panel arrangement, Link Group membership, focused venues, and non-symbol settings, but omit panel symbols, Link Group focused symbols, and cross-window Scanner Source identities. An enabled Monitoring Sync therefore imports paused until a source is selected. Existing saved workspaces and previously downloaded files are not rewritten.

Stock Following saves its switch, source, and Watchlist page in each workspace document.
The named-workspace dialog can seed copies of the Monitoring layout. Each copy
has its own workspace ID. Source panel shortcuts select locally and enable the
switch in the window's Top Bar. The original Monitoring workspace can retain a
saved remote Scanner Source until the user replaces it. Its host window can
close while the original Monitoring window continues to follow it.

Each stock workspace fills its pinned charts from the selected Scanner's sort
or the shared Watchlist's saved order. The planner holds qualifying symbols in
their slots, applies assignments in coalesced batches, and keeps unmatched
charts when Scanner rows run short. Watchlist Following waits for membership
on the current connection, sizes pages by the number of pinned charts, and
clears surplus slots on the active page. It saves a clamped page when the
previous page is no longer available. Older workspace documents start on page 1.
Removing a selected Scanner pauses assignments. A Watchlist selection can
outlive the panel because the list is shared. Layout imports restore enabled
intent and wait for a new stock source selection. Workspace writes are
serialized by ID so source changes and queued layout edits persist in order.

Scanner `Vol` and `Turnover` display the latest base daily totals reported by the
snapshot, including valid zeroes and showing `—` when unavailable. `REL VOL` is a
full-day ratio against the mean of up to 50 preceding raw daily bars, so it has no
same-time-of-day adjustment and does not add separate session fields. `SESSION
VOL` displays the matching provider-reported volume for the active pre-market,
RTH, after-hours, or overnight session; it never adds session fields together and
is unavailable when that session block is missing. Scanner's Session Volume
minimum is independent of daily `Vol`, and each threshold has its own K/M
selector; a hidden metric column remains filterable. Scanner metric
column visibility/order is saved per panel and carried
by layout export/import; `SYMBOL` stays first and visible.

Scanner Sound is produced by each unmuted Scanner Panel that remains mounted
in a workspace window, including inactive tabs and background or minimized
windows. The Panel Header exposes a persisted `scannerSoundMuted` toggle;
missing settings default to unmuted, and closing the panel removes its
eligibility without replaying missed hits. The global sound controls remain the
master gate, and multiple eligible panels in one window rely on the shared
sound engine's existing coalescing to emit one cue.

The shell owns the ephemeral cross-window hotkey target coordinator. It listens
only to Dockview user-origin panel activation, seeds a restored active panel
only in the OS-focused window, and republishes the owning panel's group, symbol,
and resolved venue as those contexts change. It clears the owner on panel/window
removal and never persists the target. The injectable channel seam is local to
the UI; it does not change the WebSocket or workspace contracts.

Each Chart Panel has an independent, persisted Crosshair Sync toggle. Enabled
charts share a transient time/price cursor only with enabled charts in the same
Link Group showing the same symbol, including across workspace windows. Pointer
hover in blank space past the last bar shares the estimated time across
timeframes. The shared crosshair appears where that time is visible. Pointer
leave, panel deactivation, or a context change clears that chart's published
cursor. Pinned charts retain their preference and participate when linked.
