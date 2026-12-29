import { Fragment, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { ScannerHistoryCursor, ScannerHistoryPage, ScannerHistoryRow, ScannerHistorySources } from "../../wire/contract";
import { formatClock, formatClockMinute, formatPrice, quoteDecimals } from "../../render/format";
import { useDismissibleLayer } from "../controls/useDismissibleLayer";
import { bareSymbol } from "../exec/orderStatus";
import { formatChangePct, formatCompactShares, msUntilEtMidnight } from "../format";
import { ScannerHistorySourcesContext } from "../scannerHistorySources";
import { PanelHeaderActionsSlotContext } from "./headerSlot";
import { ColumnGroup, ColumnResizeHandle, useResizableColumns, type ResizableColumn } from "./ResizableColumns";
import { IconGear } from "./tv/tvIcons";
import type { PanelProps } from "./registry";
import { useHistoryColumnDrag } from "./useHistoryColumnDrag";
import "./scanner.css";

const FIRST_PAGE: ScannerHistoryCursor[] = [];
type HistoryColumn = ResizableColumn & { title?: string; cell: (row: ScannerHistoryRow) => ReactNode };
const COLUMNS: HistoryColumn[] = [
  { col: "time", label: "Time (ET)", defaultWidth: 84, minWidth: 70,
    cell: (row) => <td data-column="time" className="mono" title={`${formatClock(row.hitMs)} ET`}>{formatClockMinute(row.hitMs)}</td> },
  { col: "symbol", label: "Symbol", defaultWidth: 84, minWidth: 62,
    cell: (row) => <td data-column="symbol" className="mono scanner-symbol">{bareSymbol(row.symbol)}</td> },
  { col: "price", label: "Price", defaultWidth: 80, minWidth: 60,
    cell: (row) => <td data-column="price" className="mono">{row.price === null ? "—" : formatPrice(row.price, quoteDecimals(row.price, 2))}</td> },
  { col: "change", label: "Change %", title: "Scanner change at the hit", defaultWidth: 90, minWidth: 74,
    cell: (row) => <HistoryChangeCell value={row.changePct} /> },
  { col: "float", label: "Float", defaultWidth: 75, minWidth: 60,
    cell: (row) => <td data-column="float" className="mono">{formatCompactShares(row.floatShares)}</td> },
  { col: "volume", label: "Session Vol", defaultWidth: 102, minWidth: 90,
    cell: (row) => <td data-column="volume" className="mono">{formatCompactShares(row.sessionVolume)}</td> },
  { col: "tpm", label: "TPM", title: "Trades per minute near the hit", defaultWidth: 64, minWidth: 52,
    cell: (row) => <HistoryTradeRateCell row={row} /> },
];
const ORDER_KEY = "scannerHistoryColumnOrder";
const WIDTH_KEY = "scannerHistoryColumnWidths";

function readColumnOrder(saved: unknown): HistoryColumn[] {
  if (!Array.isArray(saved)) return COLUMNS;
  const byId = new Map(COLUMNS.map((column) => [column.col, column]));
  const ordered: HistoryColumn[] = [];
  for (const id of saved) {
    const column = byId.get(id);
    if (!column) continue;
    ordered.push(column);
    byId.delete(id);
  }
  return [...ordered, ...byId.values()];
}

function HistoryChangeCell({ value }: { value: number | null | undefined }) {
  const change = value != null && Number.isFinite(value) ? value : null;
  const direction = change === null ? "missing" : change > 0 ? "up" : change < 0 ? "down" : undefined;
  return <td data-column="change" className="mono scanner-change" data-direction={direction}>{formatChangePct(change)}</td>;
}

function HistoryTradeRateCell({ row }: { row: ScannerHistoryRow }) {
  const seconds = row.tradeRateSeconds ?? 60;
  const estimated = seconds < 60;
  const sampleMs = row.tradeRateSampleMs ?? row.hitMs;
  const description = estimated ? `Estimated from ${seconds} seconds of live ticker coverage.` : "Reported trades over 60 seconds.";
  const title = sampleMs > row.hitMs ? `${description} Sampled at ${formatClock(sampleMs)} ET after the hit.` : description;
  return <td data-column="tpm" className="mono" title={row.tradesPerMin == null ? undefined : title}>
    {row.tradesPerMin == null ? "—" : `${estimated ? "~" : ""}${row.tradesPerMin.toLocaleString()}`}
  </td>;
}

export function ScannerHistoryPanel({ config, workspaceId, commands, stores, linkGroups, group, onConfigChange }: PanelProps) {
  const live = useContext(ScannerHistorySourcesContext);
  const headerActions = useContext(PanelHeaderActionsSlotContext);
  const [columns, setColumns] = useState(() => readColumnOrder(config.settings[ORDER_KEY]));
  const resize = useResizableColumns(config.settings, WIDTH_KEY, columns, onConfigChange, undefined, COLUMNS);
  const viewport = useRef<HTMLDivElement>(null);
  const focusHeader = useRef<HTMLButtonElement>(null);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const settingsPopover = useRef<HTMLDivElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  useDismissibleLayer(settingsPopover, () => setSettingsOpen(false), { enabled: settingsOpen, anchor: settingsTrigger.current });
  useLayoutEffect(() => {
    if (settingsOpen) settingsPopover.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [settingsOpen]);
  useLayoutEffect(() => {
    const header = focusHeader.current;
    if (!header) return;
    focusHeader.current = null;
    header.focus({ preventScroll: true });
    header.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [columns]);

  const moveColumn = (id: string, target: { column: string; side: "before" | "after" }, header?: HTMLButtonElement) => {
    const from = columns.findIndex((column) => column.col === id);
    const to = columns.findIndex((column) => column.col === target.column);
    if (from < 0 || to < 0 || from === to) return;
    const insertion = to + Number(target.side === "after") - Number(from < to);
    if (insertion === from) return;
    const next = [...columns];
    next.splice(from, 1);
    next.splice(insertion, 0, columns[from]);
    focusHeader.current = header ?? null;
    setColumns(next);
    onConfigChange({ [ORDER_KEY]: next.map((column) => column.col) });
  };
  const drag = useHistoryColumnDrag(viewport, moveColumn);
  const resetColumns = () => {
    setColumns(COLUMNS);
    resize.resetWidths();
    onConfigChange({ [ORDER_KEY]: [], [WIDTH_KEY]: {} });
    setSettingsOpen(false);
    settingsTrigger.current?.focus();
  };
  const [connected, setConnected] = useState(() => commands.isConnected?.() ?? true);
  const [sources, setSources] = useState<ScannerHistorySources>();
  const [pickedDate, setPickedDate] = useState("");
  const [paging, setPaging] = useState<{ scope: string; cursors: ScannerHistoryCursor[] }>();
  const [page, setPage] = useState<{ key: string; result: ScannerHistoryPage }>();
  const [selected, setSelected] = useState<number>();
  const [savedSource, setSavedSource] = useState(() =>
    typeof config.settings.scannerHistoryPanelId === "string" ? config.settings.scannerHistoryPanelId : "");
  const source = savedSource || (live.length === 1 ? live[0].id : "");
  const scannerId = `${workspaceId}/${source}`;
  const activeSource = live.some((item) => item.id === source);
  const archivedSource = sources?.sources?.some((item) => item.panelId === source) ?? false;
  const date = pickedDate || sources?.today || "";
  const scope = JSON.stringify([source, date]);
  const cursors = paging?.scope === scope ? paging.cursors : FIRST_PAGE;
  const before = cursors.at(-1);
  const key = JSON.stringify([source, date, before]);
  const result = page?.key === key ? page.result : undefined;
  const liveSignature = JSON.stringify(live);
  const status = useSyncExternalStore(
    (listener) => stores.scanner.subscribe(listener),
    () => stores.scanner.currentView(scannerId).status,
  );

  useEffect(() => commands.onState?.((state) => setConnected(state === "open")), [commands]);

  useEffect(() => {
    if (!savedSource && source) {
      setSavedSource(source);
      onConfigChange({ scannerHistoryPanelId: source });
    }
  }, [onConfigChange, savedSource, source]);

  useEffect(() => {
    if (!workspaceId || !connected) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      void commands.sendQuery("QueryScannerHistorySources", { workspaceId }).then((raw) => {
        if (!alive) return;
        const value = raw as ScannerHistorySources | undefined;
        setSources(value?.today || value?.error ? value : { sources: [], today: "", firstDate: "", error: "Scanner History is unavailable." });
      }).catch(() => {
        if (alive) setSources({ sources: [], today: "", firstDate: "", error: "Could not load Scanner History sources." });
      });
      timer = setTimeout(refresh, msUntilEtMidnight(new Date(stores.marketClock.nowMs())) + 100);
    };
    refresh();
    return () => { alive = false; clearTimeout(timer); };
  }, [workspaceId, commands, connected, liveSignature, stores.marketClock]);

  useEffect(() => {
    if (!connected || !workspaceId || !source || !date || (!activeSource && !archivedSource)) return;
    let alive = true;
    let inFlight = false;
    let dirty = false;
    const load = async () => {
      if (inFlight) {
        dirty = true;
        return;
      }
      inFlight = true;
      try {
        const raw = await commands.sendQuery("QueryScannerHistory", { workspaceId, panelId: source, date, before }) as ScannerHistoryPage | undefined;
        if (alive) setPage({ key, result: raw?.rows || raw?.error ? raw : { rows: [], error: "Scanner History is unavailable." } });
      } catch {
        if (alive) setPage({ key, result: { rows: [], error: "Could not load Scanner History hits." } });
      } finally {
        inFlight = false;
        if (dirty && alive) {
          dirty = false;
          void load();
        }
      }
    };
    const stop = stores.scannerHistoryChanges.subscribe((notice) => {
      if (!before && notice.workspaceId === workspaceId && notice.panelId === source && notice.date === date) void load();
    });
    void load();
    return () => { alive = false; stop(); };
  }, [connected, workspaceId, source, date, before, key, activeSource, archivedSource, commands, stores.scannerHistoryChanges]);

  const changePage = (next: ScannerHistoryCursor[]) => { setSelected(undefined); setPaging({ scope, cursors: next }); };
  const selectSource = (value: string) => {
    setSavedSource(value);
    onConfigChange({ scannerHistoryPanelId: value });
    changePage([]);
  };
  const openSymbol = (symbol: string) => {
    if (activeSource) {
      const { session } = stores.scanner.currentView(scannerId);
      if (session) stores.scanner.markSeen(session, symbol, scannerId);
    }
    linkGroups.focus((group === undefined ? config.group : group) ?? "green", symbol);
  };

  const archive = (sources?.sources ?? []).filter((item) => !live.some((entry) => entry.id === item.panelId));
  const sourceAvailable = activeSource || archivedSource;
  const message = !connected ? "Scanner History connection unavailable."
    : sources?.error ?? (!source || (!sourceAvailable && sources) ? "Choose a Scanner."
      : result?.error ?? (!result ? "Loading Scanner History…" : "No Scanner hits on this date."));
  const settings = <button type="button" className="scanner-header-icon" ref={settingsTrigger}
    aria-label="Scanner History settings" title="Scanner History settings" aria-expanded={settingsOpen}
    onClick={() => setSettingsOpen((open) => !open)}><IconGear size={13} /></button>;
  const anchor = settingsOpen ? settingsTrigger.current?.getBoundingClientRect() : undefined;

  return (
    <div className="scanner-panel scanner-history-panel">
      {headerActions && createPortal(settings, headerActions)}
      {anchor && createPortal(
        <div ref={settingsPopover} className="popover scanner-history-settings" role="group" aria-label="Scanner History settings"
          style={{ right: Math.max(4, window.innerWidth - anchor.right),
            ...(anchor.bottom + 50 < window.innerHeight ? { top: anchor.bottom + 4 } : { bottom: window.innerHeight - anchor.top + 4 }) }}>
          <button type="button" onClick={resetColumns}>Reset columns</button>
        </div>, document.body,
      )}
      <div className="scanner-history-controls">
        {headerActions === undefined && settings}
        <label>Scanner <select aria-label="History Scanner" value={sourceAvailable ? source : ""} onChange={(event) => selectSource(event.target.value)}>
          <option value="" disabled>Choose Scanner</option>
          {live.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          {archive.map((item, index) => <option key={item.panelId} value={item.panelId}>Removed Scanner · {item.lastDate}{archive.length > 1 ? ` · ${index + 1}` : ""}</option>)}
        </select></label>
        <label>Date <input type="date" aria-label="History date (ET)" value={date} min={sources?.firstDate} max={sources?.today}
          onChange={(event) => { setPickedDate(event.target.value); changePage([]); }} /></label>
        {pickedDate && <button type="button" onClick={() => { setPickedDate(""); changePage([]); }}>Today</button>}
        {activeSource && status === "paused" && <span role="status">Paused</span>}
      </div>
      {(!connected || result?.error) && result?.rows?.length ? <div role="status">{message}</div> : null}
      <div className="scanner-results" ref={viewport}>
        <table ref={resize.tableRef} className="scanner-table stock-scanner-table" style={{ minWidth: resize.totalWidth }}>
          <ColumnGroup columns={columns} widths={resize.widths} />
          <thead>
            <tr>
              {columns.map((column, index) => (
                <th key={column.col} scope="col" aria-label={column.label} title={column.title} data-column={column.col}
                  data-insert={drag.marker?.column === column.col ? drag.marker.side : undefined} className="col-head">
                  <button type="button" className="scanner-history-column-label" aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
                    onPointerDown={(event) => drag.start(column.col, event)}
                    onKeyDown={(event) => {
                      if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
                      event.preventDefault();
                      event.stopPropagation();
                      const left = event.key === "ArrowLeft";
                      const neighbor = columns[index + (left ? -1 : 1)];
                      if (neighbor) moveColumn(column.col, { column: neighbor.col, side: left ? "before" : "after" }, event.currentTarget);
                    }}>{column.label}</button>
                  <ColumnResizeHandle column={column} width={resize.widths[column.col]}
                    onMouseDown={(event) => resize.startResize(column.col, event)}
                    onDoubleClick={() => resize.autoFit(column.col)}
                    onKeyDown={(event) => resize.onKeyDown(column.col, event)} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {!sourceAvailable || !result?.rows?.length ? <tr className="scanner-empty"><td colSpan={COLUMNS.length}>{message}</td></tr>
              : result.rows.map((row) => <tr key={row.id} className={selected === row.id ? "scanner-selected" : ""}
                aria-selected={selected === row.id} tabIndex={0} onClick={() => setSelected(row.id)}
                onDoubleClick={() => openSymbol(row.symbol)}
                onKeyDown={(event) => { if (event.key === "Enter") openSymbol(row.symbol); }}>
                {columns.map((column) => <Fragment key={column.col}>{column.cell(row)}</Fragment>)}
              </tr>)}
          </tbody>
        </table>
      </div>
      {(before || result?.next) && <div className="scanner-history-controls">
        <button type="button" disabled={!before} onClick={() => changePage(cursors.slice(0, -1))}>Newer</button>
        <button type="button" disabled={!result?.next} onClick={() => { if (result?.next) changePage([...cursors, result.next]); }}>Older</button>
      </div>}
    </div>
  );
}
