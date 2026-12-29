import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { createChart, CandlestickSeries } from "lightweight-charts";
import { installOrderCrosshair } from "../../src/render/chart/orderCrosshair";
import { ChartOrderMarkers } from "../../src/chrome/panels/tv/ChartOrderMarkers";
import { ChartConditionalOrderEntry } from "../../src/chrome/panels/tv/ChartConditionalOrderEntry";
import { BarCloseTimer } from "../../src/chrome/panels/tv/BarCloseTimer";
import { OrderConfigProvider, useOrderConfig } from "../../src/chrome/exec/useOrderConfig";
import { ThemeProvider, useTheme } from "../../src/chrome/ThemeProvider";
import { ChartPreferencesProvider } from "../../src/chrome/ChartPreferencesProvider";
import { initiateChartRiskEntry } from "../../src/chrome/exec/actionTemplate";
import { useHotkeys } from "../../src/chrome/exec/useHotkeys";
import { getTvChrome } from "../../src/render/chart/tvTheme";
import { ToastProvider } from "../../src/chrome/Toast";
import { PanelFrame } from "../../src/chrome/PanelFrame";
import { makeStores } from "../../src/data/registry";
import { LinkGroups } from "../../src/chrome/linkGroups";
import { Scheduler } from "../../src/render/Scheduler";
import { browserRaf } from "../../src/render/surface";
import "../../src/global.css";

// This harness never creates a socket, broker adapter, or engine connection.
const mexcLive = location.search.startsWith("?mexc-live");
const bingxVenue = ["bingx-vst", "bingx-live"].find(venue => location.search === `?${venue}`);
const autoLeverage = !!bingxVenue || mexcLive || location.search.startsWith("?auto-leverage");
const executionVenue = bingxVenue ?? (mexcLive ? "mexc-live" : "sim");
const live = mexcLive || bingxVenue === "bingx-live";
const chartSymbol = bingxVenue ? "PERP.BINGX.BTC-USDT" : autoLeverage ? "PERP.MEXC.BTC_USDT" : "US.AAPL";
const stores = makeStores();
const linkGroups = new LinkGroups({ post() {}, onMessage() { return () => {}; }, close() {} }, () => {}, () => stores.exec.status());
stores.exec.apply({ kind: "snapshot", topic: "exec.status", payload: {
  masterArmed: true, global: { maxDayLoss: 0, maxSymbolPositionValue: 0, maxSymbolPositionShares: 0 },
  venues: [{ venue: executionVenue, broker: bingxVenue ?? (mexcLive ? "mexc" : autoLeverage ? "mexc-sim" : "sim"), env: live ? "live" : "paper", connected: true, reconcilePending: false, note: "",
    lastReconcileMs: null, heldStopLimitAcknowledged: true, positionDataReady: true,
    gate: { maxOrderValue: 10000, maxPositionValue: 10000, maxPositionShares: 100, maxOpenOrders: 10 } }],
} });
linkGroups.focus("green", chartSymbol);
linkGroups.focusVenue("green", executionVenue);
stores.exec.apply({ kind: "snapshot", topic: "exec.account", key: executionVenue, payload: {
  venue: executionVenue, equity: 10000, buyingPower: 10000, availableCash: autoLeverage ? 300 : 10000, sodEquity: 10000,
  realized: 0, dayPnl: 0, leverage: 1, tsMs: Date.now(), cycleStartMs: 0, cycleRealized: 0,
  currency: bingxVenue === "bingx-vst" ? "VST" : "USDT",
} });
if (autoLeverage) stores.quote.apply({ kind: "snapshot", topic: "md.quote", payload: {
  symbol: chartSymbol, mark: 4.51, bid: 4.50, ask: 4.52, last: 4.51, ts: new Date().toISOString(),
  contract: {
    base: "BTC", settlement: "USDT", multiplier: "1", priceTick: "0.01", quantityStep: 1, minimum: 1, maximum: 1000,
    minLeverage: 1, maxLeverage: 10, takerFee: "0.001", tradingEnabled: true,
    riskTiers: [{ maxContracts: 1000, maxLeverage: 10, maintenance: 0.005, liquidationFee: 0.001 }],
  },
} });
const riskTemplate = { kind: "risk", id: "risk", label: "Chart Risk Entry", mode: "Dollar", value: 100, auto: { leverageCap: 10 },
  buyCushion: { value: 0, unit: "$" }, sellCushion: { value: 0, unit: "$" } };
const dailyCandleRisk = location.search === "?candle-risk-daily";
const candleRisk = dailyCandleRisk || location.search === "?candle-risk";
const immediateRisk = location.search === "?immediate-risk";
const stockRisk = { ...riskTemplate, auto: undefined };
const candlePresets = candleRisk ? [
  { ...stockRisk, id: "candle-long", hotkey: "Alt+Shift+U", candle: { side: "BUY" } },
  { ...stockRisk, id: "candle-short", hotkey: "Alt+Shift+Y", candle: { side: "SHORT", protectionTicks: 3 } },
] : [];
const immediatePreset = { ...stockRisk, id: "immediate", hotkey: "Alt+Shift+U",
  immediate: { direction: "AUTO", selection: "price", cancelAfterMs: 2000 },
  buyCushion: { value: .03, unit: "$" }, sellCushion: { value: .02, unit: "$" } };
const config = { activeVenue: executionVenue, templates: [{ kind: "place", id: "stop", label: "Stop", side: "BUY", type: "STOP_LIMIT",
  tif: "DAY", session: "EXTENDED", priceSource: "Last", priceOffset: 0, limitCushion: 0.05, limitCushionUnit: "$",
  chartBinding: "Shift", sizing: { mode: "Shares", shares: 1 } }, riskTemplate, ...candlePresets,
  ...(immediateRisk ? [immediatePreset, { ...immediatePreset, id: "immediate-book-exit", hotkey: "Alt+Shift+Y",
    sellCushion: { value: 0, unit: "$", bookLevel: 3 } }] : [])] };
let immediateBook = { bid: 4.60, ask: 4.62, lastEligiblePrice: 4.60 };
const immediateRequests = [];
let serial = 0;
let nextCancelBehavior = "accepted";
let pendingCancelResolve = null;
const sendCommand = async (name, args) => {
  if (name === "GetConfig") return { kind: "ack", corrId: "config", status: "accepted", value: config };
  if (name === "SetConfig") return { kind: "ack", corrId: "config", status: "accepted" };
  if (name === "SubscribeIndicator" || name === "UnsubscribeIndicator") return { kind: "ack", corrId: "indicator", status: "accepted" };
  if (name === "SetAccountDemand") {
    if (args.venue && args.venue !== executionVenue) throw new Error("Unexpected fixture account demand");
    return { kind: "ack", corrId: "demand", status: "accepted" };
  }
  if (name === "SubmitImmediateRiskEntry") {
    if (args.risk.venue !== executionVenue) throw new Error("Unexpected fixture order venue");
    immediateRequests.push(args);
    return { kind: "ack", corrId: "immediate", status: "accepted", orderId: "immediate-risk" };
  }
  if (args.venue !== executionVenue) throw new Error("Unexpected fixture order venue");
  if (name === "SubmitRiskEntry" || name === "SubmitPerpetualRiskEntry") {
    window.chartPanelProbe.lastRiskSubmitted = args;
    if (name === "SubmitPerpetualRiskEntry") {
      const entry = {
        id: "sim-risk", venue: executionVenue, symbol: args.symbol, side: args.side, type: "STOP_LIMIT", tif: "GTC", session: "AUTO",
        qty: args.maxQty, limitPrice: args.trigger, stopPrice: args.trigger, pendingProtectionPrice: args.stop,
        perpetualRisk: { budget: args.budget, leverage: args.leverage, autoLeverage: args.autoLeverage, entryCushion: args.cushion, stopId: "sim-protection",
          ...(bingxVenue ? { wholePosition: true, sharedStopId: args.sharedStopId } : {}) },
        status: "SUBMITTED", executedQty: 0, leavesQty: args.maxQty, avgFillPrice: 0, rejectReason: "", replacesId: "",
        createdMs: Date.now(), updatedMs: Date.now(), held: { phase: "ARMED", deadlineMs: Date.now() + 3600000 },
      };
      stores.exec.apply({ kind: "delta", topic: "exec.orders", payload: entry });
    }
    return { kind: "ack", corrId: "risk", status: "accepted", orderId: "sim-risk" };
  }
  if (name === "SubmitOrder") {
    const id = `sim-${++serial}`;
    if (window.repro) window.repro.lastSubmitted = args;
    stores.exec.apply({ kind: "delta", topic: "exec.orders", payload: {
      ...args, id, status: "ACCEPTED", executedQty: 0, leavesQty: args.qty, avgFillPrice: 0,
      rejectReason: "", replacesId: "", createdMs: 1, updatedMs: 1, held: { phase: "WAITING", deadlineMs: Date.now() + 3600000 },
    } });
    return { kind: "ack", corrId: id, status: "accepted", orderId: id };
  }
  if (name === "ReplaceOrder") {
    if (window.repro) window.repro.lastReplace = args;
    if (window.chartPanelProbe) window.chartPanelProbe.lastReplace = args;
    const order = stores.exec.getSnapshot().orders.get(args.orderId);
    stores.exec.apply({ kind: "delta", topic: "exec.orders", payload: {
      ...order, qty: args.qty || order.qty, leavesQty: args.qty || order.leavesQty,
      ...(args.pendingProtection ? { pendingProtectionPrice: args.stopPrice } :
        { stopPrice: args.stopPrice, limitPrice: order.perpetualRisk ? args.stopPrice : args.limitPrice }),
      updatedMs: order.updatedMs + 1,
    } });
    return { kind: "ack", corrId: args.orderId, status: "accepted" };
  }
  if (name === "CancelOrder") {
    const behavior = nextCancelBehavior;
    nextCancelBehavior = "accepted";
    if (behavior === "pending") return new Promise(resolve => {
      pendingCancelResolve = () => {
        const order = stores.exec.getSnapshot().orders.get(args.orderId);
        stores.exec.apply({ kind: "delta", topic: "exec.orders", payload: { ...order, status: "CANCELED" } });
        pendingCancelResolve = null;
        resolve({ kind: "ack", corrId: args.orderId, status: "accepted" });
      };
    });
    if (behavior === "rejected") return { kind: "ack", corrId: args.orderId, status: "rejected", reason: "simulated rejection" };
    if (behavior === "unknown") return { kind: "ack", corrId: args.orderId, status: "accepted", ambiguous: true };
    const order = stores.exec.getSnapshot().orders.get(args.orderId);
    stores.exec.apply({ kind: "delta", topic: "exec.orders", payload: { ...order, status: "CANCELED" } });
    return { kind: "ack", corrId: args.orderId, status: "accepted" };
  }
  throw new Error(`Unsupported simulated command: ${name}`);
};
const mixedPrices = location.search === "?mixed-prices";
const axisFlicker = mixedPrices || location.search === "?axis-flicker";
const chartTimeframe = axisFlicker ? "5m" : dailyCandleRisk ? "1d" : "1m";
const barStepMs = axisFlicker ? 300_000 : dailyCandleRisk ? 86_400_000 : 60_000;
// The edge low straddles zero after autoscale margins, making a minus sign resize the axis.
const chartBars = axisFlicker ? Array.from({ length: 90 }, (_, i) => {
  const c = mixedPrices ? 0.82 + i * 0.004 : i < 45 ? 0.2021 + i * 0.0003 : i < 67 ? 0.22 + (i - 45) * 0.024 : 0.72 - (i - 67) * 0.01;
  return { symbol: "US.AAPL", timeframe: chartTimeframe,
    bucketStart: new Date(Date.parse("2026-10-23T03:15:00Z") + i * 300_000).toISOString(),
    o: c, h: !mixedPrices && i === 67 ? 0.7459 : c + 0.001, l: !mixedPrices && i <= 11 ? 0.2 : c - 0.001, c, v: 100 + i, inProgress: i === 89 };
}) : Array.from({ length: 80 }, (_, i) => {
  const start = Date.parse(dailyCandleRisk ? "2026-08-01T00:00:00.000Z" : "2026-10-01T13:30:00.000Z");
  const bucketStart = new Date(start + i * barStepMs).toISOString();
  const close = 5.3 - i * 0.01;
  const flat = dailyCandleRisk && i === 78;
  return { symbol: chartSymbol, timeframe: chartTimeframe, bucketStart, o: flat ? close : close + 0.03,
    h: flat ? close : close + 0.1, l: flat ? close : close - 0.1, c: close, v: 100 + i,
    inProgress: candleRisk && !dailyCandleRisk && i === 79 };
});
const sendQuery = async (name, args) => {
  if (name === "QueryImmediateRiskMarket") return { ...immediateBook, bids: [immediateBook.bid], asks: [immediateBook.ask],
    bookValidForMs: 1000, tradeValidForMs: 1000 };
  if (name === "QueryPerpetualOpening" && bingxVenue) {
    const qty = stores.exec.positions()[0]?.qty ?? 0;
    const leverage = 3;
    const side = { leverage, maxLeverage: 8, maxContracts: 1000 };
    return { long: side, short: side, collateral: 300, notional: {
      mark: 4.51, minimumValue: 2, tiers: [{ maximum: 1_000_000, rate: .005, deduction: 0 }],
      position: { qty, avgPrice: 4.51, leverage, margin: qty * 4.51 / leverage, liquidationPrice: 3.99 },
    } };
  }
  if (name === "QueryPerpetualOpening") return {
    long: { leverage: 5, maxContracts: 100000 }, short: { leverage: 4, maxContracts: 100000 },
  };
  if (name === "QueryChartWindow") return { ...(args ?? {}), symbol: chartSymbol, timeframe: chartTimeframe,
    fromMs: Date.parse(chartBars[0].bucketStart), toMs: Date.parse(chartBars.at(-1).bucketStart) + barStepMs,
    bars: chartBars, indicators: [], historyRevision: 1 };
  if (name === "QueryFills") return [];
  return { route: "ENGINE_HELD", effectiveSession: "EXTENDED", deadlineMs: Date.now() + 3600000,
    phase: "PRE", hasTrustedEligiblePrint: true, lastEligiblePrice: 4.4, lastEligibleTsMs: Date.now() };
};

function App() {
  const hostRef = useRef(null), facadeRef = useRef(null), layoutRef = useRef(() => {}), chooserOpenRef = useRef(false);
  const snapshot = useSyncExternalStore(cb => stores.exec.subscribe(cb), () => stores.exec.getSnapshot());
  const [axisWidth, setAxisWidth] = useState(56);
  const [timer, setTimer] = useState(null);
  useEffect(() => {
    const host = hostRef.current;
    const chart = createChart(host, { width: host.clientWidth, height: host.clientHeight,
      layout: { background: { color: "#f6f7f8" }, textColor: "#111" },
      crosshair: { mode: 0 }, rightPriceScale: { minimumWidth: 56 }, timeScale: { timeVisible: true, secondsVisible: true } });
    const series = chart.addSeries(CandlestickSeries);
    series.setData(Array.from({ length: 80 }, (_, i) => ({ time: 1790840000 + i * 10, open: 5.3 - i * .01,
      high: 5.4 - i * .01, low: 5.2 - i * .01, close: 5.25 - i * .01 })));
    chart.timeScale().fitContent();
    facadeRef.current = {
      priceScaleWidth: () => chart.priceScale("right").width(), paneHeights: () => chart.panes().map(p => p.getHeight()),
      priceToCoordinate: p => series.priceToCoordinate(p), coordinateToPrice: y => series.coordinateToPrice(y),
    };
    const cursor = installOrderCrosshair(chart, host, facadeRef.current, () => "#787B86", () => chartSymbol.startsWith("US."));
    facadeRef.current.setOrderCrosshair = cursor.set;
    facadeRef.current.setPanZoomEnabled = on => chart.applyOptions({handleScroll:on,handleScale:on});
    const observer = new ResizeObserver(([e]) => chart.resize(Math.floor(e.contentRect.width), Math.floor(e.contentRect.height)));
    observer.observe(host);
    window.repro = { lastSubmitted: null, lastReplace: null, ready: true, measure(cursorY = 280) {
      const hostBox = host.getBoundingClientRect(), panelBox = host.closest("[data-testid='panel-body']").getBoundingClientRect();
      const nativeBox = host.querySelector(".tv-lightweight-charts").getBoundingClientRect();
      const table = host.querySelector(".tv-lightweight-charts table"), axisBox = table.rows[table.rows.length - 1].getBoundingClientRect();
      const line = host.querySelector("[data-entry-line]"), ghostBox = line?.getBoundingClientRect();
      const localY = cursorY - hostBox.top, canvasY = cursorY - nativeBox.top;
      const actualStop = Math.round(series.coordinateToPrice(localY) * 100) / 100;
      const expectedStop = Math.round(series.coordinateToPrice(canvasY) * 100) / 100;
      return { hostTop: hostBox.top, hostBottom: hostBox.bottom, nativeTop: nativeBox.top, nativeBottom: nativeBox.bottom,
        nativeOffset: nativeBox.top - hostBox.top, axisTop: axisBox.top, axisBottom: axisBox.bottom,
        axisClippedPx: Math.max(0, axisBox.bottom - hostBox.bottom), actualStop, expectedStop,
        panelAxisClippedPx: Math.max(0, axisBox.bottom - panelBox.bottom),
        stopDrawnY: nativeBox.top + series.priceToCoordinate(actualStop), ghostY: ghostBox?.top,
        announcement: host.querySelector(".chart-order-announcement")?.textContent,
        previewStopText: host.querySelector("[data-testid=chart-order-entry-preview]")?.dataset.price,
        previewDetailText: host.title,
        submittedStop: window.repro.lastSubmitted?.stopPrice,
        submittedLimit: window.repro.lastSubmitted?.limitPrice,
        markers: host.querySelectorAll("[data-order-group]").length,
        range: chart.timeScale().getVisibleLogicalRange(), candleY: series.priceToCoordinate(4.8) };
    }, pointForPrice(price) { const rect=host.getBoundingClientRect(); return {x:rect.left+200,y:rect.top+series.priceToCoordinate(price)}; }, crosshairOptions() { return chart.options().crosshair; }, addOrder(id, type, price, side = "BUY") {
      stores.exec.apply({ kind: "delta", topic: "exec.orders", payload: {
        venue: "sim", id, symbol: "US.AAPL", side, type, tif: "DAY", session: "EXTENDED", qty: 1,
        limitPrice: type === "LIMIT" ? price : price - 0.05, stopPrice: type === "STOP_LIMIT" ? price : 0,
        status: "ACCEPTED", executedQty: 0, leavesQty: 1, avgFillPrice: 0, rejectReason: "", replacesId: "",
        createdMs: 1, updatedMs: 1, ...(type === "STOP_LIMIT" ? { held: { phase: "WAITING", deadlineMs: Date.now() + 3600000 } } : {}),
      } });
    }, seedFilledRiskEntry() {
      const held = { phase: "WORKING", childClientId: "risk-entry", deadlineMs: Date.now() + 3600000 };
      const stock = { venue: "sim", symbol: "US.AAPL", type: "STOP_LIMIT", tif: "DAY", session: "EXTENDED", qty: 10,
        rejectReason: "", replacesId: "", createdMs: 1, updatedMs: 1 };
      const bookLevel = { value: 0, unit: "$", bookLevel: 8 };
      for (const payload of [
        { ...stock, id: "risk-entry", side: "BUY", stopPrice: 5, limitPrice: 5.10, avgFillPrice: 5.02,
          status: "FILLED", executedQty: 10, leavesQty: 0, held,
          riskEntry: { stopId: "risk-stop", budget: 2, mode: "Dollar", buyCushion: bookLevel, sellCushion: bookLevel } },
        { ...stock, id: "risk-stop", side: "SELL", stopPrice: 4.80, limitPrice: 4.80, avgFillPrice: 0,
          status: "ACCEPTED", executedQty: 0, leavesQty: 10, riskEntryId: "risk-entry",
          held: { phase: "ARMED", deadlineMs: held.deadlineMs } },
      ]) stores.exec.apply({ kind: "delta", topic: "exec.orders", payload });
    }, setNextCancelBehavior(behavior) { nextCancelBehavior = behavior; },
    resolvePendingCancel() { pendingCancelResolve?.(); },
    finishOrder(id) {
      const order = stores.exec.getSnapshot().orders.get(id);
      stores.exec.apply({ kind: "delta", topic: "exec.orders", payload: { ...order, status: "CANCELED" } });
    },
    setTimerPrice(price) { setTimer(price == null ? null : { price, y:series.priceToCoordinate(price), bottom:chart.panes()[0].getHeight() }); },
    setZoom(range) { chart.timeScale().setVisibleLogicalRange(range); },
    resizePanel(width, height) {
      const panel = host.closest("[data-testid='panel-body']");
      panel.style.width = `${width}px`; panel.style.height = `${height}px`;
    } };
    requestAnimationFrame(() => { layoutRef.current(); setAxisWidth(chart.priceScale("right").width()); });
    return () => { observer.disconnect(); cursor.dispose(); chart.remove(); };
  }, []);
  useEffect(() => { requestAnimationFrame(() => layoutRef.current()); });
  return <div data-testid="panel-body" style={{ position: "absolute", left: 80, top: 100, width: 760, height: 560, overflow: "hidden", display: "flex", flexDirection: "column" }}>
    <div style={{ height: 26, flexShrink: 0 }}>Sim-only AAPL chart · Shift+click</div>
    <div data-testid="chart-host" ref={hostRef} tabIndex={0} style={{ flex: 1, minHeight: 0, position: "relative" }}>
      <div style={{ position: "absolute", zIndex: 5 }}>AAPL · Vol</div>
      <ChartOrderMarkers chrome={getTvChrome("light")} orders={snapshot.orders.values()} venue="sim" symbol="US.AAPL" pinned={false} sendCommand={sendCommand}
        config={config} activeTool="select" hostRef={hostRef} facadeRef={facadeRef} rightAxisWidth={axisWidth} layoutRef={layoutRef} chooserOpenRef={chooserOpenRef} />
      <ChartConditionalOrderEntry chrome={getTvChrome("light")} hostRef={hostRef} facadeRef={facadeRef} stores={stores} linkGroups={linkGroups} group="green" symbol="US.AAPL"
        config={config} configLoaded activeTool="select" chooserOpenRef={chooserOpenRef} sendCommand={sendCommand} sendQuery={sendQuery} />
      {timer && <BarCloseTimer now={() => 0} chrome={getTvChrome("light")} timeframe="1m" price={timer.price.toFixed(4)}
        lastPriceY={timer.y} rightAxisWidth={axisWidth} paneBottom={timer.bottom} up={false} />}
    </div>
  </div>;
}

function ConfigReadyProbe() {
  const { loaded } = useOrderConfig();
  const { setMode } = useTheme();
  useHotkeys({ stores, commands: { sendCommand }, target: null });
  useEffect(() => {
    window.chartPanelProbe = { isReady: () => loaded && stores.bars.series(chartSymbol, chartTimeframe).length === chartBars.length
      && !!document.querySelector("[data-testid='chart-host'] .tv-lightweight-charts"),
      errors: [], setTheme: setMode, updateBar(frame) {
        const bar = chartBars.at(-1);
        stores.bars.apply({ kind: "delta", topic: "md.bars", key: `${chartSymbol}:${chartTimeframe}`,
          payload: { ...bar, c: bar.c + (frame % 2) * 0.0001, v: bar.v + frame } });
      }, extendCandle(high) {
        stores.bars.apply({ kind: "delta", topic: "md.bars", key: `${chartSymbol}:${chartTimeframe}`,
          payload: { ...chartBars.at(-1), h: high } });
      }, startRisk(market = false) {
        stores.exec.apply({ kind: "snapshot", topic: "exec.account", payload: { ...stores.exec.accounts()[0], tsMs: Date.now() } });
        return initiateChartRiskEntry(market ? { ...riskTemplate, marketOnTriggerRth: true,
          buyCushion: { value: 0, unit: "$", bookLevel: 10 } } : riskTemplate);
      }, settleMexcEntry(filled) {
        const entry = stores.exec.liveOrder("sim-risk");
        stores.exec.apply({ kind: "delta", topic: "exec.orders", payload: {
          ...entry, status: "CANCELED", executedQty: filled, leavesQty: entry.qty - filled, pendingProtectionPrice: undefined,
        } });
        stores.exec.apply({ kind: "delta", topic: "exec.orders", payload: {
          ...entry, id: "sim-protection", side: entry.side === "BUY" ? "SELL" : "COVER", type: "STOP",
          status: "ACCEPTED", qty: filled, leavesQty: filled, stopPrice: entry.pendingProtectionPrice, limitPrice: 0,
          pendingProtectionPrice: undefined, perpetualRisk: undefined, held: mexcLive ? { phase: "WAITING", deadlineMs: 0 } : undefined,
        } });
      }, showBingXPosition(qty, phase = "WAITING") {
        const entry = stores.exec.liveOrder("sim-risk");
        const stop = stores.exec.liveOrder("sim-protection");
        stores.exec.apply({ kind: "snapshot", topic: "exec.positions", payload: [{ venue: executionVenue, symbol: chartSymbol, qty, avgPrice: 4.51 }] });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders", payload: [{ ...(stop ?? entry), id: "sim-protection",
          side: "SELL", type: "STOP", status: qty === 0 ? "FILLED" : phase === "WORKING" ? "ACCEPTED" : "SUBMITTED",
          qty, leavesQty: qty, stopPrice: stop?.stopPrice ?? entry.pendingProtectionPrice,
          limitPrice: 0, pendingProtectionPrice: undefined, perpetualRisk: undefined, wholePositionProtection: true,
          held: { phase, deadlineMs: 0, ...(phase === "WAITING" ? {} : { childClientId: "sim-protection", perpetualTriggered: true }) },
        }] });
      }, protectPosition(stopPrice) {
        const common = { venue: "sim", symbol: "US.AAPL", type: "STOP_LIMIT", tif: "DAY", session: "EXTENDED", rejectReason: "", replacesId: "", createdMs: 1, updatedMs: 1, avgFillPrice: 0 };
        stores.exec.apply({ kind: "snapshot", topic: "exec.positions", payload: [{ venue: "sim", symbol: "US.AAPL", qty: 100, avgPrice: stopPrice + .1 }] });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders", payload: [
          { ...common, id: "risk-original", side: "BUY", qty: 100, executedQty: 100, leavesQty: 0, limitPrice: stopPrice + .1, stopPrice: stopPrice + .1, status: "FILLED",
            held: { phase: "WORKING", childClientId: "risk-original", deadlineMs: Date.now() + 3600000 },
            riskEntry: { stopId: "risk-shared", budget: 100, mode: "Dollar", buyCushion: { value: 0, unit: "$" }, sellCushion: { value: 0, unit: "$" } } },
          { ...common, id: "risk-shared", side: "SELL", qty: 100, executedQty: 0, leavesQty: 100, limitPrice: stopPrice, stopPrice, status: "SUBMITTED", riskEntryId: "risk-original",
            held: { phase: "ARMED", deadlineMs: Date.now() + 3600000 } },
        ] });
      } };
    if (loaded) setTimeout(() => stores.health.apply({ kind: "delta", topic: "sys.events", payload: {
      seq: 1, ts: new Date().toISOString(), kind: "chart-ready", detail: chartSymbol,
    } }), 0);
  }, [loaded, setMode]);
  return null;
}

function ProductionChartPanel() {
  const [scheduler] = useState(() => new Scheduler(browserRaf, (_id, error) => {
    window.chartPanelProbe?.errors.push(String(error));
  }));
  useEffect(() => { scheduler.start(); return () => scheduler.stop(); }, [scheduler]);
  const chartConfig = { id: "chart-order-layout", panelId: "chart", group: "green",
    settings: { symbol: chartSymbol, timeframe: chartTimeframe } };
  const demandRegistry = { ensure: async () => ({ kind: "ack", corrId: "demand", status: "accepted" }), release() {} };
  const panelApi = { isActive: true, onDidActiveChange: () => ({ dispose() {} }) };
  return <div data-testid="panel-shell" style={{ position: "absolute", left: 80, top: 100, width: axisFlicker ? 554 : 760, height: axisFlicker ? 436 : 560 }}>
    <ThemeProvider><ToastProvider><ChartPreferencesProvider><OrderConfigProvider commands={{ sendCommand }}>
      <ConfigReadyProbe />
      <PanelFrame config={chartConfig} stores={stores} scheduler={scheduler} linkGroups={linkGroups} demandRegistry={demandRegistry}
        commands={{ sendCommand, sendQuery }} onConfigChange={() => {}} onGroupChange={() => {}} onClose={() => {}} api={panelApi} />
    </OrderConfigProvider></ChartPreferencesProvider></ToastProvider></ThemeProvider>
  </div>;
}

if (immediateRisk) window.immediateRiskFixture = {
  orders: immediateRequests,
  book(bid, ask, reason, lastEligiblePrice = bid) {
    immediateBook = { bid, ask, reason, lastEligiblePrice };
    stores.book.apply({ kind: "delta", topic: "md.book", payload: { symbol: chartSymbol, bids: [{ price: bid }], asks: [{ price: ask }] } });
  },
  trade(price) {
    immediateBook.lastEligiblePrice = price;
    stores.tape.apply({ kind: "delta", topic: "md.tape", payload: [{
      symbol: chartSymbol, price, size: 100, direction: "BUY", transactionType: "regular", significance: "none",
      condition: "automaticMatch", rawType: 1, rawTypeSign: 0, deliverySource: "realtime", rangeEligible: true,
      lastEligible: true, volumeEligible: true, ts: new Date().toISOString(),
    }] });
  },
};
createRoot(document.getElementById("root")).render(axisFlicker || autoLeverage || candleRisk || immediateRisk || location.search === "?production" ? <ProductionChartPanel /> : <App />);
