import { useContext, useEffect, useState, useSyncExternalStore } from "react";
import type { ScannerHistoryCursor, ScannerHistoryPage, ScannerHistoryRow, ScannerHistorySources } from "../../wire/contract";
import { formatClock, formatPrice, quoteDecimals } from "../../render/format";
import { bareSymbol } from "../exec/orderStatus";
import { formatChangePct, formatCompactShares, msUntilEtMidnight } from "../format";
import { ScannerHistorySourcesContext } from "../scannerHistorySources";
import type { PanelProps } from "./registry";
import "./scanner.css";

const FIRST_PAGE: ScannerHistoryCursor[] = [];
const COLUMNS = ["Time (ET)", "Symbol", "Price", "Change %", "Float", "Session Vol", "TPM"];
const COLUMN_TITLES: Record<string, string> = {
  "Change %": "Scanner change at the hit",
  TPM: "Trades per minute near the hit",
};

function HistoryChangeCell({ value }: { value: number | null | undefined }) {
  const change = value != null && Number.isFinite(value) ? value : null;
  const direction = change === null ? "missing" : change > 0 ? "up" : change < 0 ? "down" : undefined;
  return <td className="mono scanner-change" data-direction={direction}>{formatChangePct(change)}</td>;
}

function HistoryTradeRateCell({ row }: { row: ScannerHistoryRow }) {
  const seconds = row.tradeRateSeconds ?? 60;
  const estimated = seconds < 60;
  const sampleMs = row.tradeRateSampleMs ?? row.hitMs;
  const description = estimated ? `Estimated from ${seconds} seconds of live ticker coverage.` : "Reported trades over 60 seconds.";
  const title = sampleMs > row.hitMs ? `${description} Sampled at ${formatClock(sampleMs)} ET after the hit.` : description;
  return <td className="mono" title={row.tradesPerMin == null ? undefined : title}>
    {row.tradesPerMin == null ? "—" : `${estimated ? "~" : ""}${row.tradesPerMin.toLocaleString()}`}
  </td>;
}

export function ScannerHistoryPanel({ config, workspaceId, commands, stores, linkGroups, group, onConfigChange }: PanelProps) {
  const live = useContext(ScannerHistorySourcesContext);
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

  return (
    <div className="scanner-panel scanner-history-panel">
      <div className="scanner-history-controls">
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
      <div className="scanner-results">
        <table className="scanner-table stock-scanner-table">
          <thead>
            <tr>
              {COLUMNS.map((label) => (
                <th key={label} scope="col" title={COLUMN_TITLES[label]}
                  className={label === "Symbol" ? "col-head scanner-symbol" : "col-head"}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {!sourceAvailable || !result?.rows?.length ? <tr className="scanner-empty"><td colSpan={COLUMNS.length}>{message}</td></tr>
              : result.rows.map((row) => <tr key={row.id} className={selected === row.id ? "scanner-selected" : ""}
                aria-selected={selected === row.id} tabIndex={0} onClick={() => setSelected(row.id)}
                onDoubleClick={() => openSymbol(row.symbol)}
                onKeyDown={(event) => { if (event.key === "Enter") openSymbol(row.symbol); }}>
                <td className="mono">{formatClock(row.hitMs)}</td>
                <td className="mono scanner-symbol">{bareSymbol(row.symbol)}</td>
                <td className="mono">{row.price === null ? "—" : formatPrice(row.price, quoteDecimals(row.price, 2))}</td>
                <HistoryChangeCell value={row.changePct} />
                <td className="mono">{formatCompactShares(row.floatShares)}</td>
                <td className="mono">{formatCompactShares(row.sessionVolume)}</td>
                <HistoryTradeRateCell row={row} />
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
