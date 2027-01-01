import { useOptionalOrderConfig } from "./exec/useOrderConfig";
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { DockviewPanelApi } from "dockview";
import { ErrorBoundary } from "./ErrorBoundary";
import { HoverButton } from "./controls/HoverButton";
import { PANELS, type PanelProps } from "./panels/registry";
import { PanelHeaderHostContext, PanelHeaderSlotContext, PanelHeaderActionsSlotContext } from "./panels/headerSlot";
import type { PanelConfig } from "./workspace";
import type { Stores } from "../data/registry";
import type { Scheduler } from "../render/Scheduler";
import type { LinkGroup, LinkGroups } from "./linkGroups";
import type { DemandRegistry } from "../wire/DemandRegistry";
import { useTheme } from "./ThemeProvider";
import type { Palette } from "../render/palette";
import { GroupPicker } from "./GroupPicker";
import { PerpetualMarketPicker } from "./PerpetualMarketPicker";
import { useOpenSettings } from "./OpenSettingsContext";
import { IconSearch } from "./panels/tv/tvIcons";
import { bareSymbol } from "./exec/orderStatus";
import { appendSsrMarker, formatCompactShares } from "./format";
import { normalizeSymbol } from "./symbol";
import { useToasts } from "./Toast";
import { modalTracker } from "./modalTracker";
import { canStartTypeToLoad, reduceTypeToLoad, PRINTABLE_SYMBOL_CHAR, type TypeToLoadState } from "./typeToLoad";
import type { PanelSymbolRuntime, ScannerSyncRuntime } from "./scannerSync";

const swatch = (g: LinkGroup, palette: Palette): string =>
  g === null ? "transparent" : { red: palette.linkRed, green: palette.linkGreen, blue: palette.linkBlue, yellow: palette.linkYellow }[g];

function ResponsivePanelTitle({ title, shortTitle, className, style }: {
  title: string;
  shortTitle?: string | undefined;
  className?: string;
  style?: CSSProperties;
}): JSX.Element {
  const slotRef = useRef<HTMLSpanElement | null>(null);
  const measurementRef = useRef<HTMLSpanElement | null>(null);
  const [showShortTitle, setShowShortTitle] = useState(false);

  const measure = useCallback(() => {
    const slot = slotRef.current;
    const fullTitle = measurementRef.current;
    if (!slot || !fullTitle || !shortTitle) return;
    const fullTitleWidth = fullTitle.getBoundingClientRect().width;
    const slotWidth = slot.getBoundingClientRect().width;
    const next = fullTitleWidth > slotWidth || (slotWidth > 0 && fullTitleWidth + 8 > slotWidth);
    setShowShortTitle((previous) => previous === next ? previous : next);
  }, [shortTitle, title]);

  useLayoutEffect(() => { measure(); }, [measure]);

  useEffect(() => {
    if (!shortTitle) return;
    const slot = slotRef.current;
    const fullTitle = measurementRef.current;
    if (!slot || !fullTitle) return;
    const ro = new ResizeObserver(measure);
    ro.observe(slot);
    ro.observe(fullTitle);
    return () => ro.disconnect();
  }, [measure, shortTitle]);

  return (
    <span ref={slotRef} data-testid="panel-title-slot" className={className}
      style={{ ...style, flex: "1 1 0", minWidth: 0, overflow: "hidden", whiteSpace: "nowrap" }}>
      {shortTitle && (
        <span ref={measurementRef} data-testid="panel-title-measurement" aria-hidden="true"
          style={{ position: "absolute", display: "inline-block", visibility: "hidden", pointerEvents: "none", whiteSpace: "nowrap" }}>
          {title}
        </span>
      )}
      <span data-testid="panel-title" style={{ whiteSpace: "nowrap" }}>
        {showShortTitle && shortTitle ? shortTitle : title}
      </span>
    </span>
  );
}

export function PanelFrame(
  { config, workspaceId, stores, scheduler, linkGroups, demandRegistry, commands, onConfigChange, onGroupChange, onClose, monitoring, scannerSyncRuntime, panelSymbols, api }: {
    config: PanelConfig; stores: Stores; scheduler: Scheduler;
    workspaceId?: string;
    linkGroups: LinkGroups; demandRegistry: DemandRegistry; commands: PanelProps["commands"];
    onConfigChange: (settings: Record<string, unknown>) => void;
    onGroupChange: (group: LinkGroup) => void;
    onClose: () => void;
    monitoring?: boolean;
    scannerSyncRuntime?: ScannerSyncRuntime;
    panelSymbols?: PanelSymbolRuntime;
    // This panel's own dockview panel API (threaded through from AppShell's
    // per-panel component factory, which dockview supplies as a prop — see
    // IDockviewPanelProps). Used ONLY to read/subscribe to isActive: dockview
    // creates each panel's React content ONCE and keeps it mounted for the
    // panel's whole life (by design — that's what keeps the chart/ladder/tape
    // canvas from remounting on drag/focus), so its underlying `component`
    // factory closure is frozen at creation time and never re-invoked with
    // fresh props on a later AppShell re-render. A plain `active: boolean` prop
    // threaded from an AppShell-level activeId (as sketched in the task plan)
    // would therefore freeze at whatever value was true when the panel was
    // created and never update again — verified empirically against this
    // dockview version. `api` itself (unlike a plain boolean) is a stable
    // object for the panel's whole life, so subscribing to its own
    // onDidActiveChange event from inside the already-mounted component works.
    api: DockviewPanelApi;
  },
): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const groupPickerAnchor = useRef<HTMLButtonElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [showPicker, setShowPicker] = useState(false);
  const [active, setActive] = useState(api.isActive);
  // Portal target for a headerControls panel's own controls (see headerSlot.ts).
  // A ref callback (not useRef) so the state — and therefore the context value
  // PanelHeaderSlotContext.Provider passes down — updates once the slot div mounts.
  const [headerSlot, setHeaderSlot] = useState<HTMLDivElement | null>(null);
  // Same pattern, for the narrower headerActions slot (a single icon button
  // beside the close button — see headerSlot.ts's PanelHeaderActionsSlotContext).
  const [actionsSlot, setActionsSlot] = useState<HTMLDivElement | null>(null);
  const headerHostRegistry = useContext(PanelHeaderHostContext);
  const headerHost = useSyncExternalStore(
    (listener) => headerHostRegistry?.subscribe(config.id, listener) ?? (() => {}),
    () => headerHostRegistry?.get(config.id) ?? null,
    () => null,
  );
  const scannerSync = useSyncExternalStore(
    (cb) => scannerSyncRuntime?.subscribe(config.id, cb) ?? (() => {}),
    () => scannerSyncRuntime?.get(config.id),
    () => scannerSyncRuntime?.get(config.id),
  );
  const runtimeSymbol = useSyncExternalStore(
    (cb) => panelSymbols?.subscribe(config.id, cb) ?? (() => {}),
    () => panelSymbols?.get(config.id),
    () => panelSymbols?.get(config.id),
  );
  // Local group state, seeded from config.group at mount: config itself is
  // frozen inside the same per-panel factory closure described above, so
  // re-picking a group here needs its own mutable state for the swatch/symbol
  // to update immediately (mirrors TapePanel's local-state + write-through
  // onConfigChange pattern for the same underlying reason).
  const [group, setGroup] = useState<LinkGroup>(config.group);
  const [symbol, setSymbol] = useState<string | undefined>(() =>
    runtimeSymbol ?? linkGroups.symbolFor(group) ?? (config.settings.symbol as string | undefined));
  const { palette } = useTheme();
  const toast = useToasts();
  const openSettings = useOpenSettings();

  // Canonical symbol state stays undecorated. SSR is a narrow per-symbol
  // subscription so unrelated Stock Info refreshes do not repaint every
  // symbol-bearing panel header.
  const rawSymbol = (group === null ? runtimeSymbol ?? symbol : symbol) ?? (config.settings.symbol as string | undefined);
  const isStockInfo = config.panelId === "stock-info" || config.panelId === "news";
  const effectiveSymbol = rawSymbol ? bareSymbol(rawSymbol) : undefined;
  const shortSellRestricted = useSyncExternalStore(
    (cb) => !isStockInfo && rawSymbol ? stores.stockDetail.subscribeShortSellRestricted(rawSymbol, cb) : () => {},
    () => !isStockInfo && rawSymbol ? stores.stockDetail.shortSellRestrictedFor(rawSymbol) : false,
  );
  const effectiveDisplaySymbol = effectiveSymbol
    ? appendSsrMarker(effectiveSymbol, shortSellRestricted)
    : effectiveSymbol;

  const detail = useSyncExternalStore(
    (cb) => isStockInfo ? stores.stockDetail.subscribe(cb) : () => {},
    () => isStockInfo && rawSymbol ? stores.stockDetail.detailFor(rawSymbol) : undefined,
  );
  const borrowStatus = detail?.borrowStatus?.trim().toLowerCase();
  const borrow = borrowStatus === "easy_to_borrow" ? "ETB" : borrowStatus === "hard_to_borrow" ? "HTB" : "";
  const float = detail?.floatShares == null ? "" : `${formatCompactShares(detail.floatShares).replace(/\.0(?=[KMBT]$)/, "")} Float`;
  const companyTitle = [effectiveSymbol, detail?.name].filter(Boolean).join(" ");
  const stockInfoTitle = [companyTitle, borrow, float].filter(Boolean).join(" · ");

  // Task 13: type-to-load. `tl` drives the header's edit-affordance render;
  // `tlRef` mirrors it for the native keydown listener below so that listener
  // doesn't need to be torn down/rebuilt on every keystroke (it only depends
  // on active/modalOpen/group, which change far less often than `draft`).
  const [tl, setTl] = useState<TypeToLoadState>({ editing: false });
  const [showMarketPicker, setShowMarketPicker] = useState(false);
  const tlRef = useRef<TypeToLoadState>(tl);
  useEffect(() => { tlRef.current = tl; }, [tl]);

  // Mirrors rawSymbol for the keydown
  // effect's `commit` closure, same reason as `tlRef`: that effect's
  // dependency array does not include rawSymbol (it only depends on
  // active/modalOpen/group/def, which change far less often than the symbol
  // a linked group is focused on), so reading rawSymbol directly inside
  // `commit` would close over a stale value.
  const symbolRef = useRef<string | undefined>(undefined);

  // modalTracker is a module-level singleton, not a prop (see modalTracker.ts):
  // AppShell's Settings-modal open/close can't reach an already-mounted
  // PanelFrame as a live prop, same frozen-factory-closure constraint as the
  // `active`-via-`api` pattern just below.
  const [modalOpen, setModalOpen] = useState(modalTracker.isOpen());
  useEffect(() => {
    setModalOpen(modalTracker.isOpen());
    return modalTracker.subscribe(() => setModalOpen(modalTracker.isOpen()));
  }, []);

  useEffect(() => {
    setActive(api.isActive);
    const d = api.onDidActiveChange((e) => setActive(e.isActive));
    return () => d.dispose();
  }, [api]);

  // Task 13 fix (review finding, Critical): cancel any in-progress edit the
  // moment this panel stops being the active dockview panel. Without this,
  // `tl.editing` stayed true after deactivation (it was only ever cleared on
  // Enter/Escape), and the keydown listener's "already editing" branch below
  // doesn't re-check `active` — so a stale, invisible edit on a now-inactive
  // panel kept calling stopPropagation() on every matching keydown anywhere
  // in the document, silently eating real order hotkeys meant for whichever
  // panel actually was active. Returning the same `prev` reference when there
  // is nothing to cancel is a deliberate no-op bail-out (React skips the
  // re-render when a state updater returns the identical object).
  useEffect(() => {
    if (!active) setTl((prev) => (prev.editing ? { editing: false } : prev));
  }, [active]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      setSize({ width: Math.floor(r.width), height: Math.floor(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keep the header's symbol live as the group's shared focus changes (same
  // subscribe pattern as StockInfoPanel) — this is what makes "a grouped panel
  // follows its group's symbol" actually true rather than a one-time snapshot.
  useEffect(() => {
    if (group !== null) setSymbol(linkGroups.symbolFor(group));
    return linkGroups.subscribe(() => {
      if (group !== null) setSymbol(linkGroups.symbolFor(group));
    });
  }, [linkGroups, group]);

  const {config: orderConfig} = useOptionalOrderConfig();
  const usesBookDeck = config.panelId === "order-ticket" && orderConfig.templates.some(t =>
    t.kind === "place" && t.type === "LIMIT" && t.bookLevel && t.deck);
  useEffect(() => {
    if (!usesBookDeck || !rawSymbol?.startsWith("US.")) return;
    const id = config.id + "/deck-book";
    void demandRegistry.ensure(id, rawSymbol, "book");
    return () => demandRegistry.release(id);
  }, [usesBookDeck, rawSymbol, config.id, demandRegistry]);

  const def = PANELS[config.panelId];
  const demandProfile = config.panelId === "order-ticket" && rawSymbol?.startsWith("PERP.") ? "focused" : def?.demand;
  const Body = def?.component;
  const pinned = group === null;
  // Effective symbol shown in the header: this group's shared symbol if linked,
  // else the panel's own settings.symbol (pinned panels, or a linked group with
  // no focus published yet), rendered bare (no "US." prefix) like the exec
  // panels. A pinned panel's own settings.symbol is a snapshot from panel
  // creation — full live editing of it is Task 13's type-to-load work.
  const props: PanelProps = { config, stores, scheduler, demandRegistry, width: size.width, height: size.height,
    linkGroups, commands, onConfigChange, active, onGroupChange, group,
    ...(workspaceId ? { workspaceId } : {}),
    ...(config.panelId === "scanner" ? { scannerId: `${workspaceId ?? "legacy"}/${config.id}` } : {}),
    ...(monitoring === undefined ? {} : { monitoring }), ...(scannerSync ? { scannerSync } : {}), ...(rawSymbol === undefined ? {} : { symbol: rawSymbol }) };
  useEffect(() => { symbolRef.current = rawSymbol; }, [rawSymbol]);

  // On-demand subscription. When this panel declares a demand profile, ask the
  // engine to subscribe the effective (full, prefixed) symbol. ensure is an
  // upsert keyed by this panel's id, so a symbol switch swaps the demand with
  // no explicit release (the old symbol's subs enter the engine's ~5-min
  // hysteresis window). DemandRegistry dedupes an unchanged symbol, so this
  // fires no redundant command when the pinned commit path already ensured.
  useEffect(() => {
    if (!demandProfile) return;
    if (rawSymbol === "") demandRegistry.release(config.id);
    if (!rawSymbol) return;
    demandRegistry.ensure(config.id, rawSymbol, demandProfile).then(
      (ack) => {
        if (ack.status !== "accepted") {
          toast.push({ level: "warn", text: `${bareSymbol(rawSymbol)} — ${ack.reason ?? "unavailable"}` });
        }
      },
      (err) => {
        toast.push({ level: "danger", text: `${bareSymbol(rawSymbol)} failed — ${err instanceof Error ? err.message : "unexpected error"}` });
      },
    );
  }, [demandProfile, rawSymbol, config.id, demandRegistry, toast]);

  // Release exactly once on unmount (not on symbol switch — switches upsert).
  useEffect(() => {
    if (!demandProfile) return;
    return () => demandRegistry.release(config.id);
  }, [demandProfile, config.id, demandRegistry]);

  // Task 13 fix (review finding, Minor but a literal brief requirement):
  // cancel an in-progress edit on focus loss even when the panel remains the
  // active dockview panel — e.g. the user clicks into this panel's own body
  // (a chart/ladder canvas, a button) mid-edit. Type-to-load never focuses a
  // real DOM node itself (the header span is not focusable), so any
  // `focusin` while `tl.editing` is true means focus moved away from the
  // implicit "typing into the header" mode, and the edit should end.
  useEffect(() => {
    if (!def?.symbolBearing) return;
    const onFocusIn = () => {
      setTl((prev) => (prev.editing ? { editing: false } : prev));
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, [def?.symbolBearing]);

  // Task 13 fix (review finding, second round: the `focusin` effect above does
  // NOT cover clicking this panel's own body while it's already the active
  // panel). Verified against the installed dockview-core
  // (node_modules/dockview-core/dist/cjs/dockview/components/panel/content.js:37):
  // `contentContainer.element` — an ANCESTOR of this component's own root div —
  // has `tabIndex = -1` and is what dockview `.focus()`s to activate a panel.
  // Nothing this component itself renders (the `hostRef` div, the chart/
  // ladder/tape canvas inside it) sets a tabIndex. So when a user clicks this
  // panel's own canvas while it is already the active panel,
  // `document.activeElement` does not change at all (the click target's
  // nearest focusable ancestor is already the focused element) — no
  // `focusin` event fires, and the effect above never runs. Left unfixed,
  // `tl.editing` (and the document-capture keydown listener that keeps
  // stopPropagation-ing matching keys because of it) survives indefinitely
  // until Enter/Escape, right up to eating a real order hotkey — the same
  // hazard class as the Critical finding this file already fixes for
  // deactivation, just narrower in scope (confined to the one active panel).
  //
  // Fix: a `pointerdown` listener scoped to `hostRef`'s own element (this
  // panel's BODY — the canvas/chart area — not the `ledger-header` div where
  // the edit affordance itself renders, which is a sibling subtree, not a
  // descendant of `hostRef`). This reacts directly to the pointer event
  // landing in the panel body, independent of whether a `focusin` also
  // fires, so it doesn't depend on the DOM's actual focus target changing.
  // Because the header is a separate subtree, a click on the edit affordance
  // itself (`panel-symbol` / `panel-symbol-hint`) never reaches this
  // listener, so it can't fight with the keydown-driven editing flow.
  useEffect(() => {
    if (!def?.symbolBearing) return;
    const el = hostRef.current;
    if (!el) return;
    const onPointerDown = () => {
      setTl((prev) => (prev.editing ? { editing: false } : prev));
    };
    el.addEventListener("pointerdown", onPointerDown);
    return () => el.removeEventListener("pointerdown", onPointerDown);
  }, [def?.symbolBearing]);

  const commitSymbol = useCallback(async (draft: string) => {
    // No-op guard (review follow-up: generalizes a guard Order Ticket used
    // to own before its symbol editing moved into this shared header).
    // Compare the typed draft against the CURRENT symbol's BARE form —
    // what the header actually displays — before re-normalizing. The
    // header shows a symbol with its market prefix stripped (bareSymbol,
    // above), so a non-US panel on "HK.00700" displays "00700". Retyping
    // that same bare text is meant to be a true no-op, but normalizeSymbol
    // defaults any bare ticker to "US." — comparing the NORMALIZED sym
    // against the current symbol would not catch this ("US.00700" !=
    // "HK.00700", so it would still look like a real edit). Comparing in
    // bare space first catches it regardless of market.
    const current = symbolRef.current;
    if (current && draft.trim().toUpperCase() === bareSymbol(current).toUpperCase()) return;
    const sym = normalizeSymbol(draft);
    try {
      if (group !== null) {
        const r = await linkGroups.focusChecked(group, sym);
        if (!r.ok) toast.push({ level: "danger", text: `${sym} rejected — ${r.reason}` });
        // On reject the group is left completely untouched (LinkGroups.focusChecked's
        // own guarantee) and the header already reverted to the live symbol below —
        // never a half-switched group.
        return;
      }
      const profile = config.panelId === "order-ticket" && sym.startsWith("PERP.") ? "focused" : def?.demand;
      if (profile) {
        const ack = await demandRegistry.ensure(config.id, sym, profile);
        if (ack.status !== "accepted") {
          toast.push({ level: "danger", text: `${sym} rejected — ${ack.reason ?? "unknown symbol"}` });
          return; // leave the prior symbol untouched — no half-loaded pinned panel
        }
      }
      // Patch, not a full-settings rewrite: `config.settings` here is frozen
      // at panel creation (dockview never re-invokes the factory), so spreading
      // it reverted every setting the panel persisted since mount — a symbol
      // commit used to silently wipe a chart's indicators, timeframe, etc.
      panelSymbols?.set(config.id, sym);
      setSymbol(sym);
      onConfigChange({ symbol: sym });
    } catch (err) {
      // Review finding (Important): `commit` is invoked fire-and-forget
      // (`void commit(...)`) below. A thrown/rejected promise here — e.g. a
      // transport-level failure in `linkGroups.focusChecked`'s underlying
      // `sendCommand`, not just an engine-level "blocked" ack — would
      // otherwise become a silent unhandled rejection: no toast, no
      // feedback, and the user left unsure whether their symbol change
      // went through. Surface it the same way a rejected ack is surfaced.
      toast.push({ level: "danger", text: `${sym} failed — ${err instanceof Error ? err.message : "unexpected error"}` });
    }
  }, [group, linkGroups, config.id, config.panelId, def?.demand, demandRegistry, onConfigChange, panelSymbols, toast]);

  // Task 13: type-to-load keydown capture. Deliberately attached to `document`
  // in the CAPTURE phase, not the frame-root DOM node in the (default) bubble
  // phase as the task brief originally sketched — verified against the
  // installed dockview-core: activating a panel calls
  // `contentContainer.element.focus()` on an ANCESTOR of this component's own
  // root div (dockviewGroupPanelModel.js), so a listener scoped to this node's
  // own subtree would silently miss most real keystrokes (DOM events only
  // bubble from the focused target up through ITS ancestors, never down into
  // a sibling/descendant subtree). `document`+capture instead fires for every
  // keydown regardless of focus target, and — critically for the safety
  // property below — capture-phase listeners on `document` always run before
  // ANY bubble-phase listener anywhere, including `window` (capture: root
  // down to target, target, THEN bubble: target back up to window — the
  // entire capture phase completes before bubbling starts). That ordering is
  // fixed by the DOM event-dispatch algorithm, not by listener-registration
  // order, which matters here because useHotkeys' window-level bubble
  // listener (src/chrome/exec/useHotkeys.ts) does NOT check
  // `event.defaultPrevented` and can be mounted before or after any given
  // panel depending on when it was added to the workspace. Only
  // `stopPropagation()` — called unconditionally below on every key this
  // machine captures — reliably keeps a captured keystroke from ever reaching
  // that window listener, regardless of mount order; `preventDefault()` alone
  // would not be enough (see useHotkeys.ts / OrderSettingsModal.tsx, which
  // document this exact hazard for the same reason).

  useEffect(() => {
    if (!def?.symbolBearing) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      const prev = tlRef.current;
      const t = document.activeElement;
      const targetIsFormField = !!t && (
        t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || (t as HTMLElement).isContentEditable
      );
      // Shift included alongside Ctrl/Alt/Meta: a modifier combo is a hotkey
      // attempt, not typing — Shift+1/Shift+Z etc. must reach useHotkeys
      // instead of being swallowed into the symbol draft (see hotkeys.ts,
      // which resolves Shift+digit via e.code).
      const noMods = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
      const isPrintable = PRINTABLE_SYMBOL_CHAR.test(e.key);
      const ev = { kind: "key" as const, key: e.key, ctrl: e.ctrlKey, shift: e.shiftKey, meta: e.metaKey, alt: e.altKey };

      if (!prev.editing) {
        if (!canStartTypeToLoad({ active, symbolBearing: true, targetIsFormField, modalOpen })) return;
        if (!(noMods && isPrintable)) return; // not a start key — never touch propagation (order hotkeys, etc. stay live)
        e.preventDefault();
        e.stopPropagation();
        setTl(reduceTypeToLoad(prev, ev));
        return;
      }

      // Already editing this panel's header: only the keys the state machine
      // actually acts on are captured; everything else (Tab, arrows, …) is
      // left alone so it still does whatever it would normally do.
      if (!(noMods && (isPrintable || e.key === "Backspace" || e.key === "Enter" || e.key === "Escape"))) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Enter") {
        setTl({ editing: false });
        if (prev.draft.length > 0) void commitSymbol(prev.draft); // empty draft on Enter cancels
        return;
      }
      setTl(reduceTypeToLoad(prev, ev));
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [active, modalOpen, def?.symbolBearing, commitSymbol]);

  const handleGroupPick = (g: LinkGroup) => {
    // Detaching keeps the symbol the panel is showing now, not the stale
    // creation-time settings.symbol that happened to exist before it linked.
    if (g === null && group !== null) {
      panelSymbols?.set(config.id, rawSymbol ?? "");
      onConfigChange({ symbol: rawSymbol ?? "" });
    }
    if (g !== null) panelSymbols?.clear(config.id);
    setGroup(g);
    onGroupChange(g);
  };

  const isChart = config.panelId === "chart";
  const isWatchlist = config.panelId === "watchlist";
  const header = (
    <div className={`ledger-header${isChart ? " ledger-header--chart" : ""}${isWatchlist ? " ledger-header--watchlist" : ""}${active ? " panel-focused-header" : ""}`} style={{ position: "relative" }}>
        <HoverButton ref={groupPickerAnchor} type="button" aria-label="link group" onClick={() => setShowPicker((v) => !v)}
          style={{ width: 12, height: 12, padding: 0, border: pinned ? `1.5px solid ${palette.textMuted}` : "1px solid transparent",
            borderRadius: 2, background: swatch(group, palette), cursor: "pointer", flex: "0 0 auto" }}
          hoverStyle={{ boxShadow: "inset 0 0 0 2px var(--text-muted)" }} />
        {showPicker && (
          <GroupPicker group={group} anchor={groupPickerAnchor.current} onPick={handleGroupPick} onClose={() => setShowPicker(false)} />
        )}
        {def?.symbolBearing && (
          tl.editing ? (
            <span className={isChart ? "mono symedit chart-header-symbol" : "mono symedit"} data-testid="panel-symbol"
              style={{ fontWeight: 700, color: palette.accent, borderBottom: `2px solid ${palette.accent}` }}>
              {tl.draft}<span aria-hidden="true">▌</span>
            </span>
          ) : (
            <span className={isChart ? "mono chart-header-symbol" : "mono"} data-testid="panel-symbol" style={{ fontWeight: 700, color: effectiveDisplaySymbol ? palette.text : undefined }}>
              {effectiveDisplaySymbol ?? "—"}
            </span>
          )
        )}
        {!tl.editing && ["ladder", "tape", "order-ticket"].includes(config.panelId) && (
          <HoverButton type="button" aria-label="Browse USDT perpetuals" title="Browse USDT perpetuals"
            onClick={() => setShowMarketPicker(true)}
            style={{ display: "inline-flex", border: "none", background: "transparent", color: palette.textMuted, padding: 2, cursor: "pointer" }}>
            <IconSearch size={13} />
          </HoverButton>
        )}
        {isStockInfo && !tl.editing && effectiveSymbol && (
          <span className="stock-info-header-title" title={stockInfoTitle} data-testid="stock-info-title">
            {detail?.name && <span className="stock-info-company">{detail.name}</span>}
            {borrow && <span title={`${stockInfoTitle} (Alpaca borrow classification)`}>· {borrow}</span>}
            {float && <span>· {float}</span>}
          </span>
        )}
        {!def?.headerControls && (!isStockInfo || !effectiveSymbol) && (
          def?.shortTitle ? (
            <ResponsivePanelTitle title={def.title} shortTitle={def.shortTitle}
              className="serif" style={{ fontWeight: def.symbolBearing ? 400 : 600, color: def.symbolBearing ? palette.textMuted : palette.text }} />
          ) : (
            <span className="serif" style={{ fontWeight: def?.symbolBearing ? 400 : 600, color: def?.symbolBearing ? palette.textMuted : palette.text, whiteSpace: "nowrap" }}>
              {def?.title ?? config.panelId}
            </span>
          )
        )}
        {tl.editing && (
          <span className={isChart ? "mono chart-header-symbol" : "mono"} data-testid="panel-symbol-hint" style={{ fontSize: 10, color: palette.textMuted }}>
            ⏎ load · esc keep {effectiveSymbol ?? "—"}
          </span>
        )}
        {def?.headerControls ? (
          <div ref={setHeaderSlot} data-testid="panel-header-slot" style={{ flex: isChart ? "1 0 0px" : 1, minWidth: isChart ? "min-content" : 0, display: "flex",
            alignItems: "center", gap: 2, overflow: "hidden", fontFamily: '"IBM Plex Sans", system-ui, sans-serif' }} />
        ) : !def?.shortTitle && (!isStockInfo || tl.editing || !effectiveSymbol) ? (
          <span style={{ flex: 1 }} />
        ) : null}
        {def?.headerActions && (
          <div ref={setActionsSlot} data-testid="panel-header-actions"
            style={{ display: "inline-flex", alignItems: "center", gap: 2, flex: "0 1 auto", minWidth: 0 }} />
        )}
        <HoverButton type="button" aria-label="close panel" onClick={onClose}
          style={{ border: "none", background: "transparent", color: palette.textMuted, cursor: "pointer", fontSize: 13, padding: "0 2px", lineHeight: 1, flexShrink: isChart || isStockInfo || isWatchlist ? 0 : undefined }}>
          ✕
        </HoverButton>
    </div>
  );

  return (
    <div className={active ? "panel-focused" : undefined} style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      {headerHost ? createPortal(header, headerHost) : header}
      {showMarketPicker && <PerpetualMarketPicker commands={commands} onClose={() => setShowMarketPicker(false)}
        {...(openSettings && { onOpenVenues: () => { setShowMarketPicker(false); openSettings.openVenueSettings(); } })}
        onPick={market => { setShowMarketPicker(false); void commitSymbol(market); }} />}
      <div ref={hostRef} data-testid="panel-body" style={{ flex: 1, minHeight: 0, minWidth: 0, overflow: "hidden" }}>
        <ErrorBoundary label={config.panelId}>
          <PanelHeaderSlotContext.Provider value={def?.headerControls ? headerSlot : undefined}>
            <PanelHeaderActionsSlotContext.Provider value={def?.headerActions ? actionsSlot : undefined}>
              {Body ? <Body {...props} /> : <div style={{ padding: 12, color: palette.textMuted }}>“{config.panelId}” — coming in a later plan</div>}
            </PanelHeaderActionsSlotContext.Provider>
          </PanelHeaderSlotContext.Provider>
        </ErrorBoundary>
      </div>
    </div>
  );
}
