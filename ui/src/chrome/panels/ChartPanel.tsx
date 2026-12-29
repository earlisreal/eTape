import { useLinkedVenue } from "../exec/venueSelection";
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { createChart, createTextWatermark, CandlestickSeries, BarSeries, HistogramSeries, LineSeries, AreaSeries, type IChartApi, type ISeriesApi, type Time, type Logical, type LogicalRange, type Coordinate, type MouseEventParams } from "lightweight-charts";
import type { PanelProps } from "./registry";
import { ChartPriceAlerts } from "../alerts/ChartPriceAlerts";
import { snapAlertPrice,alertPriceText } from "../alerts/price";
import { PriceAlertEditor,type AlertEdit } from "../alerts/PriceAlertEditor";
import { ChartController, type ManagedViewportMode } from "../../render/chart/ChartController";
import { clampRightScroll, RIGHT_OFFSET_BARS, usesBoundaryManagedFollow, type ChartType } from "../../render/chart/chartTheme";
import type { ChartApiFacade, CrosshairMove, LwcSeries } from "../../render/chart/ChartApiFacade";
import { futureCrosshairLogical, futureCrosshairTime, mapCrosshairBar } from "../../render/chart/crosshairSync";
import { createFutureCrosshair } from "../../render/chart/futureCrosshair";
import { installOrderCrosshair } from "../../render/chart/orderCrosshair";
import { DiamondFillPrimitive } from "../../render/chart/diamondPrimitive";
import { VisibleExtremaPrimitive } from "../../render/chart/visibleExtremaPrimitive";
import { VolumeProfilePrimitive } from "../../render/chart/volumeProfilePrimitive";
import { VolumeProfileController } from "../../render/chart/volumeProfileController";
import { SessionShadingPrimitive } from "../../render/chart/sessionPrimitive";
import {
  CHART_INDICATOR_MODEL_VERSION, INDICATOR_CATALOG, normalizeChartIndicators, volumeInstanceId,
  volumeIsVisible, withDefaultParams, describeIndicator, isLocalIndicator, normalizeProfile, profileInstanceId, type IndicatorInstance, type IndicatorType,
} from "../../render/chart/indicatorSeries";
import { DrawingsPrimitive } from "../../render/chart/drawings/primitive";
import { DrawingInteraction, type Tool } from "../../render/chart/drawings/interaction";
import { timeframeToMs } from "../../render/chart/drawings/geometry";
import { bucketStartMs, isSecondsChart, type Timeframe } from "../../render/chart/barBucket";
import { aggregateFillMarkers } from "../../render/chart/fillAggregate";
import { isIntradayTimeframe, latestEligibleCountdownBar } from "../../render/chart/barClose";
import { formatPrice, formatStockChartPrice, marketPriceDecimals } from "../../render/format";
import type { Palette } from "../../render/palette";
import { useTheme } from "../ThemeProvider";
import { ChartRank } from "../MonitoringRanks";
import { useChartPreferences } from "../ChartPreferencesProvider";
import { useOptionalOrderConfig } from "../exec/useOrderConfig";
import { ChartOrderMarkers } from "./tv/ChartOrderMarkers";
import { ChartConditionalOrderEntry } from "./tv/ChartConditionalOrderEntry";
import { ChartRiskEntry } from "./tv/ChartRiskEntry";
import { DEFAULT_RECT_FILL_OPACITY, type Drawing } from "../../render/chart/drawings/model";
import type { LineStyleName } from "../../render/chart/lineStyle";
import { getTvPalette, getTvChrome } from "../../render/chart/tvTheme";
import { PanelHeaderSlotContext } from "./headerSlot";
import type { CrosshairCursor, CrosshairSyncHandle } from "../crosshairSync";
import { ChartHeaderControls } from "./tv/ChartHeaderControls";
import { TVDrawingRail, type RailPos } from "./tv/TVDrawingRail";
import { TVContextMenu, type MenuEntry } from "./tv/TVContextMenu";
import { TVLegend, type TVLegendHandle } from "./tv/TVLegend";
import { TVFloatingToolbar } from "./tv/TVFloatingToolbar";
import { IndicatorSettingsDialog } from "./tv/IndicatorSettingsDialog";
import {
  ChartSettingsDialog, chartSettingsRollbackProjection, normalizeChartSettings, type ChartSettings,
} from "./tv/ChartSettingsDialog";
import { computeLegendView } from "./tv/legendView";
import { BarCloseTimer } from "./tv/BarCloseTimer";
import { positionOrderPillLayer } from "./tv/orderPillLayer";
import { perf } from "../../perf/PerfMonitor";
import { bareSymbol } from "../exec/orderStatus";
import type { Bar, QueryChartWindowResult, QueryStockSecondHistoryResult, QueryVolumeProfileResult, StockSecondDay } from "../../gen/wsmsg";
import { uiLog } from "../../logging/logger";

const ALL_CHART_BARS = 1_000_000;

type PendingIndicatorHydration = {
  seriesKeys: string[];
  ready: boolean;
  querying: boolean;
  retryUsed: boolean;
};

// Adapts a real LWC v5 IChartApi to the controller's minimal ChartApiFacade.
function makeFacade(chart: IChartApi, palette: Palette, host: HTMLElement, isStock: () => boolean): {
  facade: ChartApiFacade; setPalette: (p: Palette) => void; diamonds: DiamondFillPrimitive; drawings: DrawingsPrimitive; visibleExtrema: VisibleExtremaPrimitive; volumeProfile: VolumeProfilePrimitive;
  futureCrosshair: ReturnType<typeof createFutureCrosshair>;
} {
  let main: ISeriesApi<"Candlestick" | "Bar" | "Line" | "Area"> | null = null;
  let volumeScale: ISeriesApi<"Histogram"> | null = null;
  let sessionAttached = false;
  let watermark: { detach: () => void } | null = null;
  const session = new SessionShadingPrimitive(palette);
  const diamonds = new DiamondFillPrimitive(palette);
  const drawings = new DrawingsPrimitive(palette);
  const visibleExtrema = new VisibleExtremaPrimitive(palette);
  const volumeProfile = new VolumeProfilePrimitive(palette);
  const futureCrosshair = createFutureCrosshair(chart, host, () => main);

  const facade: ChartApiFacade = {
    setMainSeries: (kind, options) => {
      if (main) chart.removeSeries(main);
      // Per-branch addSeries calls (NOT a hoisted `ctor` variable): LWC v5's addSeries
      // is generic on the concrete SeriesDefinition, so the constructor must appear at
      // the call site to type-check — the same reason the pre-existing addSeries below
      // uses a per-branch ternary.
      const s = kind === "candle" ? chart.addSeries(CandlestickSeries, options as object, 0)
        : kind === "bar" ? chart.addSeries(BarSeries, options as object, 0)
        : kind === "line" ? chart.addSeries(LineSeries, options as object, 0)
        : chart.addSeries(AreaSeries, options as object, 0);
      main = s as ISeriesApi<"Candlestick">;
      // The diamond + drawings series-primitives ride the main price series so
      // they survive a chart-type swap; the session pane-primitive attaches once.
      main.attachPrimitive(diamonds);
      main.attachPrimitive(drawings);
      main.attachPrimitive(visibleExtrema);
      main.attachPrimitive(volumeProfile);
      if (!sessionAttached) { chart.panes()[0]?.attachPrimitive?.(session); sessionAttached = true; }
      return s as unknown as LwcSeries;
    },
    addSeries: (kind, options, paneIndex) => {
      const s = kind === "line" ? chart.addSeries(LineSeries, options as object, paneIndex)
        : chart.addSeries(HistogramSeries, options as object, paneIndex);
      if (kind === "histogram" && (options as { priceScaleId?: string }).priceScaleId === "") {
        volumeScale = s as ISeriesApi<"Histogram">;
      }
      return s as unknown as LwcSeries;
    },
    removeSeries: (s) => {
      const series = s as unknown as ISeriesApi<"Line">;
      if ((series as unknown as object) === (volumeScale as unknown as object)) volumeScale = null;
      chart.removeSeries(series);
    },
    setPriceScaleMargins: (id, margins) => {
      // Lightweight Charts creates the empty volume scale with its first series.
      if (id === "" && !volumeScale) return;
      chart.priceScale(id).applyOptions({ scaleMargins: margins });
    },
    setSessionBands: (bands) => session.setBands(bands),
    setFillMarkers: (m) => diamonds.setMarkers(m),
    timeToCoordinate: (ms) => chart.timeScale().timeToCoordinate((Math.floor(ms / 1000)) as unknown as Time),
    priceToCoordinate: (price) => main?.priceToCoordinate(price) ?? null,
    logicalToCoordinate: (logical) => chart.timeScale().logicalToCoordinate(logical as Logical),
    coordinateToLogical: (x) => chart.timeScale().coordinateToLogical(x as Coordinate),
    candleAt: (x) => {
      const index = chart.timeScale().coordinateToLogical(x as Coordinate);
      const point = index == null ? null : main?.dataByIndex(Math.round(index));
      return point && typeof point.time === "number" && "high" in point && "low" in point
        ? { time: point.time, high: point.high as number, low: point.low as number }
        : null;
    },
    coordinateToPrice: (y) => main?.coordinateToPrice(y as Coordinate) ?? null,
    setPanZoomEnabled: (on) => chart.applyOptions({ handleScroll: on, handleScale: on }),
    scrollToRealTime: () => chart.timeScale().scrollToPosition(RIGHT_OFFSET_BARS, false),
    getScrollPosition: () => chart.timeScale().scrollPosition(),
    resetTimeScale: () => chart.timeScale().resetTimeScale(),
    resetPriceScale: () => chart.priceScale("right").applyOptions({ autoScale: true }),
    getVisibleRange: () => {
      const r = chart.timeScale().getVisibleRange();
      return r ? { from: r.from as unknown as number, to: r.to as unknown as number } : null;
    },
    setVisibleRange: (range) =>
      chart.timeScale().setVisibleRange({ from: range.from as unknown as Time, to: range.to as unknown as Time }),
    getVisibleLogicalRange: () => {
      const r = chart.timeScale().getVisibleLogicalRange();
      return r ? { from: r.from, to: r.to } : null;
    },
    setVisibleLogicalRange: (range) =>
      chart.timeScale().setVisibleLogicalRange({ from: range.from as Logical, to: range.to as Logical }),
    resize: (w, h) => chart.resize(w, h),
    applyOptions: (o) => { chart.applyOptions(o as object); orderCrosshair.refresh(); },
    setOrderCrosshair: (color, pointer) => orderCrosshair.set(color, pointer),
    setWatermark: (text) => {
      if (watermark) { watermark.detach(); watermark = null; }
      if (text) {
        const pane = chart.panes()[0];
        if (pane) watermark = createTextWatermark(pane, { horzAlign: "center", vertAlign: "center",
          lines: [{ text, color: "rgba(120,123,134,.18)", fontSize: 48, fontStyle: "bold" }] });
      }
    },
    takeScreenshot: () => chart.takeScreenshot(),
    setCrosshairPosition: (timeMs, price, showHorizontalLine) => {
      facade.setCrosshairHorizontalLineVisible(showHorizontalLine);
      if (main) chart.setCrosshairPosition(price, Math.floor(timeMs / 1000) as unknown as Time, main);
    },
    clearCrosshairPosition: () => {
      chart.clearCrosshairPosition();
      facade.setCrosshairHorizontalLineVisible(true);
    },
    setCrosshairHorizontalLineVisible: (visible) => orderCrosshair.setHorizontalVisible(visible),
    subscribeCrosshairMove: (cb) => {
      const handler = (param: MouseEventParams<Time>) => cb({
        logical: typeof param.logical === "number" ? param.logical : null,
        timeMs: typeof param.time === "number" ? param.time * 1000 : null,
        point: param.point ? { x: param.point.x, y: param.point.y } : null,
        paneIndex: param.paneIndex ?? 0,
      });
      chart.subscribeCrosshairMove(handler);
      return () => chart.unsubscribeCrosshairMove(handler);
    },
    paneHeights: () => chart.panes().map((pn) => pn.getHeight()),
    paneStretchFactor: (i) => chart.panes()[i]?.getStretchFactor() ?? 1,
    setPaneStretchFactor: (i, f) => chart.panes()[i]?.setStretchFactor(f),
    priceScaleWidth: () => chart.priceScale("right").width(),
    remove: () => { orderCrosshair.dispose(); futureCrosshair.dispose(); chart.remove(); },
  };
  const orderCrosshair = installOrderCrosshair(chart, host, facade, () => palette.crosshair, isStock);
  return { facade, setPalette: (p) => { palette = p; session.setPalette(p); diamonds.setPalette(p); drawings.setPalette(p); visibleExtrema.setPalette(p); volumeProfile.setPalette(p); orderCrosshair.refresh(); }, diamonds, drawings, visibleExtrema, volumeProfile, futureCrosshair };
}

export function ChartPanel({ config, stores, scheduler, width, height, linkGroups, commands, onConfigChange, group: groupProp, symbol: symbolProp, monitoring, active, demandRegistry }: PanelProps): JSX.Element {
  const [alertArmed,setAlertArmed]=useState(false);
  const [alertEdit,setAlertEdit]=useState<AlertEdit|null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<ChartController | null>(null);
  const setFacadePaletteRef = useRef<((p: Palette) => void) | null>(null);
  const idSeq = useRef(0);
  // appPalette is the app-wide Daylight-Ledger palette (same one PanelFrame/TopBar
  // use) — for ChartHeaderControls, which portals into the ledger header and must
  // match its chrome. `palette` below stays the TV-faithful canvas palette the chart
  // itself (candles, primitives, ChartController) has always used.
  const { mode, palette: appPalette } = useTheme();
  const { config: chartPreferences } = useChartPreferences();
  const palette = getTvPalette(mode);
  const chrome = getTvChrome(mode);
  const headerSlot = useContext(PanelHeaderSlotContext);
  const orderConfig = useOptionalOrderConfig();
  const execSnapshot = useSyncExternalStore((cb) => stores.exec.subscribe(cb), () => stores.exec.getSnapshot());
  const symbol = symbolProp ?? (typeof config.settings.symbol === "string" ? config.settings.symbol : "");
  const timeframe0 = (config.settings.timeframe as string) ?? "1m";
  const chartType0 = (config.settings.chartType as ChartType) ?? "candle";
  const hideAll0 = (config.settings.hideAllDrawings as boolean) ?? false;
  const railPos0 = (config.settings.drawingRailPos as RailPos | undefined) ?? null;
  const drawingToolsVisible0 = (config.settings.drawingToolsVisible as boolean | undefined) ?? true;
  const rawChartSettings = config.settings.chartSettings;
  const [legacyVolumeVisible] = useState<unknown>(() => {
    if (config.settings.chartIndicatorModelVersion === CHART_INDICATOR_MODEL_VERSION) return undefined;
    if (typeof rawChartSettings === "object" && rawChartSettings !== null
      && typeof (rawChartSettings as { volume?: unknown }).volume === "boolean") {
      return (rawChartSettings as { volume: boolean }).volume;
    }
    return true;
  });
  const chartSettings0: ChartSettings = normalizeChartSettings(rawChartSettings);
  const normalizedIndicators = normalizeChartIndicators(
    config.id, config.settings.indicators, config.settings.chartIndicatorModelVersion, legacyVolumeVisible,
  );
  // config.group is frozen (dockview captures this panel's factory once, at
  // creation, and never re-invokes it with a fresh config on a later group
  // re-pick — see PanelFrame's `group` prop comment). PanelFrame threads its own
  // live `group` state through as a prop; fall back to config.group so tests
  // that construct PanelProps directly (no `group` prop) keep working.
  const group = groupProp === undefined ? config.group : groupProp;
  const venue = useLinkedVenue(group, linkGroups, stores.exec.status());

  // Config surfaces (timeframe + indicators) ARE low-rate chrome, so React state is
  // fine here (the hard rule is about market data, not per-chart config).
  const preferredTf = useRef(timeframe0);
  const [timeframe, setTf] = useState(symbol.startsWith("PERP.") && timeframe0 === "1s" ? "10s" : timeframe0);
  const [secondStatus, setSecondStatus] = useState("");
  const [crosshairSyncEnabled, setCrosshairSyncEnabled] = useState(() => config.settings.crosshairSync === true);
  const [instances, setInstances] = useState<IndicatorInstance[]>(normalizedIndicators.instances);

  const interactionRef = useRef<DrawingInteraction | null>(null);
  const tfRef = useRef<string>(timeframe);
  // Timeframe/symbol switches clear the controller's series synchronously but
  // bump no store revision, so the scheduler's revision-based isDirty() would
  // otherwise never repaint them until an unrelated bar delta happens to
  // arrive. This flag forces exactly one repaint on the next scheduled frame.
  const forceRepaintRef = useRef(false);
  const viewportModeRef = useRef<ManagedViewportMode>("live");
  const [activeTool, setActiveTool] = useState<Tool>("select");
  const [drawingStylesReady, setDrawingStylesReady] = useState(() => {
    const styleStore = stores.drawingToolStyles;
    return styleStore.isReady() || !styleStore.isConnected();
  });
  const [chartSymbol, setChartSymbol] = useState(symbol);
  useEffect(()=>{setAlertArmed(false);setAlertEdit(null);},[chartSymbol,timeframe]);
  const stockDetail = useSyncExternalStore(
    (cb) => stores.stockDetail.subscribe(cb),
    () => stores.stockDetail.detailFor(chartSymbol),
    () => undefined,
  );
  const floatShares = stockDetail?.floatShares ?? null;
  const borrowStatus = stockDetail?.borrowStatus ?? null;
  const [menu, setMenu] = useState<{ x: number; y: number; clientX: number; clientY: number; drawingId: string | null } | null>(null);
  // The top-bar chart-type switcher was removed (candles-only trading UI); the
  // persisted setting is still honored at mount so old workspaces keep rendering.
  const chartType = chartType0;
  const [hideAll, setHideAll] = useState(hideAll0);
  const [drawingToolsVisible, setDrawingToolsVisible] = useState(drawingToolsVisible0);
  const [drawingRailPos, setDrawingRailPos] = useState<RailPos | null>(railPos0);
  const [chartSettings, setChartSettings] = useState<ChartSettings>(chartSettings0);
  const volumeOverlap = chartSettings.volumeOverlap ?? chartPreferences.volumeOverlap;
  const [settingsInstanceId, setSettingsInstanceId] = useState<string | null>(null);
  const [chartSettingsOpen, setChartSettingsOpen] = useState(false);
  const [paneOffsets, setPaneOffsets] = useState<number[]>([0]);
  const [rightAxisWidth, setRightAxisWidth] = useState(0);
  // Position + direction + value of the in-progress bar's live price, used to
  // anchor and label BarCloseTimer's merged price+countdown badge — null while
  // there's no in-progress bar (nothing live to show) or off-screen.
  const [lastPriceTag, setLastPriceTag] = useState<{ y: number; up: boolean; price: number } | null>(null);
  const [selection, setSelection] = useState<{ id: string; kind: Drawing["kind"]; rect: { x: number; y: number; w: number; h: number }; color: string; width: number; lineStyle: LineStyleName; fill: boolean; fillColor: string; fillOpacity: number } | null>(null);

  const legendRef = useRef<TVLegendHandle | null>(null);
  const instancesRef = useRef(instances);
  const chartSettingsRef = useRef(chartSettings0);
  const normalizationPersistedRef = useRef(false);
  const normalizedIndicatorsRef = useRef(normalizedIndicators);
  const rawChartSettingsRef = useRef(rawChartSettings);
  const paletteRef = useRef(palette);
  const crosshairLogicalRef = useRef<number | null>(null);
  const crosshairSyncEnabledRef = useRef(crosshairSyncEnabled);
  crosshairSyncEnabledRef.current = crosshairSyncEnabled;
  const crosshairSyncHandleRef = useRef<CrosshairSyncHandle | null>(null);
  const refreshSelRef = useRef<() => void>(() => {});
  const facadeRef = useRef<ChartApiFacade | null>(null);
  const orderMarkerLayoutRef = useRef<() => void>(() => {});
  const alertLayoutRef = useRef<() => void>(() => {});
  const riskEntryLayoutRef = useRef<() => void>(() => {});
  const orderChooserOpenRef = useRef(false);
  const drawingsPrimRef = useRef<DrawingsPrimitive | null>(null);
  const visibleExtremaPrimRef = useRef<VisibleExtremaPrimitive | null>(null);
  const diamondsRef = useRef<DiamondFillPrimitive | null>(null);
  const refreshExtremaRef = useRef<() => void>(() => {});
  const refreshProfileRef = useRef<() => void>(() => {});
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => { refreshProfileRef.current(); }, [active]);

  useEffect(() => { tfRef.current = timeframe; }, [timeframe]);
  useEffect(() => {
    const styleStore = stores.drawingToolStyles;
    const sync = () => setDrawingStylesReady(styleStore.isReady() || !styleStore.isConnected());
    sync();
    return styleStore.subscribe(sync);
  }, [stores.drawingToolStyles]);

  // The mount effect below is [config.id]-only (the chart/canvas must never
  // remount on a symbol/group/timeframe change — see that effect's closing
  // comment), so it captures `group` at mount time. groupRef lets the reactive
  // effect further down (which DOES see live `group` changes) tell the
  // already-mounted closure "the group was reassigned, re-resolve the symbol" —
  // applySymbolRef is that closure's own applySymbol, captured once it's created.
  const groupRef = useRef(group);
  const ownSymbolRef = useRef(symbol);
  const applySymbolRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    ownSymbolRef.current = symbol;
    if (!symbol) {
      setChartSymbol("");
      setSelection(null);
      setMenu(null);
      return;
    }
    if (!host) return;
    viewportModeRef.current = "live";
    const chart = createChart(host, { width, height, layout: { attributionLogo: false } });
    positionOrderPillLayer(host);
    // Right-edge pan cap: LWC has no native "capped but non-zero" right-edge option
    // (fixRightEdge hardcodes the margin to 0 — see chartTheme's rightOffset comment),
    // so bound it here. TradingView-style: the user can pan right until the latest
    // bar reaches the left edge of the viewport, not just past the resting margin —
    // clampRightScroll derives that limit from the current visible bar count (the
    // LogicalRange width), so it tracks zoom level. scrollPosition() is the distance
    // in bars from the right edge to the latest bar; snapping it back (without
    // changing bar spacing) preserves zoom. The re-fired event after scrollToPosition
    // is a no-op second pass since scrollPosition() then equals the cap.
    const timeScale = chart.timeScale();
    // subscribeVisibleLogicalRangeChange fires synchronously from LWC's native
    // pan/zoom/wheel handling -- at input-device polling rate (125-1000Hz),
    // not the rAF-gated Scheduler this panel otherwise paints through (see
    // the register() call below). clampRightScroll+scrollToPosition must run
    // synchronously (it's the actual scroll clamp), but refreshSelection --
    // which, when a drawing is selected, re-projects its anchors via a full
    // O(bars) Date.parse scan (DrawingInteraction.selectedRect -> project ->
    // barsMs) -- doesn't need to run more than once per frame. Deferring it
    // (and dropping duplicate frames already pending) fixed chart-pan lag
    // that a monitor 200Hz->60Hz change did NOT fix, confirming the cost was
    // per-native-event, not per-refresh.
    let selectionFrame: number | null = null;
    const scheduleRefreshSelection = () => {
      if (selectionFrame !== null) return;
      selectionFrame = requestAnimationFrame(() => { selectionFrame = null; refreshSelRef.current?.(); });
    };
    let currentSymbol = linkGroups.symbolFor(groupRef.current) ?? ownSymbolRef.current;
    const isStock = () => currentSymbol.startsWith("US.");
    const { facade, setPalette, diamonds, drawings, visibleExtrema, volumeProfile, futureCrosshair } = makeFacade(chart, palette, host, isStock);
    diamondsRef.current = diamonds;
    diamonds.setVisible(chartSettingsRef.current.showTradeMarkers);
    let viewportGeneration = 0;
    let symbolPrepared = false;
    const earlyChartReady = new Map<string, string>();
    let awaitingIndicatorBars = false;
    let chartSnapshotLoaded = false;
    let chartSnapshotPending = false;
    let chartCachePending = false;
    let secondDay: StockSecondDay | undefined;
    let recoveringSeconds = false;
    let secondRefreshSequence = 0;
    let secondRequestId: string | undefined;
    let reconnectRefresh = false;
    let disposed = false;
    let extremaDirty = true;
    const chartIndicators = stores.indicators.forChart(config.id);

    const pendingIndicators = new Map<string, PendingIndicatorHydration>();
    const bindIndicator = (id: string, keys: ReadonlyMap<string, string>) => {
      const unbind = stores.indicators.registerWireSeries(new Map([...keys].map(([wire, slot]) => [wire, chartIndicators.key(slot)])));
      pendingIndicators.set(id, { seriesKeys: [...keys.keys()], ready: false, querying: false, retryUsed: false });
      return () => { pendingIndicators.delete(id); unbind(); };
    };
    const queryIndicatorHydration = async (instanceId: string) => {
      const pending = pendingIndicators.get(instanceId);
      if (!pending?.ready || pending.querying || !chartSnapshotLoaded || reconnectRefresh || recoveringSeconds) return;
      const symbol = currentSymbol;
      const timeframe = tfRef.current;
      const bars = stores.bars.series(symbol, timeframe);
      if (bars.length === 0) {
        awaitingIndicatorBars = true;
        return;
      }
      const fromMs = Date.parse(bars[0].bucketStart);
      const toMs = Date.parse(bars[bars.length - 1].bucketStart) + 1;
      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) return;

      pending.querying = true;
      const history = stores.indicators.beginWireHistory(pending.seriesKeys);
      let retry = false;
      try {
        const result = await commands.sendQuery("QueryChartWindow", {
          symbol, timeframe, fromMs, toMs, tailBars: 0,
          indicatorSeriesKeys: pending.seriesKeys, skipBars: true,
        }) as QueryChartWindowResult;
        if (disposed || pendingIndicators.get(instanceId) !== pending) return;
        if (result.symbol !== symbol || result.timeframe !== timeframe) throw new Error("Indicator history selection mismatch");
        history.merge(result.indicators ?? [], result.fromMs);
        forceRepaintRef.current = true;
        pendingIndicators.delete(instanceId);
      } catch {
        // Disconnect retires the binding. Retry one failed query on an active binding.
        if (pendingIndicators.get(instanceId) === pending) {
          if (pending.retryUsed) pendingIndicators.delete(instanceId);
          else { pending.retryUsed = true; retry = true; }
        }
      } finally {
        history.dispose();
        pending.querying = false;
      }
      if (retry) void queryIndicatorHydration(instanceId);
    };
    const flushPendingIndicatorHydration = () => {
      awaitingIndicatorBars = false;
      for (const id of pendingIndicators.keys()) void queryIndicatorHydration(id);
    };
    const mergeSnapshot = (result: QueryChartWindowResult, generation: number, queryRev = 0, before?: readonly Bar[]) => {
      const accepted = !disposed && generation === viewportGeneration && result.symbol === currentSymbol && result.timeframe === tfRef.current;
      if (!accepted) return false;
      if (result.stockDay) {
        secondDay = result.stockDay;
        stores.bars.mergeStockDay(result.symbol, result.bars ?? [], secondDay.startMs, secondDay.endMs, queryRev);
      } else {
        stores.bars.mergeWindow(result.symbol, result.timeframe, result.bars ?? [], result.fromMs, result.toMs, true, before);
      }
      forceRepaintRef.current = true;
      return true;
    };
    const refreshSecondBars = async (generation: number) => {
      if (!secondDay) return;
      const sequence = ++secondRefreshSequence;
      const queryRev = stores.bars.getRev(currentSymbol, "1s");
      const result = await commands.sendQuery("QueryChartWindow", {
        symbol: currentSymbol, timeframe: "1s", fromMs: secondDay.startMs, toMs: secondDay.endMs,
        tailBars: 0, indicatorSeriesKeys: [],
      }) as QueryChartWindowResult;
      if (sequence === secondRefreshSequence) {
        mergeSnapshot(result, generation, queryRev);
      }
    };
    const recoverSeconds = async (generation: number) => {
      if (!secondDay) return;
      const requestId = Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(16).padStart(8, "0")).join("");
      secondRequestId = requestId;
      let partial = true;
      try {
        const result = await commands.sendQuery("QueryStockSecondHistory", {
          symbol: currentSymbol, startMs: secondDay.startMs, requestId,
        }) as QueryStockSecondHistoryResult;
        partial = result.partial;
        if (generation === viewportGeneration && !disposed) await refreshSecondBars(generation);
      } catch {
        // The in-memory tail is still available when archive recovery fails.
      } finally {
        if (secondRequestId === requestId) secondRequestId = undefined;
        if (generation === viewportGeneration && !disposed) {
          recoveringSeconds = false;
          setSecondStatus(partial ? "Partial history" : "");
          flushPendingIndicatorHydration();
          forceRepaintRef.current = true;
        }
      }
    };
    const cancelSecondRecovery = () => {
      const requestId = secondRequestId;
      secondRequestId = undefined;
      if (requestId && commands.isConnected?.() !== false) {
        void commands.sendQuery("QueryStockSecondHistory", { requestId, cancel: true }).catch(() => {});
      }
    };
    const querySnapshot = async (cacheRefresh = false): Promise<void> => {
      const oneSecond = tfRef.current === "1s";
      if (disposed || (cacheRefresh && oneSecond) || commands.isConnected?.() === false) return;
      if (chartSnapshotPending) {
        chartCachePending ||= cacheRefresh;
        return;
      }
      if (!cacheRefresh && chartSnapshotLoaded && !reconnectRefresh) return;
      chartSnapshotPending = true;
      const generation = cacheRefresh && chartSnapshotLoaded ? viewportGeneration : ++viewportGeneration;
      if (oneSecond) {
        recoveringSeconds = true;
        setSecondStatus("Loading history");
      }
      try {
        const startedAt = performance.now();
        const queryRev = oneSecond ? stores.bars.getRev(currentSymbol, "1s") : 0;
        const before = oneSecond ? undefined : stores.bars.captureWindow(currentSymbol, tfRef.current);
        const result = await commands.sendQuery("QueryChartWindow", {
          symbol: currentSymbol, timeframe: tfRef.current, fromMs: 0, toMs: 0, tailBars: oneSecond ? 600 : ALL_CHART_BARS,
          indicatorSeriesKeys: [],
        }) as QueryChartWindowResult;
        if (mergeSnapshot(result, generation, queryRev, before)) {
          if (!oneSecond) stores.bars.expandWindow(result.symbol, result.timeframe, result.fromMs, Number.POSITIVE_INFINITY);
          if (!chartSnapshotLoaded) {
            facade.resetPriceScale();
            viewportModeRef.current = "live";
            facade.scrollToRealTime();
          }
          chartSnapshotLoaded = true;
          reconnectRefresh = false;
          if (oneSecond && secondDay) void recoverSeconds(generation);
          else {
            recoveringSeconds = false;
            if (cacheRefresh) {
              controller.clearIndicatorSubscriptions();
              controller.resubscribeIndicators();
            }
            flushPendingIndicatorHydration();
          }
          uiLog.debug("chart snapshot loaded", {
            symbol: result.symbol,
            timeframe: result.timeframe,
            bars: result.bars?.length ?? 0,
            elapsedMs: Math.round((performance.now() - startedAt) * 10) / 10,
          });
        }
      } catch {
        // A disconnected request is settled by WsClient; reconnect reopens the chart.
        if (oneSecond && generation === viewportGeneration && !disposed) {
          recoveringSeconds = false;
          setSecondStatus("Partial history");
        }
      } finally {
        if (generation === viewportGeneration) {
          chartSnapshotPending = false;
          if (chartCachePending) {
            chartCachePending = false;
            void querySnapshot(true);
          }
        }
      }
    };

    const clampRight = (range: LogicalRange | null) => {
      // Left pan remains open through blank history until oldest loaded candle
      // reaches viewport's right boundary. Past that point range contains no
      // anchors and LWC may auto-correct bar spacing (visible as zoom-in).
      // Clamp to `to = 0`, preserving logical width and therefore zoom.
      if (range && range.to < -0.5) {
        const width = range.to - range.from;
        timeScale.setVisibleLogicalRange({ from: (-0.5 - width) as Logical, to: -0.5 as Logical });
        scheduleRefreshSelection();
        extremaDirty = true;
        forceRepaintRef.current = true;
        return;
      }
      const visibleBars = range ? range.to - range.from : RIGHT_OFFSET_BARS;
      const target = clampRightScroll(timeScale.scrollPosition(), visibleBars);
      if (target !== null) timeScale.scrollToPosition(target, false);
      scheduleRefreshSelection();
      extremaDirty = true;
      forceRepaintRef.current = true;
      refreshProfileRef.current();
    };
    timeScale.subscribeVisibleLogicalRangeChange(clampRight);
    const getVisibleLogicalRange = (timeScale as { getVisibleLogicalRange?: () => LogicalRange | null }).getVisibleLogicalRange;
    const initialRange = getVisibleLogicalRange ? getVisibleLogicalRange.call(timeScale) : null;
    if (initialRange) clampRight(initialRange);
    facadeRef.current = facade;
    drawingsPrimRef.current = drawings;
    setFacadePaletteRef.current = setPalette;
    const controller = new ChartController(facade, palette, { symbol: currentSymbol, timeframe: tfRef.current },
      {
        bars: stores.bars, indicators: chartIndicators, commands,
        bindIndicator,
        stockSecondDay: () => secondDay,
        studiesReady: () => !recoveringSeconds,
        isOpenDDown: () => stores.health.getSnapshot().links.find((link) => link.link === "engine-moomoo")?.status === "down",
        viewportMode: () => viewportModeRef.current,
        setViewportMode: (mode) => { viewportModeRef.current = mode; },
      });
    controller.mount();
    controllerRef.current = controller;
    const profile = new VolumeProfileController(
      (selection) => commands.sendQuery("QueryVolumeProfile", selection) as Promise<QueryVolumeProfileResult>,
      () => commands.isConnected?.() ?? true,
      (projection) => { volumeProfile.setProjection(projection, Math.max(4, controller.priceFormatDecimals()), isStock()); forceRepaintRef.current = true; },
    );
    const refreshProfile = () => {
      const inst = instancesRef.current.find((candidate) => candidate.type === "VOLUME_PROFILE") ?? null;
      volumeProfile.setInstance(inst);
      if (!inst || inst.hidden || activeRef.current === false || INDICATOR_CATALOG.VOLUME_PROFILE.slots.every((slot) => inst.styles?.[slot.slot]?.hidden)) { profile.setSelection(null); return; }
      const mode = stores.session.getSnapshot().mode;
      if (mode !== "live") { profile.setSelection(null, mode === "demo" ? "Unavailable in demo mode" : "Waiting for session"); return; }
      if (!isIntradayTimeframe(tfRef.current as Timeframe)) { profile.setSelection(null, "Intraday charts only"); return; }
      const range = chartSnapshotLoaded ? controller.visibleProfileRange() : null;
      profile.setSelection(range ? { symbol: currentSymbol, timeframe: tfRef.current, ...range,
        rows: withDefaultParams("VOLUME_PROFILE", inst.params).rows,
        valueArea: withDefaultParams("VOLUME_PROFILE", inst.params).valueArea } : null);
    };
    refreshProfileRef.current = refreshProfile;
    const offProfileSession = stores.session.subscribe(refreshProfile);
    visibleExtremaPrimRef.current = visibleExtrema;
    visibleExtrema.setVisible(chartSettingsRef.current.visibleExtrema);
    const refreshVisibleExtrema = () => {
      if (!extremaDirty) return;
      extremaDirty = false;
      visibleExtrema.setProjection(
        chartSettingsRef.current.visibleExtrema ? controller.visibleExtrema() : { high: null, low: null },
        controller.priceFormatDecimals(),
        isStock(),
      );
    };
    refreshExtremaRef.current = () => { extremaDirty = true; refreshVisibleExtrema(); };

    // LWC's visible-range callback has no source marker, so it cannot tell a
    // user pan from a setData/update or a range restoration. Record intent only
    // from actual input gestures; the controller then preserves that intent
    // while market data changes the series.
    let pointerStart: { x: number; y: number } | null = null;
    let viewportGesture = false;
    let wheelEndTimer: ReturnType<typeof setTimeout> | null = null;
    const isDrawingUi = (target: EventTarget | null) => {
      const element = target as { closest?: (selector: string) => unknown } | null;
      return typeof element?.closest === "function" && Boolean(element.closest("[data-drawing-ui]"));
    };
    const onViewportPointerDown = (event: PointerEvent) => {
      if ((event.button === 0 || event.pointerType === "touch") && !isDrawingUi(event.target)) {
        pointerStart = { x: event.clientX, y: event.clientY };
        viewportGesture = false;
      }
    };
    const onViewportPointerMove = (event: PointerEvent) => {
      if (!pointerStart || isDrawingUi(event.target)) return;
      if (event.buttons === 0 && event.pointerType !== "touch") return;
      if (Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y) < 2) return;
      viewportGesture = true;
      controller.noteUserViewportInteraction(true);
    };
    let localPointerSequence = 0;
    let remoteCrosshairPointerSequence = -1;
    const onLocalCrosshairInput = () => { localPointerSequence++; };
    const onViewportPointerUp = () => {
      if (viewportGesture && wheelEndTimer === null) controller.noteUserViewportInteraction(false);
      pointerStart = null;
      viewportGesture = false;
    };
    const onViewportWheel = (event: WheelEvent) => {
      if (isDrawingUi(event.target)) return;
      controller.noteUserViewportInteraction(true);
      if (wheelEndTimer !== null) clearTimeout(wheelEndTimer);
      // Wheel has no matching end event; an idle gap closes one trackpad/mouse burst.
      wheelEndTimer = setTimeout(() => {
        wheelEndTimer = null;
        if (!viewportGesture) {
          controller.noteUserViewportInteraction(false);
        }
      }, 100);
    };
    host.addEventListener("pointerdown", onViewportPointerDown);
    host.addEventListener("pointermove", onViewportPointerMove);
    host.addEventListener("pointermove", onLocalCrosshairInput, true);
    host.addEventListener("mousemove", onLocalCrosshairInput, true);
    host.addEventListener("pointerenter", onLocalCrosshairInput, true);
    host.addEventListener("mouseenter", onLocalCrosshairInput, true);
    host.addEventListener("pointerleave", onLocalCrosshairInput, true);
    host.addEventListener("mouseleave", onLocalCrosshairInput, true);
    window.addEventListener("pointerup", onViewportPointerUp);
    window.addEventListener("pointercancel", onViewportPointerUp);
    host.addEventListener("wheel", onViewportWheel);

    // Restore persisted indicator instances (colors + params) saved with the workspace.
    for (const inst of instances) controller.addIndicator(inst);
    // Restore any pane collapsed at persist time — the pane exists synchronously
    // once its series are added above, so this can run right after the loop.
    for (const inst of instances) {
      if (inst.collapsed) controller.setPaneCollapsed(INDICATOR_CATALOG[inst.type].slots[0].paneIndex, true);
    }
    if (chartType !== "candle") controller.setChartType(chartType);
    controller.setShowSessions(chartSettings.sessionShading);
    controller.setGrid(chartSettings.grid);
    controller.setWatermark(chartSettings.watermark);
    controller.setVolumeOverlap(volumeOverlap);
    drawings.setHideAll(hideAll);

    let lastOpenedSymbol = "";
    let lastOpenedTimeframe = "";

    const interaction = new DrawingInteraction(
      host,
      facade,
      drawings,
      stores.drawings,
      {
        symbol: () => currentSymbol,
        bars: () => controller.displayBars().length ? controller.displayBars() : stores.bars.series(currentSymbol, tfRef.current),
        timeframeMs: () => timeframeToMs(tfRef.current as Timeframe),
      },
      {
        onToolChange: (t) => setActiveTool(t),
        // Ref-indirected (not `refreshSelection` captured directly): this callback
        // is bound once, in the [config.id]-only mount effect, while refreshSelection
        // is redefined every render (it closes over chartSymbol/palette). Reading
        // through refreshSelRef — the same indirection the paint loop and clampRight
        // already use — always calls the current render's version instead of the
        // stale one captured at mount time.
        onSelectionChange: () => refreshSelRef.current?.(),
        styleForKind: (k) => stores.drawingToolStyles.styleFor(k),
      },
    );
    interactionRef.current = interaction;

    const backfillFills = (sym: string) => {
      controller.setFills(aggregateFillMarkers(stores.fills.forSymbolFills(sym), tfRef.current as Timeframe));
      void commands.sendQuery("QueryFills", { symbol: sym, fromMs: 0, toMs: Date.now() })
        .then((payload) => { stores.fills.ingest((payload as Parameters<typeof stores.fills.ingest>[0]) ?? []); })
        .catch(() => { /* reconnect triggers the next chart refresh */ });
    };
    let pendingFirstPaint: { symbol: string; timeframe: string; startedAt: number; sequence: number } | null = null;
    let lastFirstPaintSequence = 0;
    let initialized = false;
    let firstPaintLogFrame: number | null = null;
    const applySymbol = () => {
      // Pinning detaches from the bus without changing the symbol currently on
      // screen. PanelFrame persists that snapshot for the next workspace load.
      const linkedSymbol = linkGroups.symbolFor(groupRef.current);
      if (linkedSymbol !== undefined) ownSymbolRef.current = linkedSymbol;
      const nextSymbol = linkedSymbol ?? ownSymbolRef.current;
      const nextTimeframe = preferredTf.current === "1s" && nextSymbol.startsWith("PERP.") ? "10s" : preferredTf.current;
      tfRef.current = nextTimeframe;
      setTf(nextTimeframe);
      const symbolChanged = nextSymbol !== lastOpenedSymbol;
      const timeframeChanged = nextTimeframe !== lastOpenedTimeframe;
      // Link-group notifications can repeat the displayed symbol. Reloading it
      // would reset live indicator series such as VWAP.
      if (initialized && !symbolChanged && !timeframeChanged) return;
      cancelSecondRecovery();
      currentSymbol = nextSymbol;
      lastOpenedSymbol = nextSymbol;
      lastOpenedTimeframe = nextTimeframe;
      const timing = linkGroups.focusTimingFor(groupRef.current, currentSymbol);
      if (timing && timing.sequence > lastFirstPaintSequence) {
        pendingFirstPaint = { ...timing, timeframe: tfRef.current };
        lastFirstPaintSequence = timing.sequence;
      }
      viewportGeneration++;
      secondDay = undefined;
      recoveringSeconds = nextTimeframe === "1s";
      setSecondStatus(recoveringSeconds ? "Loading history" : "");
      if (symbolChanged) {
        symbolPrepared = earlyChartReady.has(nextSymbol);
        earlyChartReady.clear();
      }
      awaitingIndicatorBars = false;
      initialized = true;
      chartSnapshotLoaded = false;
      chartSnapshotPending = false;
      chartCachePending = false;
      controller.setSelection(currentSymbol, nextTimeframe);
      refreshProfile();
      refreshExtremaRef.current?.();
      backfillFills(currentSymbol);
      stores.drawings.ensureLoaded(currentSymbol);
      interactionRef.current?.onSymbolChanged();
      setChartSymbol(currentSymbol);
      forceRepaintRef.current = true;
      if (symbolPrepared) void querySnapshot();
    };
    applySymbolRef.current = applySymbol;
    applySymbol();
    const offLink = linkGroups.subscribe(applySymbol);
    // SysEvent.seq is only monotonic within its producer (the hub, health
    // poller, venue seeder, etc.), not across the combined sys.events stream.
    // Remember the concrete events currently in HealthStore instead of using a
    // global high-water mark: an unrelated seq=20 must not hide a later hub
    // history-ready seq=1 and strand a freshly re-specified indicator.
    const eventKey = (event: { seq: number; ts: string; kind: string; detail: string; level?: string }) =>
      `${event.kind}\u0000${event.seq}\u0000${event.ts}\u0000${event.detail}\u0000${event.level ?? ""}`;
    let seenEventKeys = new Set(stores.health.getSnapshot().events.map(eventKey));
    const offHistoryReady = stores.health.subscribe(() => {
      const events = stores.health.getSnapshot().events;
      const nextSeen = new Set<string>();
      for (const event of events) {
        const key = eventKey(event);
        nextSeen.add(key);
        if (seenEventKeys.has(key)) continue;
        if (event.kind === "second-history-ready" && tfRef.current === "1s" && event.detail === currentSymbol) {
          if (recoveringSeconds) void refreshSecondBars(viewportGeneration).catch(() => {});
          continue;
        }
        if (event.kind === "second-studies-revised" && tfRef.current === "1s" && event.detail === currentSymbol && !recoveringSeconds) {
          controller.clearIndicatorSubscriptions();
          controller.resubscribeIndicators();
          continue;
        }
        if (event.kind === "indicator-ready") {
          const pending = pendingIndicators.get(event.detail);
          if (!pending || pending.ready) continue;
          pending.ready = true;
          void queryIndicatorHydration(event.detail);
          continue;
        }
        if (event.kind !== "chart-ready" && event.kind !== "chart-cache-ready") continue;
        // EnsureSymbol can prepare a pinned symbol before its ACK lets the panel select it.
        if (event.detail !== currentSymbol) {
          earlyChartReady.set(event.detail, key);
          continue;
        }
        symbolPrepared = true;
        void querySnapshot(event.kind === "chart-cache-ready");
      }
      // HealthStore retains only its bounded event window. Mirroring that window
      // here keeps this dedup state bounded too.
      seenEventKeys = nextSeen;
      for (const [symbol, key] of earlyChartReady) if (!nextSeen.has(key)) earlyChartReady.delete(symbol);
    });
    const offConnection = commands.onState?.((state) => {
      if (state !== "open" && !reconnectRefresh) {
        reconnectRefresh = true;
        symbolPrepared = false;
        earlyChartReady.clear();
        viewportGeneration++;
        chartSnapshotPending = false;
        chartCachePending = false;
        recoveringSeconds = tfRef.current === "1s";
        awaitingIndicatorBars = false;
        controller.clearIndicatorSubscriptions();
        forceRepaintRef.current = true;
      }
      if (state !== "open" || !reconnectRefresh) return;
      // Wait for WsClient to restore its topic handlers and send any queued
      // releases. The old socket's indicator ownership is already gone.
      queueMicrotask(() => {
        if (disposed || commands.isConnected?.() === false) return;
        controller.resubscribeIndicators();
      });
    });

    const updateLegend = () => {
      const bars = controller.displayBars();
      const view = computeLegendView(bars, recoveringSeconds ? { series: () => [] } : chartIndicators,
        instancesRef.current, paletteRef.current, crosshairLogicalRef.current, profile.snapshot());
      legendRef.current?.update(view);
    };
    // subscribeCrosshairMove has the same unthrottled-input-rate shape as
    // subscribeVisibleLogicalRangeChange above: it fires on every native
    // pointermove, and updateLegend does an O(indicators x bars) scan
    // (computeLegendView -> valueAt) plus per-indicator DOM writes. Recording
    // the crosshair position is cheap and stays synchronous; the expensive
    // recompute is deferred to once per frame, same rAF-batching pattern.
    let legendFrame: number | null = null;
    const scheduleLegendUpdate = () => {
      if (legendFrame !== null) return;
      legendFrame = requestAnimationFrame(() => { legendFrame = null; updateLegend(); });
    };
    let remoteCursor: CrosshairCursor | null = null;
    let remoteCrosshair: "bar" | "future" | null = null;
    const renderRemoteCrosshair = (cursor: CrosshairCursor | null) => {
      if (!cursor && !remoteCursor) return;
      remoteCursor = cursor;
      const bars = controller.displayBars();
      const timeframe = tfRef.current as Timeframe;
      const index = cursor ? mapCrosshairBar(cursor.timeMs, cursor.timeframe, bars, timeframe, cursor.symbol) : null;
      const logical = index ?? (cursor ? futureCrosshairLogical(controller.barsMs(), cursor.timeMs, timeframe, cursor.symbol) : null);
      const visible = facade.getVisibleLogicalRange();
      if (!cursor || logical === null || !visible || logical < visible.from || logical > visible.to) {
        if (remoteCrosshair === "bar") {
          remoteCrosshairPointerSequence = localPointerSequence;
          facade.clearCrosshairPosition();
        }
        if (remoteCrosshair === "future") futureCrosshair.hide();
        remoteCrosshair = null;
        crosshairLogicalRef.current = null;
      } else {
        remoteCrosshairPointerSequence = localPointerSequence;
        if (index === null) {
          if (remoteCrosshair !== "future") facade.clearCrosshairPosition();
          futureCrosshair.show(logical, cursor.price);
          remoteCrosshair = "future";
        } else {
          if (remoteCrosshair === "future") futureCrosshair.hide();
          const bar = bars[index];
          facade.setCrosshairPosition(Date.parse(bar.bucketStart), cursor.price ?? bar.c, cursor.price !== null);
          remoteCrosshair = "bar";
        }
        crosshairLogicalRef.current = index;
      }
      scheduleLegendUpdate();
    };
    const syncHandle = linkGroups.crosshairSync.register(
      () => ({ group: groupRef.current, symbol: ownSymbolRef.current, enabled: crosshairSyncEnabledRef.current }),
      renderRemoteCrosshair,
    );
    crosshairSyncHandleRef.current = syncHandle;
    const offCrosshair = facade.subscribeCrosshairMove((event: CrosshairMove) => {
      crosshairLogicalRef.current = event.logical;
      // A remote API update may also notify this subscription; only fresh local input owns publication.
      if (remoteCrosshairPointerSequence === localPointerSequence) {
        scheduleLegendUpdate();
        return;
      }
      if (event.point !== null) {
        remoteCrosshairPointerSequence = -1;
        remoteCursor = null;
        if (remoteCrosshair === "future") futureCrosshair.hide();
        remoteCrosshair = null;
        facade.setCrosshairHorizontalLineVisible(true);
      }
      scheduleLegendUpdate();

      if (event.point === null) {
        syncHandle.clear();
        syncHandle.refresh();
        return;
      }
      const group = groupRef.current;
      const symbol = ownSymbolRef.current;
      if (group === null || !symbol || !crosshairSyncEnabledRef.current) {
        syncHandle.clear();
        return;
      }
      const sourceTimeframe = tfRef.current as Timeframe;
      const barTime = event.timeMs !== null
        && mapCrosshairBar(event.timeMs, sourceTimeframe, controller.displayBars(), sourceTimeframe, symbol) !== null
        ? event.timeMs : null;
      const timeMs = barTime ?? (event.logical === null ? null
        : futureCrosshairTime(controller.barsMs(), event.logical, sourceTimeframe, symbol));
      if (timeMs === null) {
        syncHandle.clear();
        return;
      }
      const price = event.paneIndex === 0 ? facade.coordinateToPrice(event.point.y) : null;
      syncHandle.publish({
        group,
        symbol,
        timeframe: sourceTimeframe,
        timeMs,
        price: price !== null && Number.isFinite(price) ? price : null,
      });
    });

    // Each chart panel tracks its own last-seen revision per store, rather than
    // consuming a shared boolean flag — BarStore/IndicatorStore are shared across
    // every chart panel in a workspace (see App.tsx's single makeStores() call), so
    // a shared consume-and-reset flag would let only the first-visited panel each
    // frame ever see the change, starving every other panel including its own
    // initial backfill. Sentinel -1 guarantees the first check after mount is
    // always "dirty" (so a panel mounting after data already exists still picks
    // it up on its very first scheduled frame, not just on the next new message).
    let lastBarsRev = -1;
    let lastIndicatorsRev = -1;
    let lastFillsRev = -1;
    let lastDrawingsRev = -1;
    let overlaySymbol = "";
    let overlayTimeframe = "";
    let paintedFillsRev = -1;
    let paintedDrawingsRev = -1;
    let lastWallBucket = -1;
    let lastOpenDStatus = "";
    let lastBoundaryTraceKey = "";
    // Dragging a pane separator (e.g. resizing the MACD sub-pane by hand) changes
    // pane heights inside LWC directly — it bumps no store revision and moves no
    // crosshair, so none of the revision checks above ever see it. Without this
    // fingerprint, isDirty() stays false, paint() never runs, and the legend +
    // pane-control button cluster (positioned from paneOffsets/rightAxisWidth,
    // recomputed only in paint() below) stay pinned at their pre-drag coordinates.
    // Comparing a cheap join of heights + axis width catches any pane-geometry
    // change — drag, collapse, close — self-correcting every frame during a
    // continuous drag.
    let lastPaneSig = "";
    const off = scheduler.register({
      id: `chart:${config.id}`,
      perfLabel: () => `Chart ${tfRef.current}`,
      isDirty: () => {
        const barsRev = stores.bars.getRev(currentSymbol, tfRef.current)
          + (tfRef.current === "D" ? stores.bars.getRev(currentSymbol, "1m") : 0);
        // Recomputed fresh every call (not cached via the `[instances]` effect
        // below): instancesRef.current is kept synchronously authoritative by
        // setInstancesNow specifically to avoid a same-tick double-mutation bug
        // (see its own comment), but the `[instances]` effect that would refresh
        // a cached key list only runs later, on React's next commit — a window
        // where a cache could read stale. isDirty() already runs unconditionally
        // every rAF tick for every registered surface (Scheduler.paintFrame), and
        // describeIndicator() per instance is a small, non-O(bars) allocation
        // (a handful of slots across typically 0-7 instances), so recomputing
        // here instead of caching sidesteps the staleness question entirely at
        // no meaningful cost.
        let indicatorsRev = 0;
        for (const inst of instancesRef.current) {
          if (isLocalIndicator(inst.type)) continue;
          for (const d of describeIndicator(inst, paletteRef.current)) indicatorsRev += chartIndicators.getRev(d.key);
        }
        const fillsRev = stores.fills.getRev();
        const drawingsRev = stores.drawings.getRev();
        if (tfRef.current === "1s" && secondDay && !chartSnapshotPending && !reconnectRefresh
          && stores.marketClock.nowMs() >= secondDay.nextMs) {
          secondDay = undefined;
          cancelSecondRecovery();
          chartSnapshotLoaded = false;
          controller.reloadSelection();
          void querySnapshot();
        }
        const openDStatus = isSecondsChart(tfRef.current)
          ? stores.health.getSnapshot().links.find((link) => link.link === "engine-moomoo")?.status ?? ""
          : "";
        const paneSig = `${facade.paneHeights().join(",")}|${facade.priceScaleWidth()}`;
        const wallBucket = usesBoundaryManagedFollow(tfRef.current) || tfRef.current === "D"
          ? Math.floor(stores.marketClock.nowMs() / (tfRef.current === "D" ? 60_000 : timeframeToMs(tfRef.current as Timeframe)))
          : -1;
        const changed = barsRev !== lastBarsRev || indicatorsRev !== lastIndicatorsRev || fillsRev !== lastFillsRev || drawingsRev !== lastDrawingsRev
          || paneSig !== lastPaneSig || wallBucket !== lastWallBucket || openDStatus !== lastOpenDStatus || forceRepaintRef.current;
        lastBarsRev = barsRev;
        lastIndicatorsRev = indicatorsRev;
        lastFillsRev = fillsRev;
        lastDrawingsRev = drawingsRev;
        lastPaneSig = paneSig;
        lastWallBucket = wallBucket;
        lastOpenDStatus = openDStatus;
        forceRepaintRef.current = false;
        return changed;
      },
      paint: () => {
        const browserNowMs = Date.now();
        const nowMs = currentSymbol.startsWith("PERP.") ? browserNowMs : stores.marketClock.nowMs();
        const rawBars = chartSnapshotLoaded ? stores.bars.series(currentSymbol, tfRef.current) : [];
        if (awaitingIndicatorBars && rawBars.length > 0) flushPendingIndicatorHydration();
        if (chartSnapshotLoaded) controller.sync(nowMs, rawBars);
        refreshProfile();
        refreshExtremaRef.current?.();
        if (pendingFirstPaint && pendingFirstPaint.symbol === currentSymbol && pendingFirstPaint.timeframe === tfRef.current && rawBars.length > 0) {
          const timing = pendingFirstPaint;
          pendingFirstPaint = null;
          firstPaintLogFrame = requestAnimationFrame(() => {
            firstPaintLogFrame = null;
            uiLog.debug("chart first bars painted", {
              symbol: timing.symbol,
              timeframe: timing.timeframe,
              bars: rawBars.length,
              elapsedMs: Math.round((performance.now() - timing.startedAt) * 10) / 10,
            });
          });
        }
        // Diagnostic-only (Task 6): how many times this sync() actually paid the
        // Intl.DateTimeFormat cost (buildDaySegment) versus hitting the cached day
        // segment. Guard here, not just inside recordScan: skipping the call avoids
        // building the `chart:${config.id}` template-literal id on every hot-path
        // paint while disabled (mirrors TapePanel.tsx's identical recordScan guard).
        if (perf.enabled) perf.recordScan(`chart:${config.id}`, controller.lastSyncDaySegmentBuilds());
        if (chartSnapshotLoaded && usesBoundaryManagedFollow(tfRef.current)) {
          const timeframe = tfRef.current as Timeframe;
          const marketBoundaryMs = bucketStartMs(nowMs, timeframe, currentSymbol);
          const traceKey = `${currentSymbol}|${timeframe}|${marketBoundaryMs}`;
          if (traceKey !== lastBoundaryTraceKey) {
            const rawTail = rawBars.at(-1);
            const rawTailMs = rawTail ? Date.parse(rawTail.bucketStart) : NaN;
            const browserBoundaryMs = bucketStartMs(browserNowMs, timeframe, currentSymbol);
            const clock = stores.marketClock.snapshot();
            uiLog.debug("chart market clock boundary", {
              symbol: currentSymbol,
              timeframe,
              browserNowMs,
              marketNowMs: Math.round(nowMs),
              browserBoundaryMs,
              marketBoundaryMs,
              rawTailBucketMs: Number.isFinite(rawTailMs) ? rawTailMs : null,
              browserLeadMs: Number.isFinite(rawTailMs) ? rawTailMs - browserBoundaryMs : null,
              marketLeadMs: Number.isFinite(rawTailMs) ? rawTailMs - marketBoundaryMs : null,
              synchronized: clock.synchronized,
              effectiveOffsetMs: clock.offsetMs,
              browserToEngineOffsetMs: clock.browserToEngineOffsetMs,
              marketOffsetMs: clock.marketOffsetMs,
              engineTimeMs: clock.engineTimeMs,
              browserRttMs: clock.browserRttMs,
              marketSampleAgeMs: clock.marketSampleAgeMs,
              marketSampleRttMs: clock.marketSampleRttMs,
              marketClockStale: clock.stale,
            });
            lastBoundaryTraceKey = traceKey;
          }
        }
        const symbolChanged = currentSymbol !== overlaySymbol;
        if (symbolChanged || overlayTimeframe !== tfRef.current || paintedFillsRev !== lastFillsRev) {
          controller.setFills(aggregateFillMarkers(stores.fills.forSymbolFills(currentSymbol), tfRef.current as Timeframe));
          paintedFillsRev = lastFillsRev;
        }
        if (symbolChanged || paintedDrawingsRev !== lastDrawingsRev) {
          drawings.setDrawings(stores.drawings.forSymbol(currentSymbol));
          paintedDrawingsRev = lastDrawingsRev;
        }
        overlaySymbol = currentSymbol;
        overlayTimeframe = tfRef.current;
        drawings.setBars(controller.barsMs(), timeframeToMs(tfRef.current as Timeframe));
        drawings.requestUpdate();
        if (remoteCursor) renderRemoteCrosshair(remoteCursor);
        if (legendFrame !== null) {
          cancelAnimationFrame(legendFrame);
          legendFrame = null;
        }
        updateLegend();
        refreshSelRef.current?.();
        const heights = facade.paneHeights();
        const offs = heights.map((_, i) => heights.slice(0, i).reduce((a, b) => a + b, 0));
        setPaneOffsets((prev) => (prev.length === offs.length && prev.every((v, i) => v === offs[i]) ? prev : offs));
        const axisW = facade.priceScaleWidth();
        // Shrinking the gutter can reveal an edge candle that widens it again every frame.
        const priceScale = chart.priceScale("right");
        if (axisW > priceScale.options().minimumWidth) priceScale.applyOptions({ minimumWidth: axisW });
        setRightAxisWidth((prev) => (prev === axisW ? prev : axisW));
        // Anchor on the newest eligible raw exchange bar, not only an
        // in-progress tail. Quiet/delayed buckets retain the last confirmed
        // same-day price while the active ET session remains open.
        if (tfRef.current !== "1s") {
          const candidate = latestEligibleCountdownBar(rawBars, tfRef.current as Timeframe, nowMs);
          const y = candidate ? facade.priceToCoordinate(candidate.c) : null;
          const next = candidate && y != null && Number.isFinite(y) ? { y, up: candidate.c >= candidate.o, price: candidate.c } : null;
          setLastPriceTag((prev) =>
            prev === next || (prev && next && prev.y === next.y && prev.up === next.up && prev.price === next.price) ? prev : next);
        }
        orderMarkerLayoutRef.current();
        alertLayoutRef.current();
        riskEntryLayoutRef.current();
      },
    });

    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      controller.resize(Math.floor(r.width), Math.floor(r.height));
    });
    ro.observe(host);
    const renewSecondHistory = window.setInterval(() => {
      if (tfRef.current !== "1s" || !secondDay || recoveringSeconds || reconnectRefresh) return;
      void commands.sendQuery("QueryStockSecondHistory", {
        symbol: currentSymbol, startMs: secondDay.startMs, refresh: true,
      }).catch(() => {});
    }, 45_000);

    return () => {
      cancelSecondRecovery();
      window.clearInterval(renewSecondHistory);
      disposed = true;
      viewportGeneration++;
      profile.dispose(); offProfileSession(); refreshProfileRef.current = () => {};
      off(); offLink(); offHistoryReady(); offConnection?.(); offCrosshair(); syncHandle.dispose(); ro.disconnect();
      if (crosshairSyncHandleRef.current === syncHandle) crosshairSyncHandleRef.current = null;
      host.removeEventListener("pointerdown", onViewportPointerDown);
      host.removeEventListener("pointermove", onViewportPointerMove);
      host.removeEventListener("pointermove", onLocalCrosshairInput, true);
      host.removeEventListener("mousemove", onLocalCrosshairInput, true);
      host.removeEventListener("pointerenter", onLocalCrosshairInput, true);
      host.removeEventListener("mouseenter", onLocalCrosshairInput, true);
      host.removeEventListener("pointerleave", onLocalCrosshairInput, true);
      host.removeEventListener("mouseleave", onLocalCrosshairInput, true);
      window.removeEventListener("pointerup", onViewportPointerUp);
      window.removeEventListener("pointercancel", onViewportPointerUp);
      host.removeEventListener("wheel", onViewportWheel);
      if (wheelEndTimer !== null) clearTimeout(wheelEndTimer);
      timeScale.unsubscribeVisibleLogicalRangeChange(clampRight);
      // Cancel any rAF-batched legend/selection recompute still pending from
      // the schedulers above so it doesn't fire after this chart unmounts.
      if (legendFrame !== null) cancelAnimationFrame(legendFrame);
      if (selectionFrame !== null) cancelAnimationFrame(selectionFrame);
      if (firstPaintLogFrame !== null) cancelAnimationFrame(firstPaintLogFrame);
      refreshExtremaRef.current = () => {};
      visibleExtremaPrimRef.current = null;
      diamondsRef.current = null;
      interaction.dispose(); controller.dispose(); controllerRef.current = null; interactionRef.current = null;
    };
    // Intentionally keyed only by panel identity and symbol availability:
    // symbol/timeframe/indicator/palette changes are
    // handled imperatively via the controller (see the effects/callbacks below) — the
    // chart must never remount on those changes (the canvas keeps its context).
  }, [config.id, !!symbol]);

  // Group re-assignment (Bug: switching this chart's color group updated the
  // header but left the candles on the previous group's symbol). The mount
  // effect above only reacts to a group's *focused symbol* changing
  // (linkGroups.subscribe(applySymbol)); re-picking THIS panel's group calls
  // neither that subscription nor anything else the mount effect depends on. The
  // guard is a no-op on mount (groupRef seeds to the same initial `group`) and
  // only fires applySymbol again when the group actually changes afterward.
  useEffect(() => {
    if (groupRef.current !== group) {
      groupRef.current = group;
      applySymbolRef.current?.();
    }
  }, [group]);

  useEffect(() => {
    if (!symbolProp || symbolProp === ownSymbolRef.current) return;
    ownSymbolRef.current = symbolProp;
    if (groupRef.current === null) applySymbolRef.current?.();
  }, [symbolProp]);

  useEffect(() => {
    const handle = crosshairSyncHandleRef.current;
    if (!handle) return;
    handle.clear();
    handle.refresh();
  }, [group, chartSymbol, timeframe, crosshairSyncEnabled, active]);

  useEffect(() => {
    controllerRef.current?.setVolumeOverlap(volumeOverlap);
    forceRepaintRef.current = true;
  }, [volumeOverlap]);

  // Theme switch: re-apply palette to chart, series and the custom primitives.
  useEffect(() => {
    controllerRef.current?.setPalette(palette);
    setFacadePaletteRef.current?.(palette);
    forceRepaintRef.current = true;
  }, [palette]);

  useEffect(() => { instancesRef.current = instances; }, [instances]);
  useEffect(() => { paletteRef.current = palette; }, [palette]);
  useEffect(() => { forceRepaintRef.current = true; }, [chartSettings.showTurnover]);

  // ---- config mutations: drive the controller imperatively, then persist ----
  // Patch-only: AppShell merges patches into the stored settings, so each write
  // carries just the keys it changes. Re-asserting the other keys from render
  // state here would clobber newer values with stale closures (this `config` is
  // frozen at panel creation — dockview never re-invokes the factory).
  const persist = (patch: Record<string, unknown>) => onConfigChange(patch);
  const toggleCrosshairSync = () => {
    const next = !crosshairSyncEnabledRef.current;
    crosshairSyncEnabledRef.current = next;
    setCrosshairSyncEnabled(next);
    persist({ crosshairSync: next });
  };
  const persistIndicatorModel = (next: IndicatorInstance[]) => persist({
    indicators: next,
    chartIndicatorModelVersion: CHART_INDICATOR_MODEL_VERSION,
    chartSettings: chartSettingsRollbackProjection(rawChartSettingsRef.current, chartSettingsRef.current),
  });
  useEffect(() => {
    const normalized = normalizedIndicatorsRef.current;
    if (!normalized.changed || normalizationPersistedRef.current) return;
    normalizationPersistedRef.current = true;
    persistIndicatorModel(normalized.instances);
  }, [config.id, onConfigChange]);
  const changeTimeframe = (tf: string) => {
    // Imperative chart reset/query runs before React commits state. Keep hot-path
    // ref authoritative now; otherwise Weekly switch resubscribes engine to W
    // while the snapshot query still requests stale D (and vice versa).
    preferredTf.current = tf;
    tfRef.current = tf;
    setTf(tf);
    applySymbolRef.current?.();
    persist({ timeframe: tf });
  };
  // Every mutation goes through instancesRef (updated synchronously here, not
  // just by the post-render effect below): two mutations in the same tick would
  // otherwise both read this render's stale `instances` closure and the second
  // would silently drop the first (observed live as an indicator whose series
  // the controller drew but whose legend row/persisted entry vanished).
  const setInstancesNow = (next: IndicatorInstance[]) => {
    instancesRef.current = next;
    refreshProfileRef.current();
    setInstances(next);
    forceRepaintRef.current = true;
    persistIndicatorModel(next);
  };
  const addIndicator = (type: IndicatorType) => {
    if (isLocalIndicator(type) && instancesRef.current.some((i) => i.type === type)) return;
    const inst: IndicatorInstance = type === "VOLUME"
      ? { instanceId: volumeInstanceId(config.id), type, params: withDefaultParams(type), hidden: false }
      : type === "VOLUME_PROFILE" ? normalizeProfile({ instanceId: profileInstanceId(config.id), type, params: {} }, config.id)
      : { instanceId: `${config.id}:${type}-${idSeq.current++}`, type, params: withDefaultParams(type) };
    controllerRef.current?.addIndicator(inst);
    setInstancesNow([...instancesRef.current, inst]);
  };
  const updateIndicator = (raw: IndicatorInstance, showTurnover?: boolean) => {
    const inst = raw.type === "VOLUME_PROFILE" ? normalizeProfile(raw, config.id) : raw;
    if (showTurnover !== undefined && showTurnover !== chartSettingsRef.current.showTurnover) {
      const nextSettings = { ...chartSettingsRef.current, showTurnover };
      chartSettingsRef.current = nextSettings;
      setChartSettings(nextSettings);
    }
    controllerRef.current?.updateIndicator(inst);
    setInstancesNow(instancesRef.current.map((i) => (i.instanceId === inst.instanceId ? inst : i)));
  };
  const removeIndicator = (id: string) => {
    controllerRef.current?.removeIndicator(id);
    setInstancesNow(instancesRef.current.filter((i) => i.instanceId !== id));
  };
  const toggleIndicatorHidden = (id: string) => {
    const inst = instancesRef.current.find((i) => i.instanceId === id);
    if (!inst) return;
    if (inst.type === "VOLUME" && !volumeIsVisible(inst)) {
      updateIndicator({ ...inst, hidden: false, styles: { ...inst.styles, hist: { ...inst.styles?.hist, hidden: false } } });
      return;
    }
    updateIndicator({ ...inst, hidden: !inst.hidden });
  };
  const instancesInPane = (paneIndex: number) =>
    instancesRef.current.filter((i) => INDICATOR_CATALOG[i.type].slots[0].paneIndex === paneIndex);
  // LWC settles a pane-height change (setStretchFactor, or a series/pane removal)
  // on its OWN next animation frame — one tick after ours. A single forced repaint
  // here reads facade.paneHeights() before that lands, so paneOffsets/rightAxisWidth
  // (and the legend + pane-control cluster positioned from them) capture the
  // pre-change height and stay stuck there until some unrelated event happens to
  // repaint again. Force a second repaint one frame later so they settle onto the
  // post-resize values instead of drifting permanently out of alignment with the
  // pane they label (verified live: without this, collapse/expand/close visibly
  // desyncs the button cluster from the pane boundary).
  const forceRepaintNextFrame = () => {
    forceRepaintRef.current = true;
    requestAnimationFrame(() => { forceRepaintRef.current = true; });
  };
  // Pane-header "X": removes every indicator living in that sub-pane (in practice
  // just MACD — it's the only indicator type with a sub-pane of its own). The LWC
  // pane itself auto-removes once its last series is gone (removeIndicator below).
  const closePane = (paneIndex: number) => {
    for (const inst of instancesInPane(paneIndex)) removeIndicator(inst.instanceId);
    forceRepaintNextFrame();
  };
  const togglePaneCollapsed = (paneIndex: number) => {
    const inPane = instancesInPane(paneIndex);
    if (inPane.length === 0) return;
    const next = !(inPane[0].collapsed ?? false);
    controllerRef.current?.setPaneCollapsed(paneIndex, next);
    setInstancesNow(instancesRef.current.map((i) =>
      INDICATOR_CATALOG[i.type].slots[0].paneIndex === paneIndex ? { ...i, collapsed: next } : i));
    forceRepaintNextFrame();
  };
  const toggleHideAll = () => {
    const next = !hideAll; setHideAll(next); drawingsPrimRef.current?.setHideAll(next);
    drawingsPrimRef.current?.requestUpdate(); persist({ hideAllDrawings: next });
  };
  const clearAllDrawings = () => {
    stores.drawings.clearSymbol(chartSymbol);
    interactionRef.current?.clearSessionDrawings();
    interactionRef.current?.select(null);
    forceRepaintRef.current = true;
  };
  const toggleDrawingTools = () => {
    const next = !drawingToolsVisible;
    if (!next) {
      setActiveTool("select");
      interactionRef.current?.setTool("select");
    }
    setDrawingToolsVisible(next);
    persist({ drawingToolsVisible: next });
  };
  const applyChartSettings = (s: ChartSettings) => {
    chartSettingsRef.current = s;
    setChartSettings(s);
    const c = controllerRef.current;
    c?.setShowSessions(s.sessionShading); c?.setGrid(s.grid); c?.setWatermark(s.watermark);
    visibleExtremaPrimRef.current?.setVisible(s.visibleExtrema);
    diamondsRef.current?.setVisible(s.showTradeMarkers);
    refreshExtremaRef.current?.();
    forceRepaintRef.current = true;
    persist({ chartSettings: chartSettingsRollbackProjection(rawChartSettingsRef.current, s), chartIndicatorModelVersion: CHART_INDICATOR_MODEL_VERSION });
  };
  const onScreenshot = () => {
    const canvas = facadeRef.current?.takeScreenshot();
    if (!canvas) return;
    try {
      const a = document.createElement("a");
      a.href = canvas.toDataURL("image/png");
      a.download = `${chartSymbol.replace(/^US\./, "")}-${timeframe}.png`;
      a.click();
    } catch { /* jsdom canvas has no 2d backend; the screenshot API was still exercised */ }
  };
  const patchSelected = (patch: Partial<Pick<Drawing, "color" | "width" | "lineStyle" | "fill" | "fillColor" | "fillOpacity">>) => {
    const d = interactionRef.current?.selectedDrawing(); if (!d) return;
    interactionRef.current?.patchSelection(patch);
    // Remember this edit as the tool's new default so the NEXT drawing of the
    // same kind starts with it, instead of only affecting the drawing just edited.
    stores.drawingToolStyles.remember(d.kind, patch);
    forceRepaintRef.current = true;
  };
  const cloneSelected = () => {
    if (interactionRef.current?.cloneSelection()) forceRepaintRef.current = true;
  };
  const refreshSelection = () => {
    const di = interactionRef.current;
    const id = di?.selectedId() ?? null;
    if (!id) { setSelection((prev) => (prev ? null : prev)); return; }
    const rect = di!.selectedRect();
    const d = di!.selectedDrawing();
    if (!rect || !d) { setSelection((prev) => (prev ? null : prev)); return; }
    const color = d.color ?? (d.kind === "measure" ? palette.accent : palette.text);
    const width = d.width ?? 1;
    const lineStyle = (d.lineStyle ?? "solid") as LineStyleName;
    const fill = d.fill ?? false;
    const fillColor = d.fillColor ?? color;
    const fillOpacity = d.fillOpacity ?? DEFAULT_RECT_FILL_OPACITY;
    // Compare style fields too, not just id/rect — moving a drawing's anchors isn't
    // the only way it changes: editing color/width/lineStyle via the floating
    // toolbar leaves rect untouched, and returning the stale `prev` object here
    // (a plain `setSelection(prev)` no-op) left the toolbar's own controls frozen
    // on the pre-edit values even though the canvas repainted correctly.
    setSelection((prev) => (prev && prev.id === id && prev.rect.x === rect.x && prev.rect.y === rect.y && prev.rect.w === rect.w && prev.rect.h === rect.h
      && prev.kind === d.kind && prev.color === color && prev.width === width && prev.lineStyle === lineStyle
      && prev.fill === fill && prev.fillColor === fillColor && prev.fillOpacity === fillOpacity
      ? prev
      : { id, kind: d.kind, rect, color, width, lineStyle, fill, fillColor, fillOpacity }));
  };
  useEffect(() => { refreshSelRef.current = refreshSelection; });

  const onContextMenu = (e: React.MouseEvent) => {
    if (!chartSymbol) return;
    e.preventDefault();
    const r = hostRef.current!.getBoundingClientRect();
    // x/y are host-local (for hit-testing + coordinateToPrice below); clientX/clientY
    // are viewport-relative, which is what the menu's `position: fixed` needs — mixing
    // these up puts the menu on the wrong chart when charts aren't at the viewport origin.
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const drawingId = interactionRef.current?.hitTestAt({ x, y }) ?? null;
    if (drawingId) { interactionRef.current?.select(drawingId); refreshSelection(); }
    setMenu({ x, y, clientX: e.clientX, clientY: e.clientY, drawingId });
  };
  const buildMenuItems = (m: { x: number; y: number; drawingId: string | null }): MenuEntry[] => {
    const items: MenuEntry[] = [];
    if (m.drawingId) {
      items.push({ label: "Clone", onClick: cloneSelected });
      items.push({ label: "Delete", danger: true, onClick: () => interactionRef.current?.deleteSelection() });
      items.push("separator");
    }
    items.push({ label: "Reset chart view", onClick: () => { controllerRef.current?.resetZoom(); forceRepaintRef.current = true; } });
    const price = facadeRef.current?.coordinateToPrice(m.y) ?? null;
    if(price!==null&&price>0)items.push({label:`Create price alert at $${alertPriceText(price)}…`,onClick:()=>setAlertEdit({symbol:chartSymbol,price:snapAlertPrice(price),sourceGroup:group})});
    if (price !== null) {
      const text = chartSymbol.startsWith("US.") ? formatStockChartPrice(price) : price.toFixed(2);
      items.push({ label: `Copy price ${text}`, onClick: () => void navigator.clipboard?.writeText(text) });
    }
    items.push("separator");
    items.push({ label: "Remove all drawings", danger: true, onClick: clearAllDrawings });
    items.push({ label: hideAll ? "Show all drawings" : "Hide all drawings", onClick: toggleHideAll });
    items.push("separator");
    const inWatch = stores.watchlist.has(chartSymbol);
    items.push(
      inWatch
        ? { label: `Remove ${bareSymbol(chartSymbol)} from watchlist`, danger: true,
            onClick: () => void commands.sendCommand("WatchlistRemove", { symbol: chartSymbol }) }
        : { label: `Add ${bareSymbol(chartSymbol)} to watchlist`,
            onClick: () => void commands.sendCommand("WatchlistAdd", { symbol: chartSymbol }) },
    );
    items.push("separator");
    items.push({ label: "Settings…", onClick: () => setChartSettingsOpen(true) });
    return items;
  };

  // Drives BarCloseTimer's merged price+countdown badge — and, in lockstep, LWC's
  // own last-value tag: whenever this is true the tag is suppressed (see the effect
  // below) so the badge's price row is the only thing drawn at that coordinate,
  // rather than doubling up behind it.
  const showBarCloseTimer = timeframe !== "1s" && chartSettings.barCloseTimer && isIntradayTimeframe(timeframe as Timeframe) && !!lastPriceTag && rightAxisWidth > 0;
  useEffect(() => {
    controllerRef.current?.setLastValueVisible(!showBarCloseTimer);
  }, [showBarCloseTimer]);

  // Timeframe/indicators/screenshot/settings render in PanelFrame's ledger-header
  // slot (portalled) instead of a second strip in this body — see headerSlot.ts.
  // headerSlot === undefined means no PanelFrame above (e.g. a body-level test
  // rendering ChartPanel directly): fall back to rendering inline so the controls
  // still exist in this panel's own subtree. headerSlot === null means the slot
  // provider is mounted but its DOM node hasn't attached yet — render nothing for
  // that one tick rather than flash the controls inline first.
  const headerControls = <ChartHeaderControls palette={appPalette} timeframe={timeframe}
    oneSecondAvailable={!chartSymbol.startsWith("PERP.")}
    onTimeframe={changeTimeframe} onAddIndicator={addIndicator}
    volumeAvailable={!instances.some((inst) => inst.type === "VOLUME")}
    profileAvailable={!instances.some((inst) => inst.type === "VOLUME_PROFILE")}
    onScreenshot={onScreenshot} onOpenSettings={() => setChartSettingsOpen(true)}
    crosshairSyncEnabled={crosshairSyncEnabled} onToggleCrosshairSync={toggleCrosshairSync}
    {...(group === null ? { crosshairSyncDisabledReason: "Link this chart to a Link Group to enable Crosshair Sync" } : {})}
    drawingToolsVisible={drawingToolsVisible} onToggleDrawingTools={toggleDrawingTools} />;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: chrome.bg }}>
      {headerSlot === undefined ? headerControls : headerSlot ? createPortal(headerControls, headerSlot) : null}
      <div ref={hostRef} data-testid="chart-host" tabIndex={0} style={{ flex: 1, minHeight: 0, position: "relative" }}
        onContextMenu={onContextMenu}>
        {timeframe === "1s" && secondStatus && <span role="status" style={{
          position: "absolute", zIndex: 1, bottom: 24, right: 72, color: palette.text,
          fontSize: 11, pointerEvents: "none",
        }}>{secondStatus}</span>}
        {chartSymbol ? <>
          {group === null && <ChartRank panel={config.id} symbol={chartSymbol} />}
          {drawingToolsVisible && <TVDrawingRail chrome={chrome} activeTool={activeTool} hideAll={hideAll} symbol={chartSymbol}
            alertArmed={alertArmed} onAlertTool={()=>{setAlertArmed(v=>!v);setActiveTool("select");interactionRef.current?.setTool("select");}}
            stylesReady={drawingStylesReady}
            onSelectTool={(t) => {
              setAlertArmed(false);
              if (t !== "select" && t !== "measure" && !drawingStylesReady) return;
              setActiveTool(t); interactionRef.current?.setTool(t);
            }}
            onToggleHideAll={toggleHideAll}
            hasSelection={() => interactionRef.current?.hasSelection() ?? false}
            onDeleteSelection={() => interactionRef.current?.deleteSelection()}
            onClearAll={clearAllDrawings}
            initialPos={drawingRailPos} onPosChange={(p) => { setDrawingRailPos(p); persist({ drawingRailPos: p }); }} />}
          <TVLegend chrome={chrome} symbol={chartSymbol} timeframe={timeframe} instances={instances} floatShares={floatShares} borrowStatus={borrowStatus} paneOffsets={paneOffsets}
            rightAxisWidth={rightAxisWidth} showFloat={chartSettings.showFloat} showTurnover={chartSettings.showTurnover}
            onToggleHidden={toggleIndicatorHidden} onEditIndicator={setSettingsInstanceId} onRemoveIndicator={removeIndicator}
            onClosePane={closePane} onToggleCollapsePane={togglePaneCollapsed}
            legendRef={legendRef} />
          <ChartOrderMarkers chrome={chrome} orders={execSnapshot.orders.values()} execStore={stores.exec} quoteStore={stores.quote} venue={venue} symbol={chartSymbol}
            availableCash={execSnapshot.accounts.get(venue)?.availableCash ?? 0} buyingPower={execSnapshot.accounts.get(venue)?.buyingPower ?? 0}
            pinned={group === null} sendCommand={commands.sendCommand} hostRef={hostRef} facadeRef={facadeRef}
            rightAxisWidth={rightAxisWidth} layoutRef={orderMarkerLayoutRef} chooserOpenRef={orderChooserOpenRef} config={orderConfig.config} activeTool={alertArmed?"measure":activeTool} />
          <ChartConditionalOrderEntry chrome={chrome} hostRef={hostRef} facadeRef={facadeRef} stores={stores} linkGroups={linkGroups} group={group}
            symbol={chartSymbol} config={orderConfig.config} configLoaded={orderConfig.loaded} activeTool={alertArmed?"measure":activeTool} chooserOpenRef={orderChooserOpenRef}
            sendCommand={commands.sendCommand} sendQuery={commands.sendQuery} />
          <ChartRiskEntry chrome={chrome} panelId={config.id} active={!!active} contextKey={timeframe} chartType={chartType} hostRef={hostRef} facadeRef={facadeRef} stores={stores} linkGroups={linkGroups} group={group} demandRegistry={demandRegistry}
            symbol={chartSymbol} config={orderConfig.config} configLoaded={orderConfig.loaded} globalRisk={orderConfig.globalRisk} activeTool={alertArmed?"measure":activeTool} chooserOpenRef={orderChooserOpenRef} layoutRef={riskEntryLayoutRef}
            sendCommand={commands.sendCommand} sendCommandIfOpen={commands.sendCommandIfOpen} sendQuery={commands.sendQuery} sendQueryIfOpen={commands.sendQueryIfOpen} />
          <ChartPriceAlerts key={`${chartSymbol}:${timeframe}`} store={stores.priceAlerts} commands={commands} symbol={chartSymbol} group={group} hostRef={hostRef} facadeRef={facadeRef} layoutRef={alertLayoutRef}
            rightAxisWidth={rightAxisWidth} paneHeight={paneOffsets[1]??height} enabled={activeTool==="select"&&!alertArmed} armed={alertArmed} onDisarm={()=>setAlertArmed(false)}/>
          {selection && (
            <TVFloatingToolbar key={selection.id} chrome={chrome} kind={selection.kind} rect={selection.rect} color={selection.color} width={selection.width} lineStyle={selection.lineStyle}
              fill={selection.fill} fillColor={selection.fillColor} fillOpacity={selection.fillOpacity}
              onColor={(c) => patchSelected({ color: c })} onWidth={(w) => patchSelected({ width: w })} onLineStyle={(s) => patchSelected({ lineStyle: s })}
              onFill={(value) => patchSelected({ fill: value })} onFillColor={(c) => patchSelected({ fillColor: c })} onFillOpacity={(value) => patchSelected({ fillOpacity: value })}
              onClone={cloneSelected} onDelete={() => interactionRef.current?.deleteSelection()} />
          )}
          {menu && <TVContextMenu chrome={chrome} x={menu.clientX} y={menu.clientY} items={buildMenuItems(menu)} onClose={() => setMenu(null)} />}
          {/* Keep this last so React appends it after LWC's native DOM. At z-index 1,
              it must follow the base canvas while staying below the crosshair canvas (2). */}
          {showBarCloseTimer && lastPriceTag && (
            <BarCloseTimer now={chartSymbol.startsWith("PERP.") ? Date.now : stores.marketClock.nowMs}
              symbol={chartSymbol} chrome={chrome} timeframe={timeframe} price={formatPrice(lastPriceTag.price, marketPriceDecimals(chartSymbol, lastPriceTag.price))} lastPriceY={lastPriceTag.y}
              rightAxisWidth={rightAxisWidth} paneBottom={paneOffsets[1] ?? height} up={lastPriceTag.up} />
          )}
        </> : (
          <div data-testid="chart-empty-state" style={{ height: "100%", display: "grid", placeItems: "center", color: chrome.muted, fontFamily: '"IBM Plex Sans", system-ui, sans-serif', fontSize: 12 }}>
            {monitoring ? "Waiting for Following" : "Type a symbol to load"}
          </div>
        )}
      </div>
      {settingsInstanceId && (() => {
        const inst = instances.find((i) => i.instanceId === settingsInstanceId);
        if (!inst) return null;
        return (
          <IndicatorSettingsDialog chrome={chrome} instance={inst} resolved={describeIndicator(inst, palette)}
            {...(inst.type === "VOLUME" && chartSymbol.startsWith("US.") ? { showTurnover: chartSettings.showTurnover } : {})}
            onClose={() => setSettingsInstanceId(null)} onApply={updateIndicator} />
        );
      })()}
      {chartSettingsOpen && <ChartSettingsDialog chrome={chrome} settings={chartSettings} globalVolumeOverlap={chartPreferences.volumeOverlap}
        offerTurnoverToggle={chartSymbol.startsWith("US.") && !instances.some((inst) => inst.type === "VOLUME")}
        onClose={() => setChartSettingsOpen(false)} onApply={applyChartSettings} />}
      {alertEdit&&<PriceAlertEditor {...alertEdit} commands={commands} onClose={()=>setAlertEdit(null)}/>}
    </div>
  );
}
