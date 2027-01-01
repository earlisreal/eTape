import { formatExecutionQuantity } from "../exec/sizing";
import { Fragment, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Dialog } from "../controls/Dialog";
import { Button } from "../controls/Button";
import type { PanelProps } from "./registry";
import { HoverButton } from "../controls/HoverButton";
import type { ClosedOrder, Fill, Order, PaperHistoryResult, PositionRow, Quote, TrailConfig } from "../../wire/contract";
import { TrailEditor } from "../exec/TrailEditor";
import { useTheme } from "../ThemeProvider";
import { useToasts } from "../Toast";
import { useOrderCommands } from "../exec/useOrderCommands";
import { useVenueSelection } from "../exec/venueSelection";
import { cryptoBrokerExchange } from "../cryptoScanner";
import { VenueEnvironmentBadge, venueEnvironment } from "../exec/VenueEnvironmentBadge";
import { useAccountDemand } from "../exec/useAccountDemand";
import { useOrderConfig } from "../exec/useOrderConfig";
import { resolvePlaceTemplate } from "../exec/resolveTemplate";
import { pendingPerpetualStop, wholePositionCloseStatus } from "../exec/perpetual";
import type { PlaceOrderTemplate } from "../exec/actionTemplate";
import { formatClock, formatEtDateTime, formatPrice, marketPriceDecimals, quoteDecimals } from "../../render/format";
import { displayStatus, STATUS_LABEL, sideLabel, bareSymbol, abbrevType, isTerminal, isWorking, type DisplayStatus } from "../exec/orderStatus";
import { toggleSort, sortRows, type SortState } from "../sortColumns";
import type { OrderView } from "../../data/ExecStore";
import { DEFAULT_TRADE_SORT, TradeHistoryTable, readTradeSort, tradeHistoryColumnLayout } from "./TradeHistoryTable";
import { ENTRY_VALUE_COLUMN, entryValue, formatEntryValue } from "./entryValue";
import { PanelHeaderActionsSlotContext } from "./headerSlot";
import { ExportTradesPopover } from "./ExportTradesPopover";
import { OrderedColumnCells, TableColumnHeaders, TableSettingsGear, useTableWidths } from "./TableColumnControls";
import { tableColumnLayout, usePanelTableSettings, type ColumnLayout, type ColumnSettingsTable, type TableColumn } from "./tableColumnLayout";
import { ColumnGroup } from "./ResizableColumns";

// Task 19 merges the old AccountBarPanel (stats strip) and PositionsPanel
// (sortable positions table, Flatten) into one Account panel. Per-venue arm
// chips were later removed entirely (see StatsStrip below) — arming is
// master-only now, owned by TopBar's arm chip. Connection-link status dots
// stay in the top bar (Task 9).

const money = (n: number | null): string => (n === null ? "—" : (n < 0 ? "−$" : "$") + formatPrice(Math.abs(n), 2));

const DEFAULT_SORT: SortState = { col: "unrealizedPnl", dir: "desc" };

function readPositionSort(s: Record<string, unknown>, showEntryValue: boolean): SortState {
  const raw = s.posSort as { col?: unknown; dir?: unknown } | undefined;
  if (raw && typeof raw.col === "string" && (raw.dir === "asc" || raw.dir === "desc")
    && (showEntryValue || raw.col !== ENTRY_VALUE_COLUMN.col)) {
    return { col: raw.col, dir: raw.dir };
  }
  return DEFAULT_SORT;
}

const COLUMNS: (TableColumn & { align: "left" | "right"; sortable: boolean })[] = [
  { col: "symbol", required: true, label: "Symbol", defaultWidth: 84, minWidth: 68, align: "left", sortable: true },
  { col: "qty", label: "Qty", defaultWidth: 58, minWidth: 48, align: "right", sortable: true },
  { col: "avgPrice", label: "Avg", defaultWidth: 72, minWidth: 60, align: "right", sortable: true },
  ENTRY_VALUE_COLUMN,
  { col: "unrealizedPnl", label: "Unrl P&L", defaultWidth: 88, minWidth: 72, align: "right", sortable: true },
  { col: "openedMs", label: "Opened", defaultWidth: 128, minWidth: 108, align: "left", sortable: true },
  { col: "flatten", label: "", settingsLabel: "Flatten", fixed: "last", defaultWidth: 64, minWidth: 60, align: "right", sortable: false },
];
const CRYPTO_POSITION_COLUMNS = COLUMNS.filter((column) => column !== ENTRY_VALUE_COLUMN);
const SORT_ACCESSORS: Record<string, (r: PositionRow) => number | string | null> = {
  symbol: (r) => bareSymbol(r.symbol),
  qty: (r) => r.qty,
  avgPrice: (r) => r.avgPrice,
  entryValue: (r) => entryValue(r.avgPrice, r.qty),
  unrealizedPnl: (r) => r.unrealizedPnl,
  openedMs: (r) => r.openedMs,
};

// Live mark price from quote: long → bid, short → ask, fallback → last.
function liveMark(quote: Quote | undefined, qty: number): number | null {
  if (!quote) return null;
  if (qty > 0) {
    if (quote.bid > 0) return quote.bid;
    if (quote.last > 0) return quote.last;
  } else {
    if (quote.ask > 0) return quote.ask;
    if (quote.last > 0) return quote.last;
  }
  return null;
}

// Compute display unrealized P&L from live mark. Works for long (qty>0) and short (qty<0).
function displayUnrealized(quote: Quote | undefined, avgPrice: number, qty: number, fallbackPnl: number): number {
  if (quote?.symbol.startsWith("PERP.")) {
    if (quote.contract && quote.mark && quote.mark > 0) return (quote.mark - avgPrice) * qty * Number(quote.contract.multiplier);
    return fallbackPnl;
  }
  const mark = liveMark(quote, qty);
  if (mark !== null) return (mark - avgPrice) * qty;
  return fallbackPnl;
}

// ---- Orders table (folded from OpenOrdersPanel; now always-visible, venue-scoped) ----

type ChipVariant = "working" | "pending" | "rejected";
function chipVariant(ds: DisplayStatus): ChipVariant | null {
  if (ds === "SUBMITTED" || ds === "ACCEPTED" || ds === "PARTIALLY_FILLED") return "working";
  if (ds === "PendingNew" || ds === "Replacing") return "pending";
  if (ds === "REJECTED" || ds === "BLOCKED") return "rejected";
  return null;
}

function orderCustodyLabel(order: Pick<Order, "type" | "held" | "action" | "symbol" | "status" | "wholePositionProtection" | "perpetualRisk">, todayMs: number): string | null {
  if(order.held?.trail)return `eTape ${order.held.trail.config.mode} trail · ${order.held.phase}${order.held.pausedReason?` · ${order.held.pausedReason}`:""} · run-bound · expires ${formatEtDateTime(order.held.deadlineMs,todayMs)} ET`;
  if (order.held && (order.wholePositionProtection || order.type === "STOP" && order.symbol.startsWith("PERP.MEXC."))) {
    const basis = order.wholePositionProtection ? "mark-price" : "fair-price";
    if (order.wholePositionProtection && isTerminal(order.status)) return `eTape-held ${basis} stop`;
    const phase = wholePositionCloseStatus(order) ?? order.held.phase;
    return `eTape-held ${basis} stop · ${phase}${order.held.pausedReason ? ` · ${order.held.pausedReason}` : ""}`;
  }
  if (order.held?.phase === "PAUSED" && order.perpetualRisk?.wholePosition) return order.held.pausedReason ?? "Paused";
  if (order.type !== "LIMIT_IF_TOUCHED" || !order.held) return null;
  const action = order.action ? `${order.action.kind} ${order.action.phase}` : "idle";
  const deadline = order.held.deadlineMs ? ` · expires ${formatEtDateTime(order.held.deadlineMs, todayMs)} ET` : "";
  return `eTape LIT · ${order.held.phase} · action ${action}${deadline}`;
}

const ORDERS_DEFAULT_SORT: SortState = { col: "createdMs", dir: "desc" };
type OrderColumn = TableColumn & { align: "left" | "right"; sortable: boolean; title?: string };
const ORDER_PRICE_COLUMNS: OrderColumn[] = [
  { col: "price", label: "PRICE", title: "Limit price", headerLabel: "Limit price", defaultWidth: 76, minWidth: 68, align: "right", sortable: true },
  { col: "stopPrice", label: "STOP", title: "Stop trigger price", headerLabel: "Stop trigger price", defaultWidth: 76, minWidth: 68, align: "right", sortable: true },
  { col: "type", label: "TYPE", title: "Order type", headerLabel: "Order type", defaultWidth: 68, minWidth: 64, align: "left", sortable: true },
];
const ORDER_PRICE_ACCESSORS: Record<string, (o: Pick<Order, "type" | "limitPrice" | "stopPrice" | "held">) => number | string | null> = {
  price: (o) => !o.held?.marketChild && (o.type === "LIMIT" || o.type === "STOP_LIMIT" || o.type === "LIMIT_IF_TOUCHED" || o.type==="TRAILING_STOP" && o.limitPrice>0) ? o.limitPrice : null,
  stopPrice: (o) => o.type === "STOP" || o.type === "STOP_LIMIT" || o.type === "LIMIT_IF_TOUCHED" || o.type==="TRAILING_STOP" && o.stopPrice>0 ? o.stopPrice : null,
  type: (o) => abbrevType(o.held?.marketChild ? "MARKET" : o.type),
};
const ORDERS_COLUMNS: OrderColumn[] = [
  { col: "createdMs", label: "TIME", title: "Submitted (US Eastern)", headerLabel: "Submitted (US Eastern)", defaultWidth: 96, minWidth: 88, align: "left", sortable: true },
  { col: "symbol", required: true, label: "SYM", settingsLabel: "Symbol", title: "Symbol", headerLabel: "Symbol", defaultWidth: 68, minWidth: 60, align: "left", sortable: true },
  { col: "side", label: "SIDE", title: "Side", headerLabel: "Side", defaultWidth: 56, minWidth: 48, align: "left", sortable: true },
  { col: "qty", label: "QTY", title: "Remaining quantity", headerLabel: "Remaining quantity", defaultWidth: 56, minWidth: 48, align: "right", sortable: true },
  ...ORDER_PRICE_COLUMNS,
  { col: "state", label: "STATE", title: "Order status", headerLabel: "Order status", defaultWidth: 96, minWidth: 88, align: "left", sortable: true },
  { col: "actions", label: "", settingsLabel: "Order actions", fixed: "last", defaultWidth: 64, minWidth: 60, align: "right", sortable: false },
];
const ORDERS_SORT_ACCESSORS: Record<string, (r: OrderView) => number | string | null> = {
  createdMs: (r) => r.order.createdMs,
  symbol: (r) => r.order.symbol,
  side: (r) => r.order.side,
  qty: (r) => (r.order.leavesQty > 0 ? r.order.leavesQty : r.order.qty),
  price: (r) => ORDER_PRICE_ACCESSORS.price(r.order),
  stopPrice: (r) => ORDER_PRICE_ACCESSORS.stopPrice(r.order),
  type: (r) => ORDER_PRICE_ACCESSORS.type(r.order),
  state: (r) => STATUS_LABEL[displayStatus(r.order, r.optimistic)],
};

function readOrdersSort(s: Record<string, unknown>): SortState {
  const raw = s.ordersSort as { col?: unknown; dir?: unknown } | undefined;
  const col = raw?.col === "stopLimitPrice" ? "price" : raw?.col;
  if (raw && typeof col === "string" && ORDERS_COLUMNS.some((column) => column.col === col && column.sortable)
    && (raw.dir === "asc" || raw.dir === "desc")) {
    return { col, dir: raw.dir };
  }
  return ORDERS_DEFAULT_SORT;
}

const CLOSED_DEFAULT_SORT: SortState = { col: "updatedMs", dir: "desc" };
const CLOSED_COLUMNS: OrderColumn[] = [
  { col: "updatedMs", label: "TIME", title: "Closed (US Eastern)", headerLabel: "Closed (US Eastern)", defaultWidth: 96, minWidth: 88, align: "left", sortable: true },
  { col: "symbol", required: true, label: "SYM", settingsLabel: "Symbol", title: "Symbol", headerLabel: "Symbol", defaultWidth: 68, minWidth: 60, align: "left", sortable: true },
  { col: "side", label: "SIDE", title: "Side", headerLabel: "Side", defaultWidth: 56, minWidth: 48, align: "left", sortable: true },
  { col: "qty", label: "QTY", title: "Original quantity", headerLabel: "Original quantity", defaultWidth: 56, minWidth: 48, align: "right", sortable: true },
  { col: "executedQty", label: "FILLED", title: "Filled quantity", headerLabel: "Filled quantity", defaultWidth: 56, minWidth: 48, align: "right", sortable: true },
  ...ORDER_PRICE_COLUMNS,
  { col: "avgFillPrice", label: "AVG FILL", title: "Average fill price", headerLabel: "Average fill price", defaultWidth: 84, minWidth: 68, align: "right", sortable: true },
  { col: "state", label: "STATE", title: "Order status", headerLabel: "Order status", defaultWidth: 72, minWidth: 64, align: "left", sortable: true },
  { col: "reason", label: "REASON", title: "Reason", headerLabel: "Reason", defaultWidth: 120, minWidth: 96, align: "left", sortable: false },
];
const CLOSED_SORT_ACCESSORS: Record<string, (r: ClosedOrder) => number | string | null> = {
  ...ORDER_PRICE_ACCESSORS,
  updatedMs: (r) => r.updatedMs,
  symbol: (r) => bareSymbol(r.symbol),
  side: (r) => r.side,
  qty: (r) => r.qty,
  executedQty: (r) => r.executedQty,
  avgFillPrice: (r) => r.executedQty > 0 ? r.avgFillPrice : null,
  state: (r) => STATUS_LABEL[r.status],
};

function readClosedSort(s: Record<string, unknown>): SortState {
  const raw = s.closedOrdersSort as { col?: unknown; dir?: unknown } | undefined;
  const col = raw?.col === "stopLimitPrice" ? "price" : raw?.col;
  if (raw && typeof col === "string" && CLOSED_COLUMNS.some((column) => column.col === col && column.sortable)
    && (raw.dir === "asc" || raw.dir === "desc")) {
    return { col, dir: raw.dir };
  }
  return CLOSED_DEFAULT_SORT;
}

const orderCell = { padding: "2px 8px", overflow: "hidden", textOverflow: "ellipsis" };

function orderPriceCells(order: Pick<Order, "symbol" | "type" | "limitPrice" | "stopPrice" | "held">) {
  return ORDER_PRICE_COLUMNS.map((column) => {
    const value = ORDER_PRICE_ACCESSORS[column.col](order);
    const text = value === null ? "—" : typeof value === "number"
      ? formatPrice(value, Math.max(quoteDecimals(value), marketPriceDecimals(order.symbol, value))) : value;
    return <td key={column.col} data-column={column.col} title={text} style={orderCell}>{text}</td>;
  });
}

type UpperOrdersTab = "open" | "closed";

function OrdersTable({
  stores, oc, palette, config, onConfigChange, venue, height, availableWidth, openLayout, closedLayout,
}: {
  stores: PanelProps["stores"];
  oc: ReturnType<typeof useOrderCommands>;
  palette: ReturnType<typeof useTheme>["palette"];
  config: PanelProps["config"];
  onConfigChange: PanelProps["onConfigChange"];
  venue: string;
  height: number;
  availableWidth: number;
  openLayout: ColumnLayout;
  closedLayout: ColumnLayout;
}): JSX.Element {
  const [tab, setTab] = useState<UpperOrdersTab>("open");
  const openSort = readOrdersSort(config.settings);
  const closedSort = readClosedSort(config.settings);
  const [todayMs, setTodayMs] = useState(Date.now);
  const [trailEdit,setTrailEdit]=useState<{order:Order;config:TrailConfig}|null>(null);
  const [trailBusy,setTrailBusy]=useState(false);
  const applyTrail=async()=>{
    if(!trailEdit || trailBusy)return;
    setTrailBusy(true);
    try { if(await oc.editTrail(trailEdit.order,trailEdit.config))setTrailEdit(null); }
    finally { setTrailBusy(false); }
  };
  useEffect(() => {
    let timer = 0;
    const refresh = () => {
      const now = Date.now();
      setTodayMs(now);
      timer = window.setTimeout(refresh, 60_000 - now % 60_000);
    };
    refresh();
    return () => window.clearTimeout(timer);
  }, []);
  const views = sortRows(stores.exec.orders().filter((v) => v.order.venue === venue && (v.optimistic || isWorking(v.order.status))), openSort, ORDERS_SORT_ACCESSORS)
    .map((view) => {
      const stopId = view.order.perpetualRisk?.stopId;
      const stop = stopId ? stores.exec.liveOrder(stopId) : undefined;
      return { ...view, pendingStop: stop && isWorking(stop.status) ? undefined : pendingPerpetualStop(view.order) };
    });
  const openCount = views.length + views.filter((view) => view.pendingStop).length;
  const closedRows = sortRows(stores.exec.closedOrders().filter((o) => o.venue === venue && isTerminal(o.status)), closedSort, CLOSED_SORT_ACCESSORS);
  const openHasDates = views.some(({ order }) => formatEtDateTime(order.createdMs, todayMs).includes(" "));
  const closedHasDates = closedRows.some((order) => formatEtDateTime(order.updatedMs, todayMs).includes(" "));
  const openColumns = openLayout.visible.map(c => openHasDates && c.col === "createdMs" ? { ...c, minWidth: 128 } : c);
  const closedColumns = closedLayout.visible.map(c => closedHasDates && c.col === "updatedMs" ? { ...c, minWidth: 128 } : c);
  const openResize = useTableWidths({ ...openLayout, visible: openColumns }, availableWidth);
  const closedResize = useTableWidths({ ...closedLayout, visible: closedColumns }, availableWidth);
  const reconciling = (stores.exec.status()?.venues ?? []).some((v) => v.reconcilePending);

  const clickOpenSort = (col: string) => onConfigChange({ ordersSort: toggleSort(openSort, col) });
  const clickClosedSort = (col: string) => onConfigChange({ closedOrdersSort: toggleSort(closedSort, col) });
  const th = { padding: "2px 8px", position: "sticky" as const, top: 0, zIndex: 1, background: palette.surface };
  const upperTab = (label: string, active: boolean, onClick: () => void, testid: string) => (
    <button data-testid={testid} onClick={onClick} style={{
      fontSize: 12, padding: "3px 8px", background: "transparent", border: "none",
      borderBottom: active ? `2px solid ${palette.accent}` : "2px solid transparent",
      color: active ? palette.text : palette.textMuted, cursor: "pointer", fontWeight: active ? 600 : 400,
    }}>{label}</button>
  );
  return (
    <div data-testid="orders-table" style={{ height, flexShrink: 0, overflow: "hidden", display: "flex", flexDirection: "column", background: palette.bg, color: palette.text, fontSize: 12 }}>
      {trailEdit && <Dialog title="Edit trailing stop" onClose={() => setTrailEdit(null)} dismissible={!trailBusy} width={520}>
        <div>Edit trail · {trailEdit.order.symbol} · edits cannot loosen its stop</div>
        <TrailEditor value={trailEdit.config} lockMode lockSessions onChange={config=>setTrailEdit({...trailEdit,config})}/>
        <div className="dialog-actions" style={{marginTop:16}}><Button type="button" loading={trailBusy} variant="primary" onClick={()=>void applyTrail()}>Apply trail</Button>
        <Button type="button" disabled={trailBusy} onClick={()=>setTrailEdit(null)}>Close</Button></div>
      </Dialog>}
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "0 8px", background: palette.surface, borderBottom: `1px solid ${palette.border}` }}>
        {upperTab(`Open Orders (${openCount})`, tab === "open", () => setTab("open"), "open-orders-tab")}
        {upperTab(`Closed Orders (${closedRows.length})`, tab === "closed", () => setTab("closed"), "closed-orders-tab")}
        {tab === "open" && <HoverButton data-testid="cancel-all" onClick={() => void oc.cancelAll("venue", undefined, { venue })}
          style={{ fontSize: 10, padding: "1px 6px", border: `1px solid ${palette.warn}`, background: "transparent", color: palette.warn, cursor: "pointer" }}>Cancel All</HoverButton>}
        {reconciling && (
          <span data-testid="reconcile-badge" className="chip chip-pending" style={{ marginLeft: "auto" }}>
            stream gap — reconciled, verify
          </span>
        )}
      </div>
      {tab === "open" ? <div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
        <table ref={openResize.tableRef} data-testid="open-orders-table" style={{ width: "100%", minWidth: openResize.totalWidth, tableLayout: "fixed", borderCollapse: "collapse", whiteSpace: "nowrap" }}>
          <ColumnGroup columns={openColumns} widths={openResize.widths} />
          <thead><tr style={{ color: palette.textMuted, textAlign: "center" }}>
            <TableColumnHeaders layout={{ ...openLayout, visible: openColumns }} resize={openResize} resizeId="open-orders"
              sort={openSort} onSort={clickOpenSort} indicator={!(openSort?.col === "createdMs" && openSort.dir === "desc")}
              style={column => ({ ...th, padding: 0, textAlign: "center", cursor: column.sortable ? "pointer" : "default" })} />
          </tr></thead>
          <tbody>{views.map(({ order, optimistic, pendingStop }) => {
            const ds = displayStatus(order, optimistic);
            const variant = chipVariant(ds);
            const working = !optimistic && isWorking(order.status);
            const pausedStockProtection = working && order.type === "STOP_LIMIT" && !!order.riskEntryId &&
              !order.symbol.startsWith("PERP.") && order.held?.phase === "PAUSED" && !order.held.trail && !order.held.cancelRequested;
            const name = bareSymbol(order.symbol);
            const symbol = <td data-column="symbol" title={name} style={orderCell}>{name}</td>;
            const custody = orderCustodyLabel(order, todayMs) ??
              (order.deferredPositionPct !== undefined && !order.held?.resolvedQty && order.held?.deadlineMs
                ? `eTape-held · expires ${formatEtDateTime(order.held.deadlineMs, todayMs)} ET` : null);
            return <Fragment key={order.id}><tr style={{ textAlign: "center", borderTop: `1px solid ${palette.border}` }}>
              <OrderedColumnCells layout={openLayout}>
                <td data-column="createdMs" style={{ padding: "2px 8px" }} title={formatEtDateTime(order.createdMs)}>{formatEtDateTime(order.createdMs, todayMs)}</td>
                {symbol}
                <td data-column="side" style={{ color: order.side === "BUY" || order.side === "COVER" ? palette.up : palette.down }}>{sideLabel(order.side)}</td>
                <td data-column="qty">{order.deferredPositionPct !== undefined && !order.held?.resolvedQty
                  ? `${order.deferredPositionPct}% position` : formatExecutionQuantity(order.leavesQty > 0 ? order.leavesQty : order.qty)}</td>
                {orderPriceCells(order)}
                <td data-column="state">{pausedStockProtection ? <span className="chip chip-pending" title={order.held?.pausedReason}>Paused</span>
                  : variant ? <span className={`chip chip-${variant}`} data-chip={variant}>{STATUS_LABEL[ds]}</span>
                  : <span style={{ color: palette.textMuted }}>{STATUS_LABEL[ds]}</span>}
                  {custody && <div style={{ color: palette.textMuted, fontSize: 10 }}>{custody}</div>}
                  {order.paperWaiting && <div style={{ color: palette.warn, fontSize: 10 }}>{order.paperWaiting}</div>}
                  {order.paperAhead !== undefined && <div style={{ color: palette.textMuted, fontSize: 10 }}>{formatExecutionQuantity(order.paperAhead)} estimated shares ahead</div>}
                  {order.held?.bookPriceReason && <div style={{ color: palette.textMuted, fontSize: 10 }}>{order.held.bookPriceReason}</div>}</td>
                <td data-column="actions">{order.held?.trail && !order.held.trail.retired && !order.held.trail.triggered && ["WAITING","ARMED"].includes(order.held.phase) && <button type="button" aria-label="Edit trail" onClick={()=>{const current=stores.exec.liveOrder(order.id)??order;setTrailEdit({order:current,config:current.held!.trail!.config});}}>Edit</button>}{order.held?.trail && !order.held.trail.retired && order.held.phase==="PAUSED" && <button type="button" aria-label="Resume trail" onClick={()=>void oc.resumeHeld(order.venue,order.id)}>Resume</button>}
                  {(order.symbol.startsWith("PERP.MEXC.") || order.wholePositionProtection || order.perpetualRisk?.wholePosition) &&
                    order.held?.phase === "PAUSED" &&
                    <button type="button" aria-label={order.symbol.startsWith("PERP.MEXC.") ? "Resume held MEXC order" : "Resume held BingX order"} onClick={() => void oc.resumeHeld(order.venue, order.id)}>Resume</button>}
                  {pausedStockProtection && <div><button type="button" aria-label="Resume protection"
                    onClick={() => void oc.resumeHeld(order.venue, order.id)}>Resume</button></div>}
                  {(working || optimistic) ? <HoverButton data-testid={`cancel-${order.id}`} onClick={() => void oc.cancel(order.venue, order.id)}
                  style={{ fontSize: 10, padding: "1px 6px", border: `1px solid ${palette.border}`, background: "transparent", color: palette.text, cursor: "pointer" }}>Cancel</HoverButton> : null}</td>
              </OrderedColumnCells>
            </tr>
              {pendingStop && <tr data-testid={`account-pending-stop-${order.id}`} style={{ textAlign: "center", color: palette.textMuted }}>
                <OrderedColumnCells layout={openLayout}>
                  <td data-column="createdMs">—</td>
                  {symbol}
                  <td data-column="side" style={{ color: pendingStop.side === "COVER" ? palette.up : palette.down }}>{pendingStop.side}</td>
                  <td data-column="qty">—</td>
                  {orderPriceCells({ symbol: order.symbol, type: "STOP", stopPrice: pendingStop.price, limitPrice: 0 })}
                  <td data-column="state"><span className="chip chip-pending" data-chip="pending"
                    title="Fair-price stop activates after the entry fills reconcile">Pending fill</span></td>
                  <td data-column="actions" />
                </OrderedColumnCells>
              </tr>}
            </Fragment>;
          })}</tbody>
        </table>
      </div> : <div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
        <table ref={closedResize.tableRef} data-testid="closed-orders-table" style={{ width: "100%", minWidth: closedResize.totalWidth, tableLayout: "fixed", borderCollapse: "collapse", whiteSpace: "nowrap" }}>
          <ColumnGroup columns={closedColumns} widths={closedResize.widths} />
          <thead><tr style={{ color: palette.textMuted, textAlign: "center" }}>
            <TableColumnHeaders layout={{ ...closedLayout, visible: closedColumns }} resize={closedResize} resizeId="closed-orders"
              sort={closedSort} onSort={clickClosedSort} indicator={!(closedSort?.col === "updatedMs" && closedSort.dir === "desc")}
              style={column => ({ ...th, padding: 0, textAlign: "center", cursor: column.sortable ? "pointer" : "default" })} />
          </tr></thead>
          <tbody>{closedRows.map((order) => {
            const danger = order.status === "REJECTED" || order.status === "BLOCKED";
            const muted = order.status === "CANCELED" || order.status === "EXPIRED" || order.status === "REPLACED";
            const reason = order.rejectReason || "—";
            const custody = orderCustodyLabel(order, todayMs);
            return <tr key={order.id} style={{ textAlign: "center", borderTop: `1px solid ${palette.border}` }}>
              <OrderedColumnCells layout={closedLayout}>
                <td data-column="updatedMs" style={{ padding: "2px 8px" }} title={formatEtDateTime(order.updatedMs)}>{formatEtDateTime(order.updatedMs, todayMs)}</td>
                <td data-column="symbol" style={{ padding: "2px 8px" }}>{bareSymbol(order.symbol)}</td>
                <td data-column="side" style={{ color: order.side === "BUY" || order.side === "COVER" ? palette.up : palette.down }}>{sideLabel(order.side)}</td>
                <td data-column="qty">{order.deferredPositionPct !== undefined && !order.held?.resolvedQty
                  ? `${order.deferredPositionPct}% position` : formatExecutionQuantity(order.qty, 4)}</td>
                <td data-column="executedQty">{formatExecutionQuantity(order.executedQty, 4)}</td>
                {orderPriceCells(order)}
                <td data-column="avgFillPrice">{order.executedQty > 0 ? formatPrice(order.avgFillPrice, quoteDecimals(order.avgFillPrice)) : "—"}</td>
                <td data-column="state">{danger ? <span className="chip chip-rejected" data-chip="rejected">{STATUS_LABEL[order.status]}</span>
                  : <span style={{ color: muted ? palette.textMuted : palette.text }}>{STATUS_LABEL[order.status]}</span>}
                  {custody && <div style={{ color: palette.textMuted, fontSize: 10 }}>{custody}</div>}</td>
                <td data-column="reason" style={{ maxWidth: 180 }}><span title={order.rejectReason || undefined} style={{ display: "block", maxWidth: 180, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{reason}</span></td>
              </OrderedColumnCells>
            </tr>;
          })}</tbody>
        </table>
      </div>}
    </div>
  );
}

// ---- Stats strip (folded from AccountBarPanel) ----
// Per-venue arm chips were removed (master arm + risk-limit gate now cover
// this — TopBar's arm-chip owns the single master arm switch).

function StatsStrip({
  stores, palette, venue,
}: {
  stores: PanelProps["stores"];
  palette: ReturnType<typeof useTheme>["palette"];
  venue: string;
}): JSX.Element {
  const account = stores.exec.accounts().find((a) => a.venue === venue);
  const equity = account?.equity ?? null;
  const cash = account?.availableCash ?? null;
  const bp = account?.buyingPower ?? null;
  const dayPnl = account?.dayPnl ?? null;
  const paper = account?.paper;
  const realized = account?.realizedUnknown ? null : account?.realized ?? null;
  const stale = !paper && !!account && (account.tsMs <= 0 || Date.now() - account.tsMs > 5000);
  const unrealized = stores.exec.positions()
    .filter((p) => p.venue === venue && p.qty !== 0)
    .reduce((sum, p) => sum + displayUnrealized(stores.quote.get(p.symbol), p.avgPrice, p.qty, p.unrealizedPnl), 0);

  // Equity/Buying Power read as "settled" values: freeze them at their last
  // flat (no open position) snapshot while a position is open for this venue,
  // and resume live updates once the venue goes flat again. Cash, Day P&L,
  // Unrealized (quote-derived), and Realized stay live always — this freeze is
  // scoped to Equity/BP only.
  const positionOpen = stores.exec.positions().some((p) => p.venue === venue && p.qty !== 0);

  // Held pairs are keyed by venue (not a bare pair of refs) because StatsStrip
  // is a single long-lived instance shared across every venue in the <select>
  // — a reset-on-venue-change ref would lose venue A's held snapshot for good
  // the moment the trader glances at venue B and back, even though A's
  // position (and its freeze) never closed. A venue-keyed map survives that
  // round trip: each venue keeps its own last-flat snapshot independently, and
  // switching venues never reads or writes another venue's entry.
  const heldRef = useRef<Map<string, { equity: number; bp: number }>>(new Map());
  if (!positionOpen && equity !== null && bp !== null) {
    heldRef.current.set(venue, { equity, bp });
  }
  const held = heldRef.current.get(venue);
  const displayEquity = positionOpen ? held?.equity ?? equity : equity;
  const displayBp = positionOpen ? held?.bp ?? bp : bp;
  const perpetual = account?.currency === "USDT" || account?.currency === "VST";
  const estimatedPnL = (perpetual || !!paper) && account?.dayPnlProvisional;
  const value = (amount: number | null) => perpetual && amount !== null ? `${amount.toFixed(2)} ${account.currency}` : money(amount);

  const cell = (label: string, testid: string, value: string, tone?: number, labelTitle?: string) => (
    <div style={{ display: "flex", flexDirection: "column", padding: "2px 10px" }}>
      <span title={labelTitle} style={{ fontSize: 10, color: palette.textMuted, whiteSpace: labelTitle ? "nowrap" : undefined }}>{label}</span>
      <span data-testid={testid} className="mono" style={{ fontSize: 13, whiteSpace: "nowrap", color: tone === undefined ? palette.text : tone >= 0 ? palette.up : palette.down }}>{value}</span>
    </div>
  );

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4, padding: "4px 8px", background: palette.surface, borderBottom: `1px solid ${palette.border}` }}>
      {cell("Equity", "acct-equity", value(perpetual || paper ? equity : displayEquity))}
      {cell(perpetual ? "Available margin" : "Cash", "acct-cash", value(cash))}
      {cell(perpetual ? "Margin used" : "Buying Power", "acct-bp", value(perpetual ? account.marginUsed ?? 0 : displayBp))}
      {cell(perpetual ? "Since-start P&L" : "Day P&L", "acct-daypnl", value(estimatedPnL ? null : dayPnl), dayPnl ?? 0)}
      {cell("Unrealized", "acct-unrealized", value(paper?.unrealized ?? unrealized), paper?.unrealized ?? unrealized)}
      {cell("Realized", "acct-realized", value(!paper && estimatedPnL ? null : realized), realized ?? 0)}
      {paper?.valuation && <span style={{ color: palette.warn, fontSize: 10 }}>{paper.valuation === "storage-error" ? "Simulator storage unavailable" : paper.valuation === "stale" ? "Stale valuation" : "Incomplete valuation"}</span>}
      {stale && account && <span data-testid="acct-stale" style={{ fontSize: 10, color: palette.warn }} title={`Last account update ${formatEtDateTime(account.tsMs)}`}>Stale · {formatEtDateTime(account.tsMs)}</span>}
      <div style={{ flex: 1 }} />
    </div>
  );
}

// ---- Positions table (folded from PositionsPanel, now sortable via T16) ----

function PositionsTable({
  stores, commands, oc, palette, config, onConfigChange, venue, extBufferPct, onOpenSymbol, availableWidth, showEntryValue, layout,
}: {
  stores: PanelProps["stores"];
  commands: PanelProps["commands"];
  oc: ReturnType<typeof useOrderCommands>;
  palette: ReturnType<typeof useTheme>["palette"];
  config: PanelProps["config"];
  onConfigChange: PanelProps["onConfigChange"];
  venue: string;
  extBufferPct: number;
  onOpenSymbol: (symbol: string) => void;
  availableWidth: number;
  showEntryValue: boolean;
  layout: ColumnLayout;
}): JSX.Element {
  const toast = useToasts();
  const rows0 = stores.exec.positions().filter((p) => p.venue === venue && p.qty !== 0); // venue-scoped; NET (venue===null) rows drop out
  const status = stores.exec.status();
  const sort = readPositionSort(config.settings, showEntryValue);
  const [selectedPosition, setSelectedPosition] = useState<string | null>(null);
  const [hoveredPosition, setHoveredPosition] = useState<string | null>(null);
  const columns = layout.visible;
  const resize = useTableWidths(layout, availableWidth);
  const masterArmed = !!status?.masterArmed;

  const rows = useMemo(() => sortRows(rows0, sort, {
    ...SORT_ACCESSORS,
    unrealizedPnl: (r: PositionRow) => {
      const quote = stores.quote.get(r.symbol);
      return displayUnrealized(quote, r.avgPrice, r.qty, r.unrealizedPnl);
    },
  }), [rows0, sort]);
  const openCount = rows0.length;

  const clickSort = (col: string) => onConfigChange({ posSort: toggleSort(sort, col) });

  const flatten = (row: PositionRow) => {
    if (row.venue === null) return; // net rows have no single venue to route to (button is hidden anyway)
    const venue = row.venue;        // narrowed to VenueID
    if (row.symbol.startsWith("PERP.")) {
      const side = row.qty > 0 ? "SELL" : "COVER";
      void oc.submit({ venue, symbol: row.symbol, side, type: "MARKET", tif: "IOC", session: "AUTO",
        qty: Math.abs(row.qty), limitPrice: 0, stopPrice: 0, perpetual: { leverage: row.leverage ?? 1 } },
      `Close ${Math.abs(row.qty)} ${row.symbol.startsWith("PERP.BINGX.") || row.symbol.startsWith("PERP.BINANCE-DEMO.") ? "lots" : "contracts"}`);
      return;
    }
    const quote = stores.quote.get(row.symbol);
    if (!quote) { toast.push({ level: "danger", text: `No quote to price the close for ${bareSymbol(row.symbol)}.` }); return; }
    const long = row.qty > 0;
    const t: PlaceOrderTemplate = {
      kind: "place", id: "flatten", label: "Flatten", side: long ? "SELL" : "COVER",
      type: "MARKET", tif: "DAY", priceSource: long ? "Bid" : "Ask", priceOffset: 0,
      sizing: { mode: "PositionFraction", pct: 100 },
    };
    const r = resolvePlaceTemplate(t, { venue, symbol: row.symbol, quote, buyingPower: 0, availableCash: 0, positionQty: row.qty, nowMs: Date.now(), extHoursMarketBufferPct: extBufferPct });
    if (!r.preCheck.ok) { toast.push({ level: "danger", text: r.preCheck.errors.join(" ") }); return; }
    void oc.submit(r.args, r.flash);
  };

  const th = { padding: "2px 8px", position: "sticky" as const, top: 0, background: palette.surface };
  void commands; // oc already wraps commands; kept in signature for parity/legibility

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", background: palette.bg, color: palette.text, fontSize: 12 }}>
      <div style={{ padding: "4px 8px", color: palette.textMuted, borderBottom: `1px solid ${palette.border}` }}>
        {openCount} open position{openCount === 1 ? "" : "s"}
      </div>
      <div style={{ flex: 1, overflow: "auto" }}>
        <table ref={resize.tableRef} style={{ width: "100%", minWidth: resize.totalWidth, tableLayout: "fixed", borderCollapse: "collapse", whiteSpace: "nowrap" }}>
          <ColumnGroup columns={columns} widths={resize.widths} />
          <thead>
            <tr style={{ color: palette.textMuted, textAlign: "center" }}>
              <TableColumnHeaders layout={layout} resize={resize} resizeId="positions" highlightSort={false} sort={sort} onSort={clickSort}
                style={column => ({ ...th, padding: 0, textAlign: "center", cursor: column.sortable ? "pointer" : "default" })} />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const net = r.venue === null;
              const positionKey = `${r.venue ?? "NET"}:${r.symbol}`;
              const selected = positionKey === selectedPosition;
              return (
                <tr key={positionKey} data-testid={net ? "pos-net" : `pos-row-${r.venue}-${r.symbol}`} aria-selected={selected}
                  onClick={() => setSelectedPosition(positionKey)}
                  onDoubleClick={() => onOpenSymbol(r.symbol)}
                  onMouseEnter={() => setHoveredPosition(positionKey)}
                  onMouseLeave={() => setHoveredPosition((key) => key === positionKey ? null : key)}
                  style={{ cursor: "pointer", textAlign: "center", userSelect: "none", borderTop: `1px solid ${palette.border}`, fontWeight: net ? 700 : 400,
                    background: selected ? "rgba(154,106,27,.16)" : hoveredPosition === positionKey ? "rgba(154,106,27,.06)" : "transparent",
                    boxShadow: selected ? `inset 0 0 0 1px ${palette.accent}` : "none", transition: "background 120ms ease" }}>
                  <OrderedColumnCells layout={layout}>
                    <td data-column="symbol" style={{ padding: "2px 8px" }} title={r.leverage ? `${r.leverage}× isolated · ${r.marginUsed?.toFixed(2) ?? "—"} USDT margin · Stop ${r.protectionPrice ?? "—"}` : undefined}>{bareSymbol(r.symbol)}</td>
                    <td data-column="qty" style={{ color: r.qty >= 0 ? palette.up : palette.down }}>{formatExecutionQuantity(r.qty)}{r.leverage ? ` cont · ${r.leverage}×` : ""}</td>
                    <td data-column="avgPrice">{formatPrice(r.avgPrice, quoteDecimals(r.avgPrice, 2))}</td>
                    {showEntryValue && <td data-column="entryValue" style={{ textAlign: "right", padding: "2px 8px" }}>{formatEntryValue(r.avgPrice, r.qty)}</td>}
                    {(() => {
                      const quote = stores.quote.get(r.symbol);
                      const dUnrealized = displayUnrealized(quote, r.avgPrice, r.qty, r.unrealizedPnl);
                      return <td data-column="unrealizedPnl" style={{ color: dUnrealized >= 0 ? palette.up : palette.down }}>{formatPrice(dUnrealized, 2)}</td>;
                    })()}
                    <td data-column="openedMs" style={{ textAlign: "left" }}>{r.openedMs > 0 ? formatEtDateTime(r.openedMs) : "—"}</td>
                    <td data-column="flatten">{net ? null : (
                      <HoverButton data-testid={`flatten-${r.venue}-${r.symbol}`} data-armed={masterArmed}
                        title={masterArmed ? "Flatten position" : "Master disarmed — flatten still allowed (exposure-reducing)"}
                        onClick={(e) => { e.stopPropagation(); flatten(r); }} onDoubleClick={(e) => e.stopPropagation()}
                        style={{ fontSize: 10, padding: "1px 6px", border: `1px solid ${palette.border}`, background: "transparent", color: palette.text, cursor: "pointer" }}>Flatten</HoverButton>
                    )}</td>
                  </OrderedColumnCells>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const FILLS_DEFAULT_SORT: SortState = { col:"time", dir:"desc" };
const FILLS_COLUMNS: TableColumn[] = [
  { col:"symbol", required: true, label:"Symbol", defaultWidth:84, minWidth:68 }, { col:"side", label:"Side", defaultWidth:56, minWidth:48 }, { col:"qty", label:"Qty", defaultWidth:56, minWidth:48 },
  { col:"price", label:"Price", defaultWidth:72, minWidth:60 }, { col:"diff", label:"Diff", defaultWidth:84, minWidth:68 },
  { col:"time", label:"Time", defaultWidth:84, minWidth:68 }, { col:"orderId", label:"Order ID", defaultWidth:140, minWidth:100 },
];

const PAPER_FILLS_COLUMNS: TableColumn[] = [
  ...FILLS_COLUMNS, { col: "paper", label: "Execution", defaultWidth: 160, minWidth: 115, sortable: false },
];

function fillDiff(f: Fill): number | null {
  if (f.entryPrice === undefined) return null;
  return f.side === "BUY" || f.side === "COVER" ? f.entryPrice - f.price : f.price - f.entryPrice;
}

const FILLS_SORT_ACCESSORS: Record<string, (f:Fill) => number|string|null> = {
  symbol:(f) => bareSymbol(f.symbol), side:(f) => f.side, qty:(f) => f.qty,
  price:(f) => f.price, diff:fillDiff, time:(f) => f.tsMs, orderId:(f) => f.orderId,
};

function fillDiffCell({ fill, palette, style }: {
  fill: Fill; palette: ReturnType<typeof useTheme>["palette"]; style: React.CSSProperties;
}): JSX.Element {
  const diff = fillDiff(fill);
  if (diff === null || fill.entryPrice === undefined) return <td data-column="diff" style={style}>—</td>;
  const decimals = quoteDecimals(Math.abs(diff), 2);
  const entryDecimals = fill.symbol.startsWith("PERP.") ? marketPriceDecimals(fill.symbol, fill.entryPrice) : quoteDecimals(fill.entryPrice, 2);
  const magnitude = formatPrice(Math.abs(diff), diff !== 0 && fill.symbol.startsWith("PERP.")
    ? Math.max(decimals, entryDecimals, marketPriceDecimals(fill.symbol, fill.price))
    : decimals);
  const sign = Number(magnitude) === 0 ? "" : diff > 0 ? "+" : "−";
  const color = sign === "+" ? palette.up : sign === "−" ? palette.down : undefined;
  return <td data-column="diff" style={{ ...style, color }}
    title={`Average entry price: ${formatPrice(fill.entryPrice, entryDecimals)}`}>{sign}{magnitude}</td>;
}

function readFillsSort(settings:Record<string, unknown>):SortState {
  const raw = settings.fillsSort as { col?:unknown; dir?:unknown } | undefined;
  return raw && typeof raw.col === "string" && (raw.dir === "asc" || raw.dir === "desc") ? { col:raw.col, dir:raw.dir } : FILLS_DEFAULT_SORT;
}

function FillsTable({ stores, palette, venue, cycleStartMs, config, onConfigChange, availableWidth, history, layout }: {
  stores: PanelProps["stores"]; palette: ReturnType<typeof useTheme>["palette"];
  venue: string; cycleStartMs:number; config:PanelProps["config"]; onConfigChange:PanelProps["onConfigChange"];
  availableWidth: number;
  history?: Fill[];
  layout: ColumnLayout;
}): JSX.Element {
  const sort = readFillsSort(config.settings);
  const sourceRows = history ?? stores.fills.forVenue(venue, cycleStartMs);
  const paper = history !== undefined;
  const columns = layout.visible;
  const resize = useTableWidths(layout, availableWidth);
  const fills = sortRows(sourceRows, sort, FILLS_SORT_ACCESSORS);
  const cell = { textAlign:"center" as const, padding:"2px 8px" };
  const clickSort = (col: string) => onConfigChange({ fillsSort: toggleSort(sort, col) });
  return <div data-testid="fills-table" style={{ overflow:"auto", flex:1, fontSize:12 }}>
    <table ref={resize.tableRef} style={{ width:"100%", minWidth:resize.totalWidth, tableLayout:"fixed", borderCollapse:"collapse", whiteSpace:"nowrap" }}><ColumnGroup columns={columns} widths={resize.widths} /><thead><tr style={{ color:palette.textMuted, background:palette.surface }}>
      <TableColumnHeaders layout={layout} resize={resize} resizeId="fills" sort={sort} onSort={clickSort}
        style={() => ({ ...cell, padding: 0, cursor: "pointer" })} />
    </tr></thead><tbody>{fills.map((f, n) => <tr key={f.paper?.id ?? `${f.orderId}-${f.tsMs}-${n}`} style={{ borderTop:`1px solid ${palette.border}` }}>
      <OrderedColumnCells layout={layout}>
        <td data-column="symbol" style={cell}>{bareSymbol(f.symbol)}</td><td data-column="side" style={cell}>{sideLabel(f.side)}</td>
        <td data-column="qty" style={cell}>{formatExecutionQuantity(f.qty, 4)}</td><td data-column="price" style={cell}>{formatPrice(f.price, quoteDecimals(f.price, 2))}</td>
        {fillDiffCell({ fill: f, palette, style: cell })}
        <td data-column="time" style={cell}>{paper ? formatEtDateTime(f.tsMs, Date.now()) : formatClock(f.tsMs)}</td><td data-column="orderId" style={cell}>{f.orderId}</td>
        {paper && <td data-column="paper" style={cell} title={f.paper?.priceSource}>{paperFillLabel(f)}</td>}
      </OrderedColumnCells>
    </tr>)}</tbody></table>
  </div>;
}

type Tab = "positions" | "history" | "fills";

function paperFillLabel(fill: Fill): string {
  const paper = fill.paper;
  if (!paper) return "Legacy fill";
  if (paper.reason === "forced-reset") return "Forced reset";
  if (paper.reason === "reset-book") return "Reset · Level 2";
  if (paper.reason === "tape") return "Time & Sales";
  return paper.model === "book+tape" ? "Level 2 · Realistic" : "Level 2";
}

function PaperHistory({ venue, period, fillsOnly, commands, stores, palette, config, onConfigChange, availableWidth, showEntryValue, fillsLayout, tradesLayout }: {
  venue: string;
  period: string;
  fillsOnly: boolean;
  commands: PanelProps["commands"];
  stores: PanelProps["stores"];
  palette: ReturnType<typeof useTheme>["palette"];
  config: PanelProps["config"];
  onConfigChange: PanelProps["onConfigChange"];
  availableWidth: number;
  showEntryValue: boolean;
  fillsLayout: ColumnLayout;
  tradesLayout: ColumnLayout;
}): JSX.Element {
  const [page, setPage] = useState<PaperHistoryResult>();
  const [request, setRequest] = useState(0);
  const [before, setBefore] = useState(0);
  const [loading, setLoading] = useState(true);
  const fills = fillsOnly;
  useEffect(() => {
    let live = true;
    void commands.sendQuery("QueryPaperHistory", { venue, period, before, fills })
      .then((raw) => {
        if (!live) return;
        const result = raw as PaperHistoryResult;
        setPage((previous) => before && previous && !result.error ? {
          ...result,
          trades: [...previous.trades, ...result.trades],
          fills: [...previous.fills, ...result.fills],
        } : result);
      })
      .catch(() => { if (live) setPage({ trades: [], fills: [], error: "Could not load simulator history" }); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [commands, venue, period, before, fills, request]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = stores.fills.onNewFill((fill) => {
      if (fill.venue !== venue || fill.paper?.period !== period || timer !== undefined) return;
      timer = setTimeout(() => { timer = undefined; setBefore(0); setRequest((n) => n + 1); }, 150);
    });
    return () => { off(); clearTimeout(timer); };
  }, [stores.fills, venue, period]);
  return <>
    {page?.error && <span role="alert">{page.error}</span>}
    {loading && !page && <span role="status">Loading simulator history…</span>}
    {fills
      ? <FillsTable stores={stores} palette={palette} venue={venue} cycleStartMs={0} config={config}
        onConfigChange={onConfigChange} availableWidth={availableWidth} history={page?.fills ?? []} layout={fillsLayout} />
      : <TradeHistoryTable stores={stores} palette={palette} venue={venue} config={config}
        onConfigChange={onConfigChange} availableWidth={availableWidth} history={page?.trades ?? []} layout={tradesLayout} showEntryValue={showEntryValue} />}
    {!!page?.before && <button type="button" disabled={loading} onClick={() => { setLoading(true); setBefore(page.before!); }}>Load older</button>}
  </>;
}

export function AccountPanel({ config: initialConfig, stores, commands, onConfigChange: persistSettings, linkGroups, group: groupProp, width, height }: PanelProps): JSX.Element {
  const { settings, patch: onConfigChange, save } = usePanelTableSettings(initialConfig.settings, persistSettings);
  const config = { ...initialConfig, settings };
  const { palette } = useTheme();
  const toast = useToasts();
  const oc = useOrderCommands(commands, stores.exec, toast);
  useSyncExternalStore((cb) => stores.exec.subscribe(cb), () => stores.exec.getSnapshot());
  useSyncExternalStore((cb) => stores.fills.subscribe(cb), () => stores.fills.getRev());
  // Force re-render on quote updates so live Unrl P&L refreshes.
  useSyncExternalStore((cb) => stores.quote.subscribe(cb), () => stores.quote.getRev());
  const group = groupProp === undefined ? config.group : groupProp;
  const openPositionSymbol = (symbol: string) => linkGroups.focus(group ?? "green", symbol);
  const { market, venue, venues, selectVenue, placeholder } = useVenueSelection(group, linkGroups, stores, true);
  const cryptoMode = market !== undefined && market !== "stocks";
  useAccountDemand(commands, config.id, group === null ? "" : venue);
  const status = stores.exec.status();
  const venueStatus = status?.venues.find((v) => v.venue === venue);
  const { config: orderConfig } = useOrderConfig();
  const extBufferPct = orderConfig.extHoursMarketBufferPct ?? 1;
  // Portaled into PanelFrame's ledger-header actions slot, beside the close
  // button (see headerSlot.ts's PanelHeaderActionsSlotContext). undefined (no
  // frame above, e.g. a body-level test) falls back to rendering inline; null
  // (frame present, slot div not yet mounted) renders nothing for that tick.
  const actionsSlot = useContext(PanelHeaderActionsSlotContext);
  const [exportOpen, setExportOpen] = useState(false);
  const exportBtnRef = useRef<HTMLButtonElement | null>(null);
  const venueSelect = (
    <select data-testid="acct-venue" aria-label="Execution Venue" className="ctl mono venue-selector" value={venue} title={venue || undefined} disabled={group === null} onChange={(e) => selectVenue(e.target.value)}
      style={{ padding: "2px 9px", margin: "1px 0" }}>
      <option value="" disabled>{placeholder}</option>
      {venues.map((v) => <option key={v} value={v}>{v}</option>)}
    </select>
  );
  const previousVenue = linkGroups.previousVenueFor(group);
  const oldOrders = previousVenue && previousVenue !== venue ? stores.exec.orders().filter((o) => o.order.venue === previousVenue && (o.optimistic || isWorking(o.order.status))).length : 0;
  const headerActions = (
    <div style={{ display: "flex", gap: 6, alignItems: "center", minWidth: 0 }}>
      {group !== null && <div role="group" aria-label="Account market" className="account-market-switch">
        <button type="button" className="ctl" aria-pressed={!cryptoMode}
          onClick={() => linkGroups.focusMarket(group, "stocks")}>Stocks</button>
        <button type="button" className="ctl" aria-pressed={cryptoMode} onClick={() => {
          if (cryptoMode) return;
          const remembered = linkGroups.lastCryptoFor(group);
          const configured = remembered && status?.venues.some(v => cryptoBrokerExchange(v.broker) === remembered);
          linkGroups.focusMarket(group, configured ? remembered : "crypto");
        }}>Crypto</button>
      </div>}
      {venueSelect}
      <VenueEnvironmentBadge environment={venueEnvironment(venueStatus)} />
    </div>
  );

  const [ordersHeight, setOrdersHeight] = useState<number>(() => {
    const raw = config.settings.ordersHeight;
    return typeof raw === "number" && raw >= 80 ? raw : 200;
  });
  const [activeTab, setActiveTab] = useState<Tab>(() => config.settings.tab === "history" || config.settings.tab === "fills" ? config.settings.tab : "positions");
  const selectedAccount = stores.exec.accounts().find((a) => a.venue === venue);
  const paperPeriod = selectedAccount?.paper?.period;
  const openLayout = tableColumnLayout(settings, save, {
    id: "openOrders", label: "Open Orders", columns: ORDERS_COLUMNS, legacy: { widths: settings.openOrdersColumnWidths },
  });
  const closedLayout = tableColumnLayout(settings, save, {
    id: "closedOrders", label: "Closed Orders", columns: CLOSED_COLUMNS, legacy: { widths: settings.closedOrdersColumnWidths },
  });
  const positionsLayout = tableColumnLayout(settings, save, {
    id: "positions", label: "Positions", columns: COLUMNS, available: cryptoMode ? CRYPTO_POSITION_COLUMNS : COLUMNS,
    legacy: { widths: settings.posColumnWidths },
  });
  const tradesLayout = tradeHistoryColumnLayout(settings, save, !cryptoMode);
  const fillsLayout = tableColumnLayout(settings, save, {
    id: "fills", label: "Fills", columns: PAPER_FILLS_COLUMNS, available: paperPeriod ? PAPER_FILLS_COLUMNS : FILLS_COLUMNS,
    legacy: { widths: settings.fillsColumnWidths },
  });
  const withSort = (layout: ColumnLayout, sort: SortState, defaultSort: SortState, key: string): ColumnSettingsTable => ({
    ...layout, sort, restoreSort: sort?.col !== defaultSort?.col || sort?.dir !== defaultSort?.dir
      ? () => onConfigChange({ [key]: defaultSort }) : undefined,
  });
  const tables = [
    withSort(openLayout, readOrdersSort(settings), ORDERS_DEFAULT_SORT, "ordersSort"),
    withSort(closedLayout, readClosedSort(settings), CLOSED_DEFAULT_SORT, "closedOrdersSort"),
    withSort(positionsLayout, readPositionSort(settings, !cryptoMode), DEFAULT_SORT, "posSort"),
    withSort(tradesLayout, readTradeSort(settings, !cryptoMode), DEFAULT_TRADE_SORT, "tradesSort"),
    withSort(fillsLayout, readFillsSort(settings), FILLS_DEFAULT_SORT, "fillsSort"),
  ];
  const accountCycleStart = selectedAccount?.cycleStartMs ?? 0;
  const [fillCycleStart, setFillCycleStart] = useState(accountCycleStart);
  useEffect(() => {
    if (!venue || paperPeriod) {
      setFillCycleStart(0);
      return;
    }
    let live = true;
    void commands.sendQuery("QueryCycleFills", { venue }).then((raw) => {
      if (!live) return;
      const r = raw as { cycleStartMs?:number; fills?:Fill[] };
      stores.fills.ingest(r.fills ?? []);
      setFillCycleStart(r.cycleStartMs ?? accountCycleStart);
    }).catch(() => { /* reconnect settles the next cycle query */ });
    return () => { live = false; };
  }, [venue, accountCycleStart, commands, stores.fills, paperPeriod]);

  // Pinned per the reference implementation (task brief): `finalHeight` is a
  // plain closure-captured variable, not React state, so `onUp` always reads
  // the LATEST drag value regardless of React's state-update batching timing.
  // Reading `ordersHeight` (the state var) inside `onUp` instead would close
  // over the value from mousedown-time, not the live value — a stale-closure
  // bug. Persisting once on mouseup (not on every mousemove) is the debounce.
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = ordersHeight;
    let finalHeight = startHeight;
    const onMove = (ev: MouseEvent) => {
      finalHeight = Math.max(80, Math.min(height - 120, startHeight + (ev.clientY - startY)));
      setOrdersHeight(finalHeight);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      onConfigChange({ ordersHeight: finalHeight });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const selectTab = (t: Tab) => { setActiveTab(t); onConfigChange({ tab: t }); };

  const positionsCount = stores.exec.positions().filter((p) => p.venue === venue && p.qty !== 0).length;

  const tabBtn = (label: string, active: boolean, onClick: () => void) => (
    <button onClick={onClick} style={{
      fontSize: 12, padding: "4px 10px", background: "transparent", border: "none",
      borderBottom: active ? `2px solid ${palette.accent}` : "2px solid transparent",
      color: active ? palette.text : palette.textMuted, cursor: "pointer",
    }}>{label}</button>
  );

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", background: palette.bg, color: palette.text, fontFamily: "inherit" }}>
      <TableSettingsGear name="Account" tables={tables} initialTable={activeTab === "history" ? "tradeHistory" : activeTab} />
      {actionsSlot === undefined ? headerActions : actionsSlot ? createPortal(headerActions, actionsSlot) : null}
      {oldOrders > 0 && <div data-testid="venue-switch-warning" style={{ padding: "3px 8px", color: palette.warn, fontSize: 11 }}>Working orders remain on {previousVenue} ({oldOrders}).</div>}
      <StatsStrip stores={stores} palette={palette} venue={venue} />
      {(selectedAccount?.paper?.restored ?? []).filter((symbol) => {
        const qty = stores.exec.positions().find((position) => position.venue === venue && position.symbol === symbol)?.qty ?? 0;
        if (qty === 0) return false;
        const covered = stores.exec.orders().reduce((sum, { order, optimistic }) =>
          !optimistic && order.venue === venue && order.symbol === symbol && isWorking(order.status) &&
          order.side === (qty > 0 ? "SELL" : "COVER") && ["STOP", "STOP_LIMIT", "TRAILING_STOP"].includes(order.type) &&
          (!order.held || order.held.phase === "ARMED") ? sum + order.leavesQty : sum, 0);
        return covered + 1e-9 < Math.abs(qty);
      }).filter((symbol) => !(venueStatus?.protectionWarnings ?? []).some((warning) => warning.symbol === symbol)).map((symbol) =>
        <div key={symbol} role="alert" style={{ padding: "4px 8px", fontSize: 11, color: palette.warn }}>
          {bareSymbol(symbol)} · Position restored after restart. Review protection.
        </div>)}
      {(venueStatus?.protectionWarnings ?? []).map((warning) => <div key={warning.symbol} role="alert" data-testid="account-protection-warning"
        style={{ padding:"4px 8px", fontSize:11, color:palette.warn, borderBottom:`1px solid ${palette.border}` }}>
        {bareSymbol(warning.symbol)} · {warning.state === "open" && venueStatus?.positionDataReady
          ? `${formatExecutionQuantity(warning.qty)} ${warning.symbol.startsWith("PERP.MEXC.") ? "contracts open" : "shares open"}`
          : warning.state === "unverified" ? "Position unverified; retrying automatically" : "Checking broker positions"} · {warning.reason}
      </div>)}
      <OrdersTable stores={stores} oc={oc} palette={palette} config={config} onConfigChange={onConfigChange} venue={venue} height={ordersHeight} availableWidth={width} openLayout={openLayout} closedLayout={closedLayout} />
      <div data-testid="orders-resize-handle" onMouseDown={startResize}
        style={{ height: 4, cursor: "row-resize", background: palette.border, flexShrink: 0 }} />
      <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", alignItems: "center", borderBottom: `1px solid ${palette.border}`, background: palette.surface }}>
          {tabBtn(`Positions (${venue && !venueStatus?.positionDataReady ? "?" : positionsCount})`, activeTab === "positions", () => selectTab("positions"))}
          {tabBtn("Trade History", activeTab === "history", () => selectTab("history"))}
          {tabBtn("Fills", activeTab === "fills", () => selectTab("fills"))}
          <div style={{ flex: 1 }} />
          {activeTab === "history" && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "0 8px" }}>
              <HoverButton ref={exportBtnRef} data-testid="acct-export" className="ctl mono" aria-haspopup="menu" aria-expanded={exportOpen}
                onClick={() => setExportOpen((v) => !v)} style={{ background: "transparent" }}>
                Export
              </HoverButton>
              {exportOpen && (
                <ExportTradesPopover key={JSON.stringify([venue, paperPeriod])} exec={stores.exec} palette={palette} anchor={exportBtnRef.current} venue={venue} period={paperPeriod} commands={commands} toast={toast}
                  onClose={() => setExportOpen(false)} />
              )}
            </div>
          )}
        </div>
        {activeTab === "positions" ? <PositionsTable stores={stores} commands={commands} oc={oc} palette={palette} config={config} onConfigChange={onConfigChange} venue={venue} extBufferPct={extBufferPct} onOpenSymbol={openPositionSymbol} availableWidth={width} layout={positionsLayout} showEntryValue={!cryptoMode} />
          : paperPeriod ? <PaperHistory key={`${venue}:${activeTab}:${paperPeriod}`}
            venue={venue} period={paperPeriod} fillsOnly={activeTab === "fills"}
            commands={commands} stores={stores} palette={palette} config={config} onConfigChange={onConfigChange} availableWidth={width} showEntryValue={!cryptoMode} fillsLayout={fillsLayout} tradesLayout={tradesLayout} />
          : activeTab === "history" ? <TradeHistoryTable stores={stores} palette={palette} config={config} onConfigChange={onConfigChange} venue={venue} availableWidth={width} showEntryValue={!cryptoMode} layout={tradesLayout} />
          : <FillsTable stores={stores} palette={palette} venue={venue} cycleStartMs={fillCycleStart} config={config} onConfigChange={onConfigChange} availableWidth={width} layout={fillsLayout} />}
      </div>
    </div>
  );
}
