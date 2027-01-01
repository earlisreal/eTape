import { TableColumnHeaders, TableSettingsGear, columnTableStyle, useTableWidths } from "./TableColumnControls";
import { tableColumnLayout, usePanelTableSettings } from "./tableColumnLayout";
import { ColumnGroup } from "./ResizableColumns";
import { createPortal } from "react-dom";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent, type MouseEvent } from "react";
import type { PanelProps } from "./registry";
import { ScannerSyncControl } from "./ScannerControls";
import { PanelHeaderActionsSlotContext, PanelHeaderSlotContext } from "./headerSlot";
import type { WatchlistMoveArgs, WatchlistRow } from "../../gen/wsmsg";
import { useTheme } from "../ThemeProvider";
import { FONTS } from "../../render/palette";
import { formatPrice, quoteDecimals } from "../../render/format";
import { formatChangePct, formatCompactShares } from "../format";
import { toggleSort, sortRows, type SortState } from "../sortColumns";
import { bareSymbol } from "../exec/orderStatus";
import { TVContextMenu, type MenuEntry } from "./tv/TVContextMenu";
import { menuChrome } from "../menuChrome";
import { useDismissibleLayer } from "../controls/useDismissibleLayer";
import { useToasts } from "../Toast";
import { EMPTY_SCANNER_RATES } from "../../data/ScannerTradeRateStore";
import { TradeRateCell } from "./TradeRateCell";
import { SourceRank, useSourceRanks } from "../MonitoringRanks";
import { loadInMain } from "../monitoringNavigation";

// A row view over the watchlist snapshot: symbols is authoritative membership +
// order, but rows may lag by up to one poll — a symbol absent from rows still
// renders (with dash placeholders), it never vanishes from the list.
interface WatchlistRowView {
  symbol: string;
  last: number | null;
  changePct: number | null;
  volume: number | null;
  sessionChangePct: number | null;
  sessionVolume: number | null;
}

const STALE_MS = 10_000;
const STALE_CHECK_MS = 2_000;

const COLUMNS = [
  { col: "sym", label: "Symbol", name: "Symbol" },
  { col: "last", label: "Last", name: "Last" },
  { col: "changePct", label: "%Chg", name: "%Chg" },
  { col: "sessionChangePct", label: "Session %", name: "Session Change %" },
  { col: "vol", label: "Volume", name: "Volume" },
  { col: "sessionVolume", label: "Session Vol", name: "Session Volume" },
  { col: "tradeRate", label: "TPM", name: "Trades per minute" },
].map(column => ({
  ...column, defaultWidth: column.col === "sym" ? 84 : 82, minWidth: column.col === "last" ? 62 : 53,
  settingsLabel: column.name, headerLabel: column.name, fixed: column.col === "sym" ? "first" as const : undefined,
}));
const ADD_FIELD_MIN_WIDTH = 90;
const ADD_POPOVER_WIDTH = 184;

function selectAddFieldText(event: MouseEvent<HTMLInputElement>) {
  event.stopPropagation();
  if (event.button !== 0) return;
  const tab = event.currentTarget.closest<HTMLElement>('.dv-tab[draggable="true"]');
  const view = tab?.ownerDocument.defaultView;
  if (!tab || !view) return;
  // HTML drag on the tab otherwise takes over mouse selection inside the input.
  tab.draggable = false;
  const restore = () => {
    tab.draggable = true;
    view.removeEventListener("mouseup", restore, true);
    view.removeEventListener("blur", restore);
  };
  view.addEventListener("mouseup", restore, true);
  view.addEventListener("blur", restore);
}
const SESSION_LABELS = { pre: "Pre-market", rth: "Regular", post: "After-hours", overnight: "Overnight", closed: "Closed" };

const SORT_ACCESSORS: Record<string, (r: WatchlistRowView) => number | string | null> = {
  sym: (r) => r.symbol,
  last: (r) => r.last,
  changePct: (r) => r.changePct,
  vol: (r) => r.volume,
  sessionChangePct: (r) => r.sessionChangePct,
  sessionVolume: (r) => r.sessionVolume,
};

function toRowView(symbol: string, row: WatchlistRow | undefined, showSession: boolean): WatchlistRowView {
  return {
    symbol, last: row?.last ?? null, changePct: row?.changePct ?? null, volume: row?.volume ?? null,
    sessionChangePct: (showSession ? row?.sessionChangePct : null) ?? null,
    sessionVolume: (showSession ? row?.sessionVolume : null) ?? null,
  };
}

function dropPosition(event: DragEvent<HTMLTableRowElement>): WatchlistMoveArgs["position"] {
  const bounds = event.currentTarget.getBoundingClientRect();
  return event.clientY < bounds.top + bounds.height / 2 ? "before" : "after";
}

export function WatchlistPanel({ config, stores, linkGroups, commands, onConfigChange, scannerSync, group: groupProp }: PanelProps): JSX.Element {
  const followingRanks = useSourceRanks(config.id);
  const { palette } = useTheme();
  // config.group is frozen at panel creation (dockview never re-invokes the panel
  // factory with a fresh config after a later swatch re-pick) — PanelFrame threads
  // the live re-picked group through as the `group` prop instead. Same pattern as
  // ChartPanel/LadderPanel/TapePanel/etc.
  const group = groupProp === undefined ? config.group : groupProp;
  const toast = useToasts();
  const snap = useSyncExternalStore((cb) => stores.watchlist.subscribe(cb), () => stores.watchlist.getSnapshot());
  const draggedSymbol = useRef<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ symbol: string; position: WatchlistMoveArgs["position"] } | null>(null);
  const [sort, setSort] = useState<SortState>(null);
  const columns = usePanelTableSettings(config.settings, onConfigChange);
  const layout = tableColumnLayout(columns.settings, columns.save, {
    id: "watchlist", label: "Watchlist", columns: COLUMNS, legacy: { hidden: config.settings.watchlistHiddenColumns },
  });
  const resize = useTableWidths(layout);
  const { visible } = layout;
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [hoveredSymbol, setHoveredSymbol] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ clientX: number; clientY: number; symbol: string } | null>(null);
  const [addValue, setAddValue] = useState("");
  const headerSlot = useContext(PanelHeaderSlotContext);
  const [compactAdd, setCompactAdd] = useState(false);
  const [addAnchor, setAddAnchor] = useState<HTMLButtonElement | null>(null);
  const addFieldRef = useRef<HTMLInputElement>(null);
  const addPopoverRef = useRef<HTMLDivElement>(null);
  const [addPopoverPosition, setAddPopoverPosition] = useState({ left: 0, top: 0 });
  useDismissibleLayer(addPopoverRef, () => setAddAnchor(null), {
    enabled: compactAdd && !!addAnchor,
    anchor: addAnchor,
  });

  useLayoutEffect(() => {
    if (!headerSlot || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const width = headerSlot.getBoundingClientRect().width;
      if (width > 0) setCompactAdd(width < ADD_FIELD_MIN_WIDTH);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(headerSlot);
    measure();
    return () => observer.disconnect();
  }, [headerSlot]);

  useLayoutEffect(() => {
    if (!addAnchor) return;
    addFieldRef.current?.focus({ preventScroll: true });
    if (!compactAdd || !headerSlot?.contains(addAnchor)) {
      setAddAnchor(null);
      return;
    }
    const view = addAnchor.ownerDocument.defaultView;
    if (!view) return;
    const place = () => {
      const bounds = addAnchor.getBoundingClientRect();
      const width = Math.min(ADD_POPOVER_WIDTH, view.innerWidth - 24);
      const height = addPopoverRef.current?.offsetHeight ?? 0;
      setAddPopoverPosition({
        left: Math.max(12, Math.min(bounds.left, view.innerWidth - width - 12)),
        top: bounds.bottom + 4 + height <= view.innerHeight
          ? bounds.bottom + 4 : Math.max(4, bounds.top - height - 4),
      });
    };
    place();
    view.addEventListener("resize", place);
    view.addEventListener("scroll", place, true);
    return () => {
      view.removeEventListener("resize", place);
      view.removeEventListener("scroll", place, true);
    };
  }, [addAnchor, compactAdd, headerSlot]);
  // Staleness is a function of wall-clock time vs. refreshedAt, not of the
  // snapshot's own identity — without a ticking clock the dimming would only
  // ever re-evaluate on the next store push (which may never come once the
  // poller stalls, exactly the case staleness exists to surface).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), STALE_CHECK_MS);
    return () => clearInterval(id);
  }, []);

  const stale = snap.refreshedAt != null && now - Date.parse(snap.refreshedAt) > STALE_MS;
  const session = snap.received ? snap.session : null;
  const showSession = session !== null && session !== "closed";
  const sessionLabel = session ? SESSION_LABELS[session] : null;

  const rateStore = stores.scannerTradeRate;
  const sortByRate = sort?.col === "tradeRate";
  const subscribeToRates = useCallback(
    (notify: () => void) => sortByRate ? rateStore.subscribe(notify) : () => {},
    [rateStore, sortByRate],
  );
  const rates = useSyncExternalStore(
    subscribeToRates,
    () => sortByRate ? rateStore.getSnapshot() : EMPTY_SCANNER_RATES,
  );
  const rows = useMemo(() => {
    const views = snap.symbols.map((sym) => toRowView(sym, snap.rows.get(sym), showSession));
    if (sortByRate) return sortRows(views, sort, { tradeRate: (r) => rates[r.symbol] ?? null });
    return sortRows(views, sort, SORT_ACCESSORS);
  }, [snap.symbols, snap.rows, showSession, sort, sortByRate, rates]);

  const move = (symbol: string, target: string | undefined, position: WatchlistMoveArgs["position"]) => {
    if (!target || symbol === target) return;
    const args: WatchlistMoveArgs = { symbol, target, position };
    void commands.sendCommand("WatchlistMove", args).then((ack) => {
      if (ack.status !== "accepted") {
        toast.push({ level: "warn", text: ack.reason ?? "Could not move Watchlist symbol." });
      }
    });
  };

  const clickSort = (col: string) => setSort((s) => s?.col === col && s.dir === "asc" ? null : toggleSort(s, col));

  const endDrag = () => {
    draggedSymbol.current = null;
    setDropTarget(null);
  };

  const submitAdd = () => {
    const symbol = addValue.trim();
    if (!symbol) return;
    void commands.sendCommand("WatchlistAdd", { symbol }).then((ack) => {
      if (ack.status === "accepted") {
        setAddValue((current) => current === addValue ? "" : current);
      } else {
        toast.push({ level: "warn", text: ack.reason ?? "rejected" });
      }
    });
  };

  const buildRowMenuItems = (sym: string): MenuEntry[] => [
    { label: `Remove ${bareSymbol(sym)} from watchlist`, danger: true,
      onClick: () => void commands.sendCommand("WatchlistRemove", { symbol: sym }) },
  ];

  const th = { padding: "2px 8px", position: "sticky" as const, top: 0, background: palette.surface };
  const symCell = { textAlign: "left" as const, padding: "2px 8px", fontFamily: FONTS.mono, fontWeight: 600 };
  const numCell = { padding: "2px 8px", fontFamily: FONTS.mono, fontWeight: 500, fontVariantNumeric: "tabular-nums" as const };

  const addInput = (
    <input
      ref={addFieldRef}
      aria-label="add symbol to watchlist"
      placeholder="Add symbol…"
      value={addValue}
      onChange={(e) => setAddValue(e.target.value)}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={selectAddFieldText}
      onKeyDown={(event) => {
        if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation();
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        submitAdd();
      }}
      className="watchlist-add-input mono"
    />
  );
  const addControl = compactAdd ? (
    <button type="button" className="watchlist-header-button" title="Add symbol to watchlist"
      aria-label="Add symbol to watchlist" aria-haspopup="dialog" aria-expanded={!!addAnchor}
      onClick={(event) => setAddAnchor(addAnchor ? null : event.currentTarget)}>+</button>
  ) : addInput;
  const addEditor = headerSlot === undefined ? addInput : headerSlot && createPortal(addControl, headerSlot);
  const addPopover = headerSlot && compactAdd && addAnchor && createPortal(
    <div ref={addPopoverRef} role="dialog" aria-label="Add a watchlist symbol" className="popover"
      style={{ position: "fixed", width: ADD_POPOVER_WIDTH, zIndex: 10001, ...addPopoverPosition }}>
      {addInput}
    </div>,
    addAnchor.ownerDocument.body,
  );

  const headerActions = useContext(PanelHeaderActionsSlotContext);
  const actions = <>
    {scannerSync && <ScannerSyncControl sync={scannerSync} sourceName="Watchlist" />}
    <TableSettingsGear inline name="Watchlist" tables={[{ ...layout, sort,
      restoreSort: () => setSort(null), restoreSortLabel: "Return to saved order" }]} />
  </>;
  const controls = headerActions === undefined ? actions : headerActions && createPortal(actions, headerActions);
  const panelStyle = { position: "relative" as const, height: "100%", overflow: "auto", background: palette.bg, color: palette.text, fontSize: 12 };

  const header = <>
    {addEditor}
    {addPopover}
    {controls}
  </>;

  if (snap.symbols.length === 0) {
    return (
      <div style={panelStyle}>
        {header}
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10, padding: 16 }}>
          <span style={{ color: palette.textMuted }}>Add a symbol to start your watchlist</span>
          {!group && <span>Choose a Link Group color to load symbols.</span>}
        </div>
      </div>
    );
  }

  return (
    <div style={{ ...panelStyle, display: "flex", flexDirection: "column" }}>
      {header}
      {!group && <p style={{ padding: "0 8px" }}>Choose a Link Group color to load symbols.</p>}
      <div className="table-column-viewport" style={{ flex: 1 }}>
        <table ref={resize.tableRef} style={{ ...columnTableStyle, minWidth: resize.totalWidth }}>
          <ColumnGroup columns={visible} widths={resize.widths} />
          <thead>
            <tr style={{ color: palette.textMuted, textAlign: "right" }}>
              <TableColumnHeaders layout={layout} resize={resize} sort={sort} onSort={clickSort} sortableClass
                description={column => column.col === "sessionChangePct" || column.col === "sessionVolume" ? sessionLabel : null}
                style={column => ({ ...th, padding: 0, textAlign: column.col === "sym" ? "left" : "right", cursor: "pointer" })} />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, index) => {
              const selected = r.symbol === selectedSymbol;
              const insertion = dropTarget?.symbol === r.symbol ? dropTarget.position : null;
              return (
                <tr key={r.symbol} data-following-panel={config.id} data-following-symbol={r.symbol}
                  data-selected={selected || undefined}
                  draggable={!sort}
                  tabIndex={sort ? undefined : 0}
                  title={sort ? undefined : "Drag to reorder or use Alt+Up and Alt+Down"}
                  aria-keyshortcuts={sort ? undefined : "Alt+ArrowUp Alt+ArrowDown"}
                  onKeyDown={(event) => {
                    if (sort || !event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
                    event.preventDefault();
                    const up = event.key === "ArrowUp";
                    move(r.symbol, snap.symbols[index + (up ? -1 : 1)], up ? "before" : "after");
                  }}
                  onDragStart={(event) => {
                    draggedSymbol.current = r.symbol;
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("application/x-etape-watchlist-symbol", r.symbol);
                  }}
                  onDragEnd={endDrag}
                  onDragOver={(event) => {
                    if (!sort && draggedSymbol.current && draggedSymbol.current !== r.symbol) {
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                      const position = dropPosition(event);
                      setDropTarget((current) => current?.symbol === r.symbol && current.position === position
                        ? current : { symbol: r.symbol, position });
                    }
                  }}
                  onDragLeave={(event) => {
                    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                    setDropTarget((current) => current?.symbol === r.symbol ? null : current);
                  }}
                  onDrop={(event) => {
                    const source = draggedSymbol.current;
                    if (sort || !source) return;
                    event.preventDefault();
                    endDrag();
                    move(source, r.symbol, dropPosition(event));
                  }}
                  onClick={() => setSelectedSymbol(r.symbol)}
                  onDoubleClick={() => {
                    if (!group) return;
                    if (followingRanks.has(r.symbol)) loadInMain(group, r.symbol, commands, linkGroups);
                    else linkGroups.focus(group, r.symbol);
                  }}
                  onContextMenu={(e) => { e.preventDefault(); setMenu({ clientX: e.clientX, clientY: e.clientY, symbol: r.symbol }); }}
                  onMouseEnter={() => setHoveredSymbol(r.symbol)}
                  onMouseLeave={() => setHoveredSymbol((h) => (h === r.symbol ? null : h))}
                  style={{ cursor: sort ? "pointer" : "default", textAlign: "right", userSelect: "none",
                    background: !selected && hoveredSymbol === r.symbol ? "rgba(154,106,27,.06)" : "transparent",
                    boxShadow: insertion ? `inset 0 ${insertion === "before" ? 2 : -2}px 0 ${palette.accent}`
                      : selected ? `inset 0 0 0 1px ${palette.accent}` : "none",
                    transition: "background 120ms ease" }}>
                  {visible.map(({ col }) => {
                    if (col === "sym") return <td key={col} data-column={col} style={symCell}><SourceRank rank={followingRanks.get(r.symbol)} />{bareSymbol(r.symbol)}</td>;
                    if (col === "tradeRate") return <TradeRateCell key={col} store={rateStore} symbol={r.symbol} style={numCell} />;
                    const style = { ...numCell, opacity: stale ? 0.55 : 1 };
                    if (col === "last") return <td key={col} data-column={col} style={style}>{r.last === null ? "—" : formatPrice(r.last, quoteDecimals(r.last, 2))}</td>;
                    if (col === "changePct" || col === "sessionChangePct") {
                      const pct = r[col];
                      const color = pct === null ? palette.textMuted : pct > 0 ? palette.up : pct < 0 ? palette.down : palette.text;
                      return <td key={col} data-column={col} style={{ ...style, color }}>{formatChangePct(pct)}</td>;
                    }
                    return <td key={col} data-column={col} style={style}>{formatCompactShares(col === "vol" ? r.volume : r.sessionVolume)}</td>;
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {menu && (
        <TVContextMenu chrome={menuChrome(palette)} x={menu.clientX} y={menu.clientY}
          items={buildRowMenuItems(menu.symbol)} onClose={() => setMenu(null)} />
      )}
    </div>
  );
}
