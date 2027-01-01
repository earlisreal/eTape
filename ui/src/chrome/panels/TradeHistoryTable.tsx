import { formatExecutionQuantity } from "../exec/sizing";
import { useMemo, useSyncExternalStore } from "react";
import type { PanelProps } from "./registry";
import type { ClosedTradeRow } from "../../wire/contract";
import { useTheme } from "../ThemeProvider";
import { formatPrice, formatClock, formatEtDateTime, formatDuration, quoteDecimals } from "../../render/format";
import { bareSymbol } from "../exec/orderStatus";
import { toggleSort, sortRows, type SortState } from "../sortColumns";
import { ColumnGroup } from "./ResizableColumns";
import { OrderedColumnCells, TableColumnHeaders, useTableWidths } from "./TableColumnControls";
import { tableColumnLayout, type ColumnLayout, type TableColumn, type usePanelTableSettings } from "./tableColumnLayout";
import { ENTRY_VALUE_COLUMN, entryValue, formatEntryValue } from "./entryValue";

// Task 6 (plan B6): read-only history of closed round trips, sibling to
// PositionsTable inside the same Account panel (Task 7 wires both into a
// tabbed body — this file is not imported yet). Same table shell/sort
// pattern as PositionsTable, minus row actions (closed trades are immutable)
// and the NET aggregate row (every ClosedTradeRow already belongs to exactly
// one venue).

// settings.tradesSort is a DISTINCT key from PositionsTable's settings.sort —
// both tables will live in the same panel config once Task 7 assembles them,
// so sharing the generic "sort" key would collide.
export const DEFAULT_TRADE_SORT: SortState = { col: "closeMs", dir: "desc" };

export function readTradeSort(s: Record<string, unknown>): SortState {
  const raw = s.tradesSort as { col?: unknown; dir?: unknown } | undefined;
  if (raw && typeof raw.col === "string" && (raw.dir === "asc" || raw.dir === "desc")) {
    return { col: raw.col, dir: raw.dir };
  }
  return DEFAULT_TRADE_SORT;
}

const COLUMNS: (TableColumn & { align: "left" | "right"; sortable: boolean })[] = [
  { col: "symbol", label: "Symbol", required: true, defaultWidth: 84, minWidth: 68, align: "left", sortable: true },
  { col: "qty", label: "Qty", defaultWidth: 56, minWidth: 48, align: "right", sortable: true },
  { col: "entryPrice", label: "Entry", defaultWidth: 72, minWidth: 60, align: "right", sortable: true },
  ENTRY_VALUE_COLUMN,
  { col: "exitPrice", label: "Exit", defaultWidth: 72, minWidth: 60, align: "right", sortable: true },
  { col: "diff", label: "Diff", defaultWidth: 72, minWidth: 60, align: "right", sortable: true },
  { col: "realized", label: "Realized", defaultWidth: 84, minWidth: 72, align: "right", sortable: true },
  { col: "openMs", label: "Opened", defaultWidth: 84, minWidth: 72, align: "right", sortable: true },
  { col: "closeMs", label: "Closed", defaultWidth: 84, minWidth: 72, align: "right", sortable: true },
  { col: "duration", label: "Duration", defaultWidth: 76, minWidth: 64, align: "right", sortable: true },
];
const CRYPTO_COLUMNS = COLUMNS.filter((column) => column !== ENTRY_VALUE_COLUMN);
export function tradeHistoryColumnLayout(settings: PanelProps["config"]["settings"], save: ReturnType<typeof usePanelTableSettings>["save"], showEntryValue: boolean) {
  return tableColumnLayout(settings, save, {
    id: "tradeHistory", label: "Trade History", columns: COLUMNS, available: showEntryValue ? COLUMNS : CRYPTO_COLUMNS,
    legacy: { widths: settings.tradesColumnWidths },
  });
}

const SORT_ACCESSORS: Record<string, (r: ClosedTradeRow) => number | string | null> = {
  symbol: (r) => bareSymbol(r.symbol),
  qty: (r) => r.qty,
  entryPrice: (r) => r.entryPrice,
  entryValue: (r) => entryValue(r.entryPrice, r.qty),
  exitPrice: (r) => r.exitPrice,
  diff: (r) => r.exitPrice - r.entryPrice,
  realized: (r) => r.realized,
  openMs: (r) => r.openMs,
  closeMs: (r) => r.closeMs,
  duration: (r) => r.closeMs - r.openMs,
};

export function TradeHistoryTable({
  stores, palette, config, onConfigChange, venue, availableWidth, history, showEntryValue, layout,
}: {
  stores: PanelProps["stores"];
  palette: ReturnType<typeof useTheme>["palette"];
  config: PanelProps["config"];
  onConfigChange: PanelProps["onConfigChange"];
  venue: string;
  availableWidth: number;
  history?: ClosedTradeRow[];
  showEntryValue: boolean;
  layout: ColumnLayout;
}): JSX.Element {
  useSyncExternalStore((cb) => stores.trades.subscribe(cb), () => stores.trades.getSnapshot());
  const rows0 = history ?? stores.trades.trades().filter((r) => r.venue === venue);
  const savedSort = readTradeSort(config.settings);
  const sort = !showEntryValue && savedSort?.col === ENTRY_VALUE_COLUMN.col ? DEFAULT_TRADE_SORT : savedSort;
  const columns = layout.visible;
  const resize = useTableWidths(layout, availableWidth);
  const rows = useMemo(() => sortRows(rows0, sort, SORT_ACCESSORS), [rows0, sort]);

  const clickSort = (col: string) => onConfigChange({ tradesSort: toggleSort(sort, col) });

  const th = { padding: "2px 8px", position: "sticky" as const, top: 0, background: palette.surface };

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", background: palette.bg, color: palette.text, fontSize: 12 }}>
      <div style={{ padding: "4px 8px", color: palette.textMuted, borderBottom: `1px solid ${palette.border}` }}>
        {rows0.length} closed trade{rows0.length === 1 ? "" : "s"}
      </div>
      <div style={{ flex: 1, overflow: "auto" }}>
        <table ref={resize.tableRef} data-testid="trade-history-table" style={{ width: "100%", minWidth: resize.totalWidth, tableLayout: "fixed", borderCollapse: "collapse", whiteSpace: "nowrap" }}>
          <ColumnGroup columns={columns} widths={resize.widths} />
          <thead>
            <tr style={{ color: palette.textMuted, textAlign: "center" }}>
              <TableColumnHeaders layout={layout} resize={resize} resizeId="trades" highlightSort={false} sort={sort} onSort={clickSort}
                style={column => ({ ...th, padding: 0, textAlign: "center", cursor: column.sortable ? "pointer" : "default" })} />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.seq} data-testid={`trade-${r.seq}`} style={{ textAlign: "center", borderTop: `1px solid ${palette.border}` }}>
                <OrderedColumnCells layout={layout}>
                  <td data-column="symbol" style={{ padding: "2px 8px" }}>{bareSymbol(r.symbol)}{r.forcedReset && <span title="Includes a forced reset exit"> · Forced reset</span>}</td>
                  <td data-column="qty">{formatExecutionQuantity(r.qty, 4)}</td>
                  <td data-column="entryPrice">{formatPrice(r.entryPrice, quoteDecimals(r.entryPrice, 2))}</td>
                  {showEntryValue && <td data-column="entryValue" style={{ textAlign: "right", padding: "2px 8px" }}>{formatEntryValue(r.entryPrice, r.qty)}</td>}
                  <td data-column="exitPrice">{formatPrice(r.exitPrice, quoteDecimals(r.exitPrice, 2))}</td>
                  <td data-column="diff">{formatPrice(r.exitPrice - r.entryPrice, quoteDecimals(Math.abs(r.exitPrice - r.entryPrice), 2))}</td>
                  <td data-column="realized" style={{ color: r.realized >= 0 ? palette.up : palette.down }}>{formatPrice(r.realized, 2)}{r.symbol.startsWith("PERP.") ? " USDT" : ""}</td>
                  <td data-column="openMs" style={{ color: palette.textMuted }}>{history ? formatEtDateTime(r.openMs, Date.now()) : formatClock(r.openMs)}</td>
                  <td data-column="closeMs" style={{ color: palette.textMuted }}>{history ? formatEtDateTime(r.closeMs, Date.now()) : formatClock(r.closeMs)}</td>
                  <td data-column="duration" style={{ color: palette.textMuted }}>{formatDuration(r.closeMs - r.openMs)}</td>
                </OrderedColumnCells>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
