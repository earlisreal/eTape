import type { ChartApiFacade, LwcPriceLine, LwcSeries } from "./ChartApiFacade";
import type { AutoscaleInfo } from "lightweight-charts";
import type { Palette } from "../palette";
import { overlapVolumeColor } from "./volumeColor";
import type { Bar } from "../../wire/contract";
import { marketPriceDecimals, QUOTE_DECIMALS } from "../format";
import {
  chartOptions, candleOptions, volumeOptions, mainSeriesOptions, CANDLE_SCALE_MARGINS,
  CANDLE_SCALE_MARGINS_WITHOUT_VOLUME, CANDLE_SCALE_MARGINS_WITH_OVERLAP, NO_VOLUME_SCALE_MARGINS, VOLUME_SCALE_MARGINS,
  boundedOverlayAutoscale, OVERLAY_AUTOSCALE_FACTOR, RIGHT_OFFSET_BARS, usesBoundaryManagedFollow,
  type ChartType, type PriceRange,
} from "./chartTheme";
import { sessionAt, buildDaySegment, classify } from "./sessions";
import type { Band, DaySegment } from "./sessions";
import {
  describeIndicator, volumeColorFor, volumeIsVisible, withDefaultParams, isLocalIndicator, type IndicatorInstance,
} from "./indicatorSeries";
import { LWC_LINE_STYLE } from "./lineStyle";
import type { FillMarker } from "./diamondMarker";
import { bucketStartMs, isSecondsChart } from "./barBucket";
import type { StockSecondDay } from "../../gen/wsmsg";
import type { Timeframe } from "./barBucket";
import { timeframeToMs } from "./drawings/geometry";
import { isIntradayTimeframe } from "./barClose";
import { uiLog } from "../../logging/logger";
import { perf } from "../../perf/PerfMonitor";

export interface BarReader {
  series(symbol: string, timeframe: string): Bar[];
  latestBar?(symbol: string, timeframe: string): Bar | undefined;
  getHistoryRev?(symbol: string, timeframe: string): number;
}
// Display-only extension. This never enters BarStore or engine-facing paths.
export type DisplayBar = Bar & { synthetic?: true; dataGap?: true };
export interface VisibleExtremaAnchor { logical: number; price: number }
export interface VisibleExtremaProjection {
  high: VisibleExtremaAnchor | null;
  low: VisibleExtremaAnchor | null;
}
export interface IndicatorReader { series(instanceId: string): { timeMs: number; value: number }[] }
// IndicatorReader plus the ability to drop a series — resetForReload uses this to
// wipe the previous symbol's points instead of leaving them stranded in the shared
// store (see resetForReload). Kept separate from IndicatorReader so read-only
// consumers (e.g. legendView) aren't forced to implement reset().
export interface IndicatorController extends IndicatorReader {
  reset(instanceId: string): void;
  getRev(instanceId: string): number;
  getHistoryRev?(instanceId: string): number;
}
export interface CommandSender {
  sendCommand(name: string, args: unknown): Promise<{ status: string; value?: unknown }>;
  isConnected?(): boolean;
}

export interface ChartConfig { symbol: string; timeframe: string }
export type ManagedViewportMode = "historical" | "live" | "futureDetached";
interface Deps {
  bars: BarReader;
  indicators: IndicatorController;
  commands: CommandSender;
  stockSecondDay?: () => StockSecondDay | undefined;
  studiesReady?: () => boolean;
  bindIndicator?: (id: string, keys: ReadonlyMap<string, string>) => () => void;
  // ChartPanel owns this intent because only its input handlers know whether a
  // range change came from the user. This compatibility hook is used by the
  // 1m boundary-follow path; 10s follow is derived from visible logical slots.
  viewportMode?: () => ManagedViewportMode;
  setViewportMode?: (mode: ManagedViewportMode) => void;
  isOpenDDown?: () => boolean;
}

let nextSubscriptionId = 0;

// LWC wants seconds (UTCTimestamp); our bucketStart is an ISO string.
const toLwcTime = (bucketStart: string): number => Math.floor(Date.parse(bucketStart) / 1000);
const toLwcTimeMs = (ms: number): number => Math.floor(ms / 1000);
const nativePriceFormat = (decimals: number): { type: "price"; precision: number; minMove: number } => ({
  type: "price", precision: decimals, minMove: decimals === 4 ? 0.0001 : 0.001,
});
function latestValidClose(bars: Bar[]): number | undefined {
  for (let i = bars.length - 1; i >= 0; i--) {
    const close = bars[i].c;
    if (Number.isFinite(close) && close > 0) return close;
  }
  return undefined;
}

// Kept exported for compatibility with chart tests/consumers. Left padding is
// intentionally zero; unrestricted negative logical indexes drive older loads.
export const LEFT_PAD_BARS = 0;

// Stretch factor a "collapsed" sub-pane (e.g. MACD) is pinned to — small enough to
// read as a thin strip but non-zero so LWC never treats the pane as empty/removable.
export const COLLAPSED_STRETCH = 0.06;

export class ChartController {
  private candle!: LwcSeries;
  private postMarketLine: LwcPriceLine | null = null;
  private postMarketPrice: number | null = null;
  private volume: LwcSeries | null = null;
  private volumeOverlap = false;
  private volumeUpColor = "";
  private volumeDownColor = "";
  private lastAppliedCount = 0;             // bars applied via setData/update
  private lastAppliedKey = "";              // last bar's bucketStart|close, to detect in-progress change
  // bucketStart of the bar at index (lastAppliedCount-1) as of the last apply — an
  // anchor-identity check independent of value, so applyBars can tell a real tail
  // extension from a store snapshot that grew the series at the FRONT (deep-history
  // backfill prepending bars, or a daily series replacing a single derived bar).
  // See applyBars.
  private lastTailBucket = "";
  private lastRawCount = 0;
  private lastRawTailBucket = "";
  private lastRawTailKey = "";
  private displayedBars: DisplayBar[] = [];
  private barHistoryRev: number | undefined;
  private tenSecondDisplay: { rawCount: number; bucket: number; suspend: boolean } | undefined;
  private noTradeSuspended = false;
  private suspendedRawCount = 0;
  private suspendedRawTailBucket = "";
  private indicatorApplied = new Map<string, number>(); // per-series point count applied via setData/update
  private indicatorLastKey = new Map<string, string>(); // per-series fingerprint of the last applied point, `${timeMs}|${value}`
  // per-series timeMs of the point at index (applied-1) as of the last apply — an
  // identity check independent of value, so a same-point value revision (branch 3
  // below) doesn't look like a generation swap. See applyIndicators.
  private indicatorLastAppliedTimeMs = new Map<string, number>();
  private indicatorLastRevision = new Map<string, number>();
  private backfilled = false;
  // --- Per-call memoization (Task 3) -----------------------------------
  // applyBars' outcome for the bars it was just given — set exclusively inside
  // applyBars/setAllBars, read by refreshBarCaches (called right after applyBars
  // in sync()) so the cache-refresh logic can share the same reset/appended/
  // tailUpdated/none classification instead of re-deriving it.
  private lastBarsOp: "reset" | "appended" | "tailUpdated" | "none" = "reset";
  // The index the `grew` branch of applyBars replayed update() from (== the OLD
  // lastAppliedCount-1, captured before that field is advanced) — reused verbatim
  // by refreshBarCaches so the cache fold starts from the exact same bar the LWC
  // replay did, never a second, independently-computed index.
  private appendedFrom = 0;
  // Date.parse(bucketStart) for every bar in the currently-applied series,
  // index-aligned with it. Exposed read-only via barsMs() so other call sites
  // (e.g. the drawings primitive) can reuse it instead of re-parsing.
  private barsMsCache: number[] = [];
  // Same content bandsFromBars(bars) would produce, maintained incrementally.
  private bandsCache: Band[] = [];
  // True whenever bandsCache is NOT guaranteed to reflect the full currently-
  // loaded `bars` — i.e. it needs a from-scratch rebuild (extendBandsFrom(0, …))
  // before it can next be trusted, rather than an incremental extend. Set on
  // every "reset" (a different series may now be loaded) and on every sync where
  // sessions are inactive (see refreshBands — bandsCache maintenance is paused
  // while unused, per Finding 1's perf gate, so it can't be assumed valid once
  // reactivated). Cleared only right after a full rebuild. Starts true: nothing
  // has been built yet. See refreshBands for how this makes toggling session
  // shading back on (or switching back to an intraday timeframe), without an
  // intervening symbol/timeframe reset, still produce correct bands instead of
  // a stale/empty cache from before shading was turned off.
  private bandsCacheDirty = true;
  // bars.length as of the last refreshBarCaches call — purely a bookkeeping
  // cursor (kept in sync with lastAppliedCount); not itself consulted for any
  // branch decision, which all live on lastBarsOp/appendedFrom above.
  private cachedBarCount = 0;
  // The one calendar ET day whose boundaries are currently cached (sessions.ts).
  // Rebuilt (one Intl call) only when a bar's ms falls outside its window.
  private daySeg: DaySegment | null = null;
  // Count of buildDaySegment (Intl.DateTimeFormat) calls made during the MOST
  // RECENT sync() — reset to 0 at the top of every sync(), incremented in
  // extendBandsFrom whenever the day-segment cache misses. Temporary diagnostic
  // probe (Task 6 of the UI perf plan): lets a real device confirm the cache
  // above is actually amortizing the Intl cost (near-0 in steady state) rather
  // than trusting that by inference. Unconditional, no perf.enabled gate here —
  // incrementing an int is negligible even when nobody reads it; the gate
  // belongs at the read/report site (ChartPanel.tsx), mirroring buildTapeRows'
  // always-returned `scanned` count.
  private daySegmentBuildsThisSync = 0;
  private appliedPriceDecimals = QUOTE_DECIMALS;
  private chartType: ChartType = "candle";
  private showSessions = true;
  private gridVisible = true;
  private watermarkOn = false;
  private pendingBoundaryFollowMs: number | null = null;
  private viewportInteractionActive = false;
  // Suppressed while ChartPanel is showing its own merged price+countdown badge
  // (BarCloseTimer) so LWC's built-in tag doesn't double up behind it; restored
  // whenever the main series is recreated (setChartType) or restyled (setPalette),
  // since mainSeriesOptions() doesn't know about this override.
  private lastValueVisible = true;
  private readonly indicators = new Map<string, { inst: IndicatorInstance; series: Map<string, LwcSeries> }>();
  private readonly subscriptions = new Map<string, { id: string; unbind?: () => void }>();
  // Stretch factor a collapsed pane had before collapsing, so expanding restores it
  // instead of resetting to LWC's default of 1 (which would undo a manual resize).
  private readonly expandedStretchFactor = new Map<number, number>();

  constructor(
    private facade: ChartApiFacade,
    private palette: Palette,
    private config: ChartConfig,
    private readonly deps: Deps,
  ) {}

  mount(): void {
    this.facade.applyOptions(chartOptions(this.palette, this.config.timeframe));
    this.candle = this.facade.setMainSeries("candle", {
      ...candleOptions(this.palette), priceFormat: nativePriceFormat(this.appliedPriceDecimals),
      autoscaleInfoProvider: this.postMarketAutoscale,
    });
    this.setVolumeGeometry(false);
  }

  sync(nowMs = Date.now(), bars = this.deps.bars.series(this.config.symbol, this.config.timeframe)): void {
    this.daySegmentBuildsThisSync = 0;
    const revision = this.deps.bars.getHistoryRev?.(this.config.symbol, this.config.timeframe);
    const historyChanged = this.barHistoryRev !== undefined && revision !== this.barHistoryRev;
    this.applyPriceFormat(marketPriceDecimals(this.config.symbol, latestValidClose(bars)));
    const perpetual = this.config.symbol.startsWith("PERP.");
    const openDDown = !perpetual && this.deps.isOpenDDown?.() === true;
    if (isSecondsChart(this.config.timeframe)) {
      if (openDDown) {
        if (!this.noTradeSuspended) {
          this.noTradeSuspended = true;
          this.suspendedRawCount = bars.length;
          this.suspendedRawTailBucket = bars.at(-1)?.bucketStart ?? "";
        }
      } else if (this.noTradeSuspended && rawFlowResumed(
        bars, this.suspendedRawCount, this.suspendedRawTailBucket,
      )) {
        this.noTradeSuspended = false;
      }
    }
    const suspend = perpetual || openDDown || this.noTradeSuspended;
    const previous = this.tenSecondDisplay;
    const seconds = isSecondsChart(this.config.timeframe);
    const step = this.config.timeframe === "1s" ? 1000 : 10_000;
    const day = step === 1000 ? this.deps.stockSecondDay?.() : undefined;
    const bucket = seconds ? Math.floor(Math.min(nowMs, day?.endMs ?? nowMs) / step) * step : 0;
    let displayBars: DisplayBar[] = bars;
    let unchangedPrefix = 0;
    let correctedPrefix = false;
    if (seconds) {
      const rawTail = bars.at(-1);
      const visibleTail = this.displayedBars.at(-1);
      if (step === 1000 && revision !== undefined && !historyChanged && previous?.bucket === bucket
        && previous.rawCount === bars.length && previous.suspend === suspend && rawTail && visibleTail
        && !visibleTail.synthetic && !visibleTail.dataGap && visibleTail.bucketStart === rawTail.bucketStart
        && visibleTail.gap === rawTail.gap) {
        unchangedPrefix = this.displayedBars.length - 1;
        this.displayedBars[unchangedPrefix] = rawTail;
        displayBars = this.displayedBars;
      }
      // A tail replacement can also change the gap immediately before it.
      // Recompute from the preceding raw candle, including any hidden future
      // buckets. The store revision rules out inserts or edits before that.
      const from = previous ? previous.rawCount - 2 : -1;
      if (displayBars === bars && revision !== undefined && !historyChanged && previous && previous.suspend === suspend
        && bucket >= previous.bucket && from > 0 && bars.length >= previous.rawCount) {
        const anchor = Date.parse(bars[from].bucketStart);
        const index = lowerBoundMs(this.barsMsCache, anchor);
        if (this.barsMsCache[index] === anchor && this.displayedBars[index]?.bucketStart === bars[from].bucketStart) {
          unchangedPrefix = index;
          displayBars = this.displayedBars.slice(0, index).concat(fillSecondsSlots(bars.slice(from), nowMs, suspend, step, day));
        }
      }
      if (displayBars === bars) displayBars = fillSecondsSlots(bars, nowMs, suspend, step, day);
      if (previous && !historyChanged) {
        for (let i = unchangedPrefix; i < Math.min(this.lastAppliedCount - 1, displayBars.length); i++) {
          const old = this.displayedBars[i];
          if (!old || (displayBars[i] !== old && keyOf(displayBars[i]) !== keyOf(old))) {
            correctedPrefix = true;
            break;
          }
        }
      }
    }
    if (step === 1000 && correctedPrefix && !historyChanged && unchangedPrefix > 0
      && this.lastAppliedCount - unchangedPrefix <= 32
      && displayBars.length >= this.lastAppliedCount
      && displayBars.slice(unchangedPrefix, this.lastAppliedCount)
        .every((bar, i) => bar.bucketStart === this.displayedBars[unchangedPrefix + i].bucketStart)) {
      // A delayed real bar can replace an existing quiet slot without
      // changing the time scale. Patch only the affected historical points.
      const end = this.lastAppliedCount - 1;
      for (let i = unchangedPrefix; i < end; i++) {
        if (keyOf(displayBars[i]) === keyOf(this.displayedBars[i])) continue;
        this.candle.update(this.mainPoint(displayBars[i]), true);
        this.volume?.update(this.toVolume(displayBars[i]), true);
      }
      correctedPrefix = false;
    }
    this.applyBars(displayBars, bars, nowMs, historyChanged || correctedPrefix, unchangedPrefix);
    this.syncPostMarketLine(nowMs, bars.length > 0);
    this.reconcilePendingBoundaryFollow(nowMs);
    // A store can mutate its tail before the next paint. Drawing and
    // crosshair hit tests must still use the candles currently on screen.
    this.displayedBars = displayBars === bars ? bars.slice() : displayBars;
    this.refreshBarCaches(displayBars);
    this.barHistoryRev = revision;
    this.tenSecondDisplay = seconds && revision !== undefined ? { rawCount: bars.length, bucket, suspend } : undefined;
    this.applyIndicators();
    this.applySessions(displayBars);
  }

  private syncPostMarketLine(nowMs: number, hasDailyBars: boolean): void {
    if (this.config.timeframe !== "D" || !hasDailyBars || this.config.symbol.startsWith("PERP.")) {
      this.clearPostMarketLine();
      return;
    }
    const day = buildDaySegment(nowMs);
    if (classify(nowMs, day) !== "post") {
      this.clearPostMarketLine();
      return;
    }
    const latest = this.deps.bars.latestBar
      ? this.deps.bars.latestBar(this.config.symbol, "1m")
      : this.deps.bars.series(this.config.symbol, "1m").at(-1);
    const barMs = Date.parse(latest?.bucketStart ?? "");
    if (!latest || latest.gap || !Number.isFinite(barMs) || !Number.isFinite(latest.c) || latest.c <= 0
      || barMs < day.postMs || barMs > nowMs || barMs >= day.closeMs) {
      this.clearPostMarketLine();
      return;
    }
    if (!this.postMarketLine) {
      this.postMarketLine = this.candle.createPriceLine({
        price: latest.c, color: this.palette.accent, lineWidth: 1,
        lineStyle: LWC_LINE_STYLE.dashed, axisLabelVisible: true, title: "Post",
      });
    } else if (latest.c !== this.postMarketPrice) {
      this.postMarketLine.applyOptions({ price: latest.c });
    }
    this.postMarketPrice = latest.c;
  }

  private clearPostMarketLine(): void {
    if (this.postMarketLine) this.candle.removePriceLine(this.postMarketLine);
    this.postMarketLine = null;
    this.postMarketPrice = null;
  }

  // LWC's custom price lines do not expand autoscale on their own.
  private readonly postMarketAutoscale = (base: () => AutoscaleInfo | null): AutoscaleInfo | null => {
    const info = base();
    const price = this.postMarketPrice;
    const visible = this.facade.getVisibleLogicalRange();
    if (!info?.priceRange || price === null || (visible && visible.to < this.displayedBars.length - 1)) return info;
    return { ...info, priceRange: {
      minValue: Math.min(info.priceRange.minValue, price),
      maxValue: Math.max(info.priceRange.maxValue, price),
    } };
  };

  private applyBars(bars: DisplayBar[], rawBars: Bar[], nowMs: number, historyChanged: boolean, unchangedPrefix: number): void {
    if (bars.length === 0) return; // cold symbol — panel shows the hint, not an error
    if (!this.backfilled || historyChanged) {
      this.setAllBars(bars, rawBars, nowMs);
      return;
    }
    // Once opened, history is immutable and only the live tail should change.
    // Rebuild safely if an unexpected reconnect/correction violates that contract.
    const anchor = bars[this.lastAppliedCount - 1];
    if (!anchor || Date.parse(anchor.bucketStart) !== Date.parse(this.lastTailBucket)) {
      this.setAllBars(bars, rawBars, nowMs);
      return;
    }
    if (isSecondsChart(this.config.timeframe)) {
      if (bars.length === this.lastAppliedCount && !sameDataGapSlots(this.displayedBars, bars, unchangedPrefix)) {
        this.setAllBars(bars, rawBars, nowMs);
        return;
      }
      const rawTailKey = rawBars.length ? keyOf(rawBars[rawBars.length - 1]) : "";
      if (rawBars.length < this.lastRawCount) {
        this.setAllBars(bars, rawBars, nowMs);
        return;
      }
      if (rawBars.length > this.lastRawCount) {
        const previousTail = rawBars[this.lastRawCount - 1];
        const firstNewRaw = rawBars[this.lastRawCount];
        const displayTail = this.displayedBars.at(-1);
        // Only a clean suffix append can stay incremental. An insertion/front
        // growth, a revised old tail, or a delayed slot before the display tail
        // can alter interior display slots.
        if (!previousTail || !displayTail || firstNewRaw.gap || previousTail.bucketStart !== this.lastRawTailBucket
          || (this.config.timeframe === "10s" && keyOf(previousTail) !== this.lastRawTailKey)
          || (this.config.timeframe === "10s" && Date.parse(firstNewRaw.bucketStart) < Date.parse(displayTail.bucketStart))) {
          this.setAllBars(bars, rawBars, nowMs);
          return;
        }
      } else if (rawTailKey !== this.lastRawTailKey && bars.at(-1)?.synthetic
        && Date.parse(rawBars[rawBars.length - 1]?.bucketStart ?? "") <= bucketStartMs(nowMs, this.config.timeframe)) {
        // A corrected visible tail close carries through the No-Trade suffix.
        // Future raw bars remain hidden until their boundary.
        this.setAllBars(bars, rawBars, nowMs);
        return;
      }
    }
    const last = bars[bars.length - 1];
    const grew = bars.length > this.lastAppliedCount;
    const lastChanged = keyOf(last) !== this.lastAppliedKey;
    if (grew) {
      // Push every newly-appended bar in order — update() only appends/replaces the
      // single bar it's given, so a multi-bucket jump (backgrounded tab, missed rAF
      // tick, reconnect burst) must be replayed bar-by-bar or the gap is permanent.
      // Start one bar before `lastAppliedCount`: that bar was `last` as of the previous
      // applied state and may have itself changed (e.g. finalized) during the same
      // missed window that produced the new bars — re-flushing it is harmless/idempotent
      // if unchanged, and necessary if it did change.
      const from = Math.max(0, this.lastAppliedCount - 1);
      if (!isSorted(bars, from)) {
        // BarStore keeps its series sorted, so this should never fire — but LWC's
        // series.update() throws on a non-monotonic time, and that throw used to
        // permanently freeze this chart (Scheduler used to drop a panel on its first
        // paint error). Rebuilding via setData is always safe, so prefer a full
        // resync over ever risking that throw.
        this.setAllBars(bars, rawBars, nowMs);
        return;
      }
      const oldAppliedCount = this.lastAppliedCount;
      const appendedCount = bars.length - oldAppliedCount;
      const managedFollow = usesBoundaryManagedFollow(this.config.timeframe);
      const beforeScrollPosition = managedFollow
        ? this.facade.getScrollPosition() : null;
      const beforeLogical = managedFollow ? this.facade.getVisibleLogicalRange() : null;
      for (let i = from; i < bars.length; i++) {
        this.candle.update(this.mainPoint(bars[i]));
        this.volume?.update(this.toVolume(bars[i]));
      }
      if (this.viewportInteractionActive) {
        this.pendingBoundaryFollowMs = null;
        if (beforeLogical) this.facade.setVisibleLogicalRange(beforeLogical);
      } else if (isSecondsChart(this.config.timeframe)) {
        this.followTenSecondAppend(oldAppliedCount, appendedCount, beforeLogical);
      } else if (beforeScrollPosition !== null) {
        const mode = this.managedViewportMode(beforeScrollPosition);
        if (mode === "historical") {
          this.pendingBoundaryFollowMs = null;
          if (beforeLogical) this.facade.setVisibleLogicalRange(beforeLogical);
        } else if (mode === "futureDetached") {
          const remainingFutureGap = beforeScrollPosition - appendedCount;
          if (remainingFutureGap < RIGHT_OFFSET_BARS) {
            this.followAtBoundaryOrDefer(last.bucketStart, nowMs, beforeLogical);
          } else {
            this.pendingBoundaryFollowMs = null;
            if (beforeLogical) this.facade.setVisibleLogicalRange(beforeLogical);
          }
        } else {
          this.followAtBoundaryOrDefer(last.bucketStart, nowMs, beforeLogical);
        }
      }
      this.lastAppliedCount = bars.length;
      this.lastAppliedKey = keyOf(last);
      this.lastTailBucket = last.bucketStart;
      this.rememberRaw(rawBars);
      this.lastBarsOp = "appended";
      this.appendedFrom = from;
    } else if (lastChanged) {
      this.candle.update(this.mainPoint(last));
      this.volume?.update(this.toVolume(last));
      this.lastAppliedKey = keyOf(last);
      this.lastTailBucket = last.bucketStart;
      this.rememberRaw(rawBars);
      // Auto-follow is LWC's default when already at the right edge; never force it
      // when the user has scrolled back (honesty: don't yank their view).
      this.lastBarsOp = "tailUpdated";
    } else {
      this.lastBarsOp = "none";
    }
  }

  private setAllBars(bars: DisplayBar[], rawBars: Bar[], nowMs: number): void {
    const beforeTime = this.facade.getVisibleRange();
    const beforeLogical = this.facade.getVisibleLogicalRange();
    const managedFollow = usesBoundaryManagedFollow(this.config.timeframe);
    const beforeScrollPosition = managedFollow
      ? this.facade.getScrollPosition() : null;
    const oldLastLogical = this.lastAppliedCount - 1;
    const oldTailBucket = this.lastTailBucket;
    const sameTimeSlots = sameBucketSlots(this.displayedBars, bars);
    const confirmedDataGap = bars.some((bar) => bar.dataGap === true)
      && !this.displayedBars.some((bar) => bar.dataGap === true);
    const wasFollowingLive = oldLastLogical >= 0
      && beforeLogical !== null
      && beforeLogical.to >= oldLastLogical;
    const startedAt = performance.now();
    this.candle.setData(bars.map((b) => this.mainPoint(b)));
    perf.countSeriesReload();
    this.volume?.setData(bars.map((b) => this.toVolume(b)));
    uiLog.debug("chart setData complete", {
      symbol: this.config.symbol,
      timeframe: this.config.timeframe,
      bars: bars.length,
      elapsedMs: Math.round((performance.now() - startedAt) * 10) / 10,
    });
    if (bars.length > 0) {
      if (isSecondsChart(this.config.timeframe)) {
        this.restoreTenSecondViewport(bars, beforeTime, beforeLogical, oldLastLogical, oldTailBucket, sameTimeSlots, confirmedDataGap);
      } else if (this.viewportInteractionActive && oldLastLogical >= 0) {
        this.pendingBoundaryFollowMs = null;
        if (beforeLogical) this.facade.setVisibleLogicalRange(beforeLogical);
        else if (beforeTime) this.facade.setVisibleRange(beforeTime);
      } else if (!managedFollow) {
        if (wasFollowingLive) {
          // setData can change the logical right offset even when the latest bar
          // was visible. Restore the resting live position without resetting zoom.
          this.facade.scrollToRealTime();
        } else if (this.lastAppliedCount > 0 && beforeTime) {
          // Historical browsing must survive a rebuild unchanged.
          this.facade.setVisibleRange(beforeTime);
        } else {
          // No prior viewport to restore — a genuinely fresh load (initial mount, or
          // a symbol/timeframe switch via resetForReload's setData([]) wipe). The
          // chart/timeScale instance persists across symbol switches (ChartPanel's
          // mount effect only re-runs on [config.id]), so without this a new symbol
          // would silently inherit whatever scroll offset the PREVIOUS symbol was
          // left at. Reset to the default resting position instead: latest bar +
          // RIGHT_OFFSET_BARS of padding.
          this.facade.scrollToRealTime();
        }
      } else {
        const mode = this.lastAppliedCount === 0
          ? null
          : this.managedViewportMode(beforeScrollPosition!);
        if (mode === null) {
          this.pendingBoundaryFollowMs = null;
          this.scrollToLive();
        } else if (mode === "live") {
          this.followAtBoundaryOrDefer(bars[bars.length - 1].bucketStart, nowMs, beforeLogical);
        } else if (mode === "historical") {
          this.pendingBoundaryFollowMs = null;
          // A time range anchors history by timestamps even when older bars were
          // prepended and logical indexes shifted.
          if (beforeTime) this.facade.setVisibleRange(beforeTime);
        } else {
          // The latest bar being visible does not mean the user is following live:
          // re-anchor the old logical range at the prior tail, then let only bars
          // after that tail consume the gap. A missing tail is a generation
          // replacement, so use the conservative timestamp fallback.
          const oldTailIndex = findBucketIndex(bars, oldTailBucket);
          if (oldTailIndex < 0) {
            this.pendingBoundaryFollowMs = null;
            if (beforeTime) this.facade.setVisibleRange(beforeTime);
          } else {
            const tailAppendedCount = bars.length - 1 - oldTailIndex;
            const remainingFutureGap = beforeScrollPosition! - tailAppendedCount;
            const indexShift = oldTailIndex - oldLastLogical;
            const shiftedLogical = beforeLogical ? {
              from: beforeLogical.from + indexShift,
              to: beforeLogical.to + indexShift,
            } : null;
            if (remainingFutureGap < RIGHT_OFFSET_BARS) {
              this.followAtBoundaryOrDefer(bars[bars.length - 1].bucketStart, nowMs, shiftedLogical, beforeTime);
            } else if (shiftedLogical) {
              this.pendingBoundaryFollowMs = null;
              this.facade.setVisibleLogicalRange(shiftedLogical);
            } else if (beforeTime) {
              this.pendingBoundaryFollowMs = null;
              this.facade.setVisibleRange(beforeTime);
            }
          }
        }
      }
    }
    this.backfilled = true;
    this.lastAppliedCount = bars.length;
    this.lastAppliedKey = keyOf(bars[bars.length - 1]);
    this.lastTailBucket = bars[bars.length - 1].bucketStart;
    this.rememberRaw(rawBars);
    // Single source of truth for the "reset" outcome: setAllBars is the only
    // thing all 3 reset call sites in applyBars share, so marking it here (rather
    // than once per call site) can't drift out of sync with a future 4th site.
    this.lastBarsOp = "reset";
  }

  private followTenSecondAppend(oldAppliedCount: number, appendedCount: number, beforeLogical: { from: number; to: number } | null): void {
    if (!beforeLogical) return;
    const oldLastLogical = oldAppliedCount - 1;
    if (!logicalSlotVisible(oldLastLogical, beforeLogical)) {
      this.facade.setVisibleLogicalRange(beforeLogical);
      return;
    }
    // A deliberately created Future Buffer is consumed in place. Once four
    // empty bar-widths remain, shift by the appended slots and keep the exact
    // range width, which preserves the user's horizontal zoom.
    if (beforeLogical.to - oldLastLogical > RIGHT_OFFSET_BARS) {
      this.facade.setVisibleLogicalRange(beforeLogical);
      return;
    }
    this.facade.setVisibleLogicalRange({
      from: beforeLogical.from + appendedCount,
      to: beforeLogical.to + appendedCount,
    });
  }

  private restoreTenSecondViewport(
    bars: readonly DisplayBar[],
    beforeTime: { from: number; to: number } | null,
    beforeLogical: { from: number; to: number } | null,
    oldLastLogical: number,
    oldTailBucket: string,
    sameTimeSlots: boolean,
    confirmedDataGap: boolean,
  ): void {
    if (oldLastLogical < 0) {
      this.scrollToLive();
      return;
    }
    if (this.viewportInteractionActive) this.pendingBoundaryFollowMs = null;
    if (sameTimeSlots) {
      if (beforeLogical) this.facade.setVisibleLogicalRange(beforeLogical);
      else if (beforeTime) this.facade.setVisibleRange(beforeTime);
      return;
    }
    if (confirmedDataGap && this.config.timeframe !== "1s") {
      if (beforeLogical) this.facade.setVisibleLogicalRange(beforeLogical);
      else if (beforeTime) this.facade.setVisibleRange(beforeTime);
      return;
    }

    const oldTailIndex = findBucketIndex(bars, oldTailBucket);
    if (oldTailIndex < 0) {
      const removedTailSuffix = bars.length < this.displayedBars.length
        && bars.every((bar, i) => Date.parse(bar.bucketStart) === Date.parse(this.displayedBars[i].bucketStart));
      // A disappearing provisional suffix keeps every remaining logical anchor
      // stable. Preserve that logical range so LWC cannot fit the timestamp
      // anchors across the viewport and collapse detached future space.
      if (removedTailSuffix && beforeLogical) this.facade.setVisibleLogicalRange(beforeLogical);
      // A generation replacement has no shared tail/index anchor, so timestamps
      // remain the conservative fallback.
      else if (beforeTime) this.facade.setVisibleRange(beforeTime);
      return;
    }
    const indexShift = oldTailIndex - oldLastLogical;
    const shiftedLogical = beforeLogical ? {
      from: beforeLogical.from + indexShift,
      to: beforeLogical.to + indexShift,
    } : null;
    if (!shiftedLogical) {
      if (beforeTime) this.facade.setVisibleRange(beforeTime);
      return;
    }
    if (this.viewportInteractionActive) {
      this.facade.setVisibleLogicalRange(shiftedLogical);
      return;
    }
    if (!beforeLogical || !logicalSlotVisible(oldLastLogical, beforeLogical)) {
      this.facade.setVisibleLogicalRange(shiftedLogical);
      return;
    }

    const appendedCount = bars.length - 1 - oldTailIndex;
    if (shiftedLogical.to - oldTailIndex > RIGHT_OFFSET_BARS) {
      this.facade.setVisibleLogicalRange(shiftedLogical);
      return;
    }
    this.facade.setVisibleLogicalRange({
      from: shiftedLogical.from + appendedCount,
      to: shiftedLogical.to + appendedCount,
    });
  }

  private followAtBoundaryOrDefer(
    bucketStart: string,
    nowMs: number,
    preserveLogical: { from: number; to: number } | null,
    preserveTime: { from: number; to: number } | null = null,
  ): void {
    const followAtMs = Date.parse(bucketStart);
    if (!Number.isFinite(followAtMs) || nowMs >= followAtMs) {
      this.pendingBoundaryFollowMs = null;
      this.scrollToLive();
      return;
    }
    // Data remains exchange-time authoritative and is already painted. Only the
    // live viewport waits so its rollover matches the wall-clock countdown.
    this.pendingBoundaryFollowMs = followAtMs;
    if (preserveLogical) this.facade.setVisibleLogicalRange(preserveLogical);
    else if (preserveTime) this.facade.setVisibleRange(preserveTime);
  }

  private reconcilePendingBoundaryFollow(nowMs: number): void {
    if (this.pendingBoundaryFollowMs === null || nowMs < this.pendingBoundaryFollowMs) return;
    this.pendingBoundaryFollowMs = null;
    const stillEligible = this.deps.viewportMode
      ? true // explicit panel input cancels pending follow through noteUserViewportInteraction()
      : this.managedViewportMode(this.facade.getScrollPosition()) === "live";
    if (usesBoundaryManagedFollow(this.config.timeframe) && stillEligible) {
      this.scrollToLive();
    }
  }

  private managedViewportMode(scrollPosition: number): ManagedViewportMode {
    return this.deps.viewportMode?.() ?? classifyManagedViewport(scrollPosition);
  }

  private setViewportMode(mode: ManagedViewportMode): void {
    this.deps.setViewportMode?.(mode);
  }

  private scrollToLive(): void {
    this.pendingBoundaryFollowMs = null;
    this.setViewportMode("live");
    this.facade.scrollToRealTime();
  }

  private rememberRaw(bars: Bar[]): void {
    this.lastRawCount = bars.length;
    this.lastRawTailBucket = bars.length ? bars[bars.length - 1].bucketStart : "";
    this.lastRawTailKey = bars.length ? keyOf(bars[bars.length - 1]) : "";
  }

  // Read-only mirror of barsMsCache — Date.parse(bucketStart) for every currently-
  // applied bar, index-aligned with the BarReader's series. Lets other call sites
  // (e.g. the drawings primitive) reuse the maintained cache instead of running
  // their own O(bars) .map(Date.parse) on every paint.
  barsMs(): readonly number[] { return this.barsMsCache; }
  displayBars(): readonly DisplayBar[] { return this.displayedBars; }

  visibleProfileRange(): { fromMs: number; toMs: number } | null {
    const range = this.facade.getVisibleLogicalRange();
    if (!isIntradayTimeframe(this.config.timeframe as Timeframe) || !range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return null;
    const from = Math.max(0, Math.floor(range.from));
    const to = Math.min(this.barsMsCache.length-1, Math.ceil(range.to));
    if (from > to) return null;
    return { fromMs: this.barsMsCache[from], toMs: this.barsMsCache[to]+timeframeToMs(this.config.timeframe as Timeframe) };
  }

  visibleExtrema(): VisibleExtremaProjection {
    const range = this.facade.getVisibleLogicalRange();
    const bars = this.displayedBars;
    if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to) || bars.length === 0) {
      return { high: null, low: null };
    }
    const from = Math.max(0, Math.floor(range.from));
    const to = Math.min(bars.length - 1, Math.ceil(range.to));
    if (from > to) return { high: null, low: null };

    const closeOnly = this.usesCloseValues();
    let high: VisibleExtremaAnchor | null = null;
    let low: VisibleExtremaAnchor | null = null;
    for (let logical = from; logical <= to; logical++) {
      const bar = bars[logical];
      if (bar.synthetic || bar.dataGap) continue;
      if (closeOnly) {
        if (!Number.isFinite(bar.c)) continue;
        if (!high || bar.c >= high.price) high = { logical, price: bar.c };
        if (!low || bar.c <= low.price) low = { logical, price: bar.c };
        continue;
      }
      if (Number.isFinite(bar.h) && (!high || bar.h >= high.price)) high = { logical, price: bar.h };
      if (Number.isFinite(bar.l) && (!low || bar.l <= low.price)) low = { logical, price: bar.l };
    }
    return { high, low };
  }

  priceFormatDecimals(): number { return this.appliedPriceDecimals; }

  // bars.length as of the last refreshBarCaches call — a bookkeeping cursor kept
  // in sync with lastAppliedCount, exposed so tests can assert the caches never
  // silently fall behind the applied series (no branch decision consults it —
  // those all key off lastBarsOp/appendedFrom instead).
  barsCached(): number { return this.cachedBarCount; }

  // Diagnostic-only (Task 6): how many times buildDaySegment's Intl call
  // actually ran during the most recent sync() — ~0 in steady state once the
  // day-segment cache above is being hit, versus roughly one per bar before it
  // existed. Read by ChartPanel, itself guarded behind perf.enabled, and
  // reported to the shared PerfMonitor singleton so a live re-measurement can
  // prove the fix rather than infer it from paint duration alone.
  lastSyncDaySegmentBuilds(): number { return this.daySegmentBuildsThisSync; }

  // Refreshes barsMsCache/bandsCache
  // to match `bars` exactly, sharing lastBarsOp/appendedFrom (just set by
  // applyBars, above) so every cache advances from the SAME notion of "what's
  // new" as the LWC replay did — never a second, independently-computed cursor.
  //
  // Contract (holds after this returns, for every reset/appended/tailUpdated/none
  // sequence): barsMsCache deep-equals bars.map(b => Date.parse(b.bucketStart));
  // bandsCache deep-equals bandsFromBars(bars) -- but ONLY while sessions are
  // active (see refreshBands' gate, Finding 1). See ChartController.test.ts's
  // equivalence tests.
  private refreshBarCaches(bars: DisplayBar[]): void {
    if (bars.length === 0) return; // nothing to cache; resetForReload already cleared everything
    switch (this.lastBarsOp) {
      case "reset":
        this.barsMsCache = bars.map((b) => Date.parse(b.bucketStart));
        // A reset may have loaded an entirely different series (new symbol/
        // timeframe, or a front-growth rebuild) — whatever bandsCache/dirty
        // state carried over from before is meaningless against it. Force
        // refreshBands to do a full from-scratch rebuild below, unconditionally
        // (not just when the PREVIOUS state happened to be dirty already).
        this.bandsCacheDirty = true;
        break;
      case "appended": {
        const from = this.appendedFrom;
        // Re-parse from `from` (not just the genuinely-new tail): the bar at
        // `from` was `last` as of the previous apply and may have itself changed
        // (e.g. finalized) during the same missed window that produced the new
        // bars — mirrors applyBars' own re-flush-from-`from` rationale. bucketStart
        // is immutable per bar identity, so this re-parse is a no-op value-wise
        // when unchanged, and necessary when the bar object was swapped for a
        // revised one anyway (harmless either way).
        for (let i = from; i < bars.length; i++) {
          const ms = Date.parse(bars[i].bucketStart);
          if (i < this.barsMsCache.length) this.barsMsCache[i] = ms;
          else this.barsMsCache.push(ms);
        }
        break;
      }
      case "tailUpdated":
      case "none":
        // Every existing bar's bucketStart (hence its ms and session) is
        // unchanged — nothing to refresh.
        break;
    }
    this.refreshBands(bars);
    this.cachedBarCount = bars.length;
  }

  // Builds/extends bandsCache — but ONLY when applySessions will actually read
  // it (same gate it uses: an intraday timeframe with session shading on). On a
  // Daily chart with years of history, or an intraday chart with shading
  // manually switched off, applySessions immediately discards bandsCache in
  // favor of an empty array — so maintaining it on every reset/appended sync
  // (each bar potentially costing an Intl.DateTimeFormat call via
  // buildDaySegment) was pure waste. Finding 1 of the follow-up review.
  //
  // bandsCacheDirty tracks whether the cache is trustworthy for a full-history
  // read: set on every "reset" (a different series may now be loaded) and
  // whenever sessions are inactive (maintenance is paused while unused, so a
  // stale/short cache from before deactivation can't be assumed valid once
  // reactivated). Consulted here, not just written: whenever sessions ARE
  // active and the cache is dirty, this rebuilds from scratch over the FULL
  // `bars` regardless of lastBarsOp — covering "reset" (needs a full rebuild
  // anyway) AND, crucially, session shading (or the timeframe) having just been
  // switched back on with no bar change at all (lastBarsOp "tailUpdated"/"none")
  // — the toggle-back-on scenario this gate must not regress. Only once the
  // cache is known-fresh does an "appended" sync fall back to the cheaper
  // incremental extend.
  private refreshBands(bars: DisplayBar[]): void {
    const sessionsActive = !["D", "W", "M"].includes(this.config.timeframe) && this.showSessions;
    if (!sessionsActive) { this.bandsCacheDirty = true; return; }
    if (this.bandsCacheDirty) {
      this.daySeg = null;
      this.bandsCache = [];
      this.extendBandsFrom(0, bars);
      this.bandsCacheDirty = false;
      return;
    }
    if (this.lastBarsOp === "appended") this.extendBandsFrom(this.appendedFrom, bars);
    // tailUpdated/none: every existing bar's bucketStart (hence its session) is
    // unchanged — nothing to extend.
  }

  // Extends bandsCache (assumed to already correctly cover bars[0 .. from-1], or
  // to be empty when from === 0) through bars[from .. bars.length-1]. Mirrors
  // bandsFromBars' exact run-detection/edge semantics — see its comment — one
  // bar at a time using the already-parsed barsMsCache instead of re-parsing.
  private extendBandsFrom(from: number, bars: DisplayBar[]): void {
    const stockDay = this.config.timeframe === "1s" ? this.deps.stockSecondDay?.() : undefined;
    for (let i = from; i < bars.length; i++) {
      const ms = this.barsMsCache[i];
      if (!this.daySeg || ms < this.daySeg.dayStartMs || ms >= this.daySeg.dayEndMs) {
        this.daySeg = buildDaySegment(ms);
        this.daySegmentBuildsThisSync++;
      }
      const session = stockDay ? stockSecondPhase(ms, stockDay) : classify(ms, this.daySeg);
      const cur = this.bandsCache[this.bandsCache.length - 1];
      if (!cur || cur.session !== session) {
        if (cur) cur.endMs = ms; // close the previous run at this bar
        this.bandsCache.push({ startMs: ms, endMs: ms, session });
      }
      // else: still inside the same run — nothing to record per-bar, only run
      // boundaries are stored (mirrors bandsFromBars' `continue`).
    }
    // The final band's end is the LAST bar's own time, not lastBar+span (see
    // bandsFromBars) — reasserted every call so a same-session bar that merely
    // extends the current run still advances the open band's end.
    if (bars.length > 0) {
      const lastBand = this.bandsCache[this.bandsCache.length - 1];
      if (lastBand) lastBand.endMs = this.barsMsCache[bars.length - 1];
    }
  }

  private applyIndicators(): void {
    if (this.deps.studiesReady?.() === false) return;
    for (const { inst, series } of this.indicators.values()) {
      if (isLocalIndicator(inst.type)) continue;
      const descriptors = describeIndicator(inst, this.palette);
      for (const d of descriptors) {
        const s = series.get(d.key);
        if (!s) continue;
        // For MACD's multi-series the engine streams each sub-series under its own
        // instanceId suffix; single-series indicators use the base instanceId.
        const revision = this.deps.indicators.getRev(d.key);
        const historyRevision = this.deps.indicators.getHistoryRev?.(d.key);
        const appliedRevision = this.indicatorLastRevision.get(d.key);
        if (historyRevision !== undefined && appliedRevision === revision) continue;
        const points = this.deps.indicators.series(d.key);
        const applied = this.indicatorApplied.get(d.key) ?? 0;
        const last = points[points.length - 1];
        const lastKey = last ? `${last.timeMs}|${last.value}` : "";
        // The store is keyed purely by instanceId, not (instanceId, symbol, timeframe)
        // — a rapid re-subscribe (e.g. clicking 1m/5m repeatedly) can land a snapshot
        // for a whole different bucket grid while `applied` still reflects the
        // previous timeframe's count. A same-or-greater length is then just a
        // coincidence, not a real continuation, so verify the point already sitting
        // at index (applied-1) is still THAT point (by time, ignoring value so an
        // in-progress revision doesn't trip this) before trusting update()'s
        // append-in-place. LWC's update() throws ("Cannot update oldest data") on a
        // time that goes backwards relative to what it already has — and a painter
        // that throws MAX_CONSECUTIVE_FAILURES times in a row (Scheduler) gets its
        // whole chart torn down, not just this series, which is why a rapid-switch
        // session used to eventually lose the candles too.
        const continues = applied > 0 && points.length >= applied
          && points[applied - 1]?.timeMs === this.indicatorLastAppliedTimeMs.get(d.key);
        // Reconcile a correction even if another delta also changed the tail
        // before this chart's next paint.
        const historicalCorrection = appliedRevision !== undefined && (historyRevision !== undefined
          ? historyRevision > appliedRevision
          : revision !== appliedRevision && points.length === applied && continues
            && lastKey === this.indicatorLastKey.get(d.key));
        if (applied === 0 || points.length < applied || !continues || historicalCorrection) {
          // First application, the series shrank (e.g. a full recompute produced
          // fewer points), or the store handed back a different generation —
          // only setData() is safe.
          s.setData(points.map((p) => ({ time: toLwcTimeMs(p.timeMs), value: p.value })));
          perf.countSeriesReload();
        } else if (points.length > applied) {
          // Re-flush from one index before `applied`: that point was `last` as of the
          // previous applied state and may have been revised (in-progress-bar upsert)
          // during the same missed rAF-coalesced window that also appended new points —
          // re-flushing it is harmless/idempotent if unchanged, and necessary if it
          // did change (mirrors applyBars's identical race-window guard).
          for (let i = Math.max(0, applied - 1); i < points.length; i++) {
            s.update({ time: toLwcTimeMs(points[i].timeMs), value: points[i].value });
          }
        } else if (last && lastKey !== this.indicatorLastKey.get(d.key)) {
          // Same length, but the last point's value changed in place — the
          // in-progress-bar revision case (IndicatorStore upserts, doesn't append).
          s.update({ time: toLwcTimeMs(last.timeMs), value: last.value });
        }
        this.indicatorApplied.set(d.key, points.length);
        this.indicatorLastKey.set(d.key, lastKey);
        this.indicatorLastRevision.set(d.key, revision);
        if (last) this.indicatorLastAppliedTimeMs.set(d.key, last.timeMs);
        else this.indicatorLastAppliedTimeMs.delete(d.key);
      }
    }
  }

  // Bands are built from the loaded bars' own bucketStart times, not fixed
  // wall-clock session boundaries (sessions.ts's sessionBands): the session
  // primitive resolves each band edge via LWC's timeToCoordinate, which returns
  // null unless the edge is an EXACT bar time. Wall-clock boundaries (04:00,
  // 09:30, 16:00, 20:00 ET) only land on a real bar when the timeframe's bucket
  // grid happens to include them — true for 10s/1m (midnight-anchored) and
  // 5m/15m/30m (09:30-anchored, still an exact multiple of 04:00), but NEVER
  // true for 60m (09:30-anchored: pre-market buckets fall at 03:30/04:30/…, so
  // 04:00 is never a bucket start) — that mismatch silently dropped the whole
  // band, leaving 60m unshaded. Deriving edges from the bars themselves makes
  // every edge a real bar time on every timeframe.
  private applySessions(bars: Bar[]): void {
    const intraday = !["D", "W", "M"].includes(this.config.timeframe);
    if (!intraday || bars.length === 0 || !this.showSessions || this.config.symbol.startsWith("PERP.")) {
      this.facade.setSessionBands([]);
      return;
    }
    // bandsCache is refreshed (by refreshBarCaches, from sync()) to always match
    // what bandsFromBars(bars) would produce from scratch — see the equivalence
    // tests in ChartController.test.ts. bandsFromBars itself is kept below,
    // unused by production code now, as the from-scratch reference those tests
    // compare against.
    this.facade.setSessionBands(this.bandsCache);
  }

  private volumeIndicator(): IndicatorInstance | null {
    for (const { inst } of this.indicators.values()) if (inst.type === "VOLUME") return inst;
    return null;
  }

  private setVolumeGeometry(visible: boolean): void {
    const scaleMargins = !visible ? CANDLE_SCALE_MARGINS_WITHOUT_VOLUME
      : this.volumeOverlap ? CANDLE_SCALE_MARGINS_WITH_OVERLAP : CANDLE_SCALE_MARGINS;
    this.facade.applyOptions({ rightPriceScale: { scaleMargins } });
    this.facade.setPriceScaleMargins("", visible ? VOLUME_SCALE_MARGINS : NO_VOLUME_SCALE_MARGINS);
  }

  private toVolume(b: DisplayBar): object {
    if (b.synthetic || b.dataGap) return { time: toLwcTime(b.bucketStart) };
    return { time: toLwcTime(b.bucketStart), value: b.v, color: b.c >= b.o ? this.volumeUpColor : this.volumeDownColor };
  }

  private refreshVolumeColors(): void {
    const inst = this.volumeIndicator();
    const up = inst ? volumeColorFor(inst, this.palette, true) : this.palette.volUp;
    const down = inst ? volumeColorFor(inst, this.palette, false) : this.palette.volDown;
    this.volumeUpColor = this.volumeOverlap ? overlapVolumeColor(up) : up;
    this.volumeDownColor = this.volumeOverlap ? overlapVolumeColor(down) : down;
  }

  setVolumeOverlap(on: boolean): void {
    if (this.volumeOverlap === on) return;
    this.volumeOverlap = on;
    this.refreshVolumeColors();
    this.volume?.setData(this.displayedBars.map((b) => this.toVolume(b)));
    const inst = this.volumeIndicator();
    this.setVolumeGeometry(inst ? volumeIsVisible(inst) : false);
  }

  addIndicator(inst: IndicatorInstance): void {
    // Resolve any unset params to catalog defaults so the engine always gets a
    // complete param set (and the stored instance matches what's rendered).
    const resolved: IndicatorInstance = { ...inst, params: withDefaultParams(inst.type, inst.params) };
    if (resolved.type === "VOLUME_PROFILE") {
      if ([...this.indicators.values()].some((entry) => entry.inst.type === "VOLUME_PROFILE")) return;
      this.indicators.set(resolved.instanceId, { inst: resolved, series: new Map() });
      return;
    }
    if (resolved.type === "VOLUME") {
      if (this.volumeIndicator()) return;
      const series = new Map<string, LwcSeries>();
      for (const d of describeIndicator(resolved, this.palette)) {
        series.set(d.key, this.facade.addSeries("histogram", {
          color: d.color,
          priceScaleId: "",
          priceLineVisible: false,
          lastValueVisible: false,
          visible: volumeIsVisible(resolved),
        }, 0));
      }
      this.indicators.set(resolved.instanceId, { inst: resolved, series });
      this.volume = series.get(resolved.instanceId) ?? null;
      this.refreshVolumeColors();
      this.volume?.setData(this.displayedBars.map((b) => this.toVolume(b)));
      this.setVolumeGeometry(volumeIsVisible(resolved));
      this.liftCandleToTop();
      return;
    }
    const series = new Map<string, LwcSeries>();
    for (const d of describeIndicator(resolved, this.palette)) {
      series.set(d.key, this.facade.addSeries(d.kind === "histogram" ? "histogram" : "line",
        {
          color: d.color,
          priceScaleId: d.paneIndex === 0 && d.kind === "histogram" ? "" : undefined,
          // Studies read as reference lines, not standalone series — no chart-spanning
          // last-value price line (TradingView doesn't draw one for overlay indicators).
          priceLineVisible: false,
          // No highlighted last-value box on the price axis either — only the candle
          // (the main series, set up separately via candleOptions) keeps that.
          lastValueVisible: false,
          visible: !(resolved.hidden ?? false) && !d.hidden && !(resolved.collapsed ?? false),
          // No crosshair dot riding the study lines (TV doesn't draw one for
          // overlay indicators; the crosshair itself is free-moving — chartTheme).
          ...(d.kind === "line" ? { lineWidth: d.width, lineStyle: LWC_LINE_STYLE[d.lineStyle], crosshairMarkerVisible: false } : {}),
          // Main-pane overlay lines (EMA/SMA/VWAP) share the candle price scale, bounded
          // to OVERLAY_AUTOSCALE_FACTORx the visible candle range (chartTheme's
          // boundedOverlayAutoscale) so a far-off value stays visible without crushing
          // the candles. MACD's sub-pane lines (paneIndex 1) are excluded: they must
          // autoscale their own pane.
          ...(d.kind === "line" && d.paneIndex === 0
            ? { autoscaleInfoProvider: boundedOverlayAutoscale(() => this.visibleCandleRange(), OVERLAY_AUTOSCALE_FACTOR) }
            : {}),
        }, d.paneIndex));
    }
    this.indicators.set(resolved.instanceId, { inst: resolved, series });
    this.subscribeIndicator(resolved);
    this.liftCandleToTop();
  }

  // Keep the candle painted over main-pane overlay indicators (VWAP/EMA/SMA).
  // LWC draws series within a pane by ascending seriesOrder index — the candle
  // is created first (order 0) and every later indicator would otherwise sit on
  // top of it. Setting an out-of-range index clamps to the current top slot, and
  // since removing a series can recalc indices, both addIndicator and
  // removeIndicator re-assert this.
  private liftCandleToTop(): void {
    this.candle.setSeriesOrder(Number.MAX_SAFE_INTEGER);
  }

  private subscribeIndicator(inst: IndicatorInstance): void {
    if (this.deps.commands.isConnected?.() === false || this.subscriptions.has(inst.instanceId)) return;
    const id = `${inst.instanceId}~${++nextSubscriptionId}`;
    const wireSeries = describeIndicator({ ...inst, instanceId: id }, this.palette);
    const keys = new Map(describeIndicator(inst, this.palette).map((series, index) => [wireSeries[index].key, series.key]));
    const unbind = this.deps.bindIndicator?.(id, keys);
    this.subscriptions.set(inst.instanceId, { id, ...(unbind ? { unbind } : {}) });
    void this.deps.commands.sendCommand("SubscribeIndicator", {
      instanceId: id, symbol: this.config.symbol, timeframe: this.config.timeframe,
      type: inst.type, params: inst.params,
    });
  }

  private releaseIndicator(instanceId: string): void {
    const subscription = this.subscriptions.get(instanceId);
    if (!subscription) return;
    this.subscriptions.delete(instanceId);
    subscription.unbind?.();
    if (this.deps.commands.isConnected?.() !== false) {
      void this.deps.commands.sendCommand("UnsubscribeIndicator", { instanceId: subscription.id });
    }
  }

  resubscribeIndicators(): void {
    for (const { inst } of this.indicators.values()) {
      if (!isLocalIndicator(inst.type)) this.subscribeIndicator(inst);
    }
  }

  removeIndicator(instanceId: string): void {
    const entry = this.indicators.get(instanceId);
    if (!entry) return;
    for (const s of entry.series.values()) this.facade.removeSeries(s);
    for (const k of entry.series.keys()) {
      this.indicatorApplied.delete(k);
      this.indicatorLastKey.delete(k);
      this.indicatorLastAppliedTimeMs.delete(k);
      this.indicatorLastRevision.delete(k);
    }
    this.indicators.delete(instanceId);
    if (entry.inst.type === "VOLUME") {
      this.volume = null;
      this.setVolumeGeometry(false);
    } else if (!isLocalIndicator(entry.inst.type)) {
      this.releaseIndicator(instanceId);
      for (const key of entry.series.keys()) this.deps.indicators.reset(key);
    }
    this.liftCandleToTop();
  }

  // Apply an edited instance. A param change re-subscribes (the engine recomputes
  // the series); a style-only change (color/width/lineStyle/hidden) just re-applies
  // each slot's options in place — no re-subscribe, so the line doesn't blink.
  updateIndicator(inst: IndicatorInstance): void {
    const existing = this.indicators.get(inst.instanceId);
    if (!existing) { this.addIndicator(inst); return; }
    const next: IndicatorInstance = { ...inst, params: withDefaultParams(inst.type, inst.params) };
    if (JSON.stringify(existing.inst.params) !== JSON.stringify(next.params)) {
      this.removeIndicator(inst.instanceId);
      this.addIndicator(next);
      return;
    }
    if (next.type === "VOLUME") {
      existing.inst = next;
      const visible = volumeIsVisible(next);
      for (const d of describeIndicator(next, this.palette)) {
        existing.series.get(d.key)?.applyOptions({ visible });
      }
      this.volume = existing.series.get(next.instanceId) ?? null;
      this.refreshVolumeColors();
      this.volume?.setData(this.displayedBars.map((b) => this.toVolume(b)));
      this.setVolumeGeometry(visible);
      return;
    }
    existing.inst = next; // params unchanged → style/visibility only, applied in place (no re-subscribe)
    const hidden = next.hidden ?? false;
    const collapsed = next.collapsed ?? false;
    for (const d of describeIndicator(next, this.palette)) {
      existing.series.get(d.key)?.applyOptions({
        color: d.color,
        visible: !hidden && !d.hidden && !collapsed,
        ...(d.kind === "line" ? { lineWidth: d.width, lineStyle: LWC_LINE_STYLE[d.lineStyle] } : {}),
      });
    }
  }

  setSymbol(symbol: string): void { this.setSelection(symbol, this.config.timeframe); }
  reloadSelection(): void { this.resetForReload(); }
  setTimeframe(timeframe: string): void { this.setSelection(this.config.symbol, timeframe); }
  setSelection(symbol: string, timeframe: string): void {
    const timeframeChanged = timeframe !== this.config.timeframe;
    if (!timeframeChanged && symbol === this.config.symbol) return;
    this.config = { symbol, timeframe };
    if (timeframeChanged) {
      this.facade.applyOptions(chartOptions(this.palette, timeframe));
      const volume = this.volumeIndicator();
      this.setVolumeGeometry(volume ? volumeIsVisible(volume) : false);
    }
    this.resetForReload();
  }

  clearIndicatorSubscriptions(): void {
    this.indicatorApplied.clear();
    this.indicatorLastKey.clear();
    this.indicatorLastAppliedTimeMs.clear();
    this.indicatorLastRevision.clear();
    for (const { inst, series } of this.indicators.values()) {
      if (isLocalIndicator(inst.type)) continue;
      this.releaseIndicator(inst.instanceId);
      for (const [key, plot] of series) {
        this.deps.indicators.reset(key);
        plot.setData([]);
      }
    }
  }

  private applyPriceFormat(decimals: number): void {
    if (decimals === this.appliedPriceDecimals) return;
    this.appliedPriceDecimals = decimals;
    this.candle.applyOptions({ priceFormat: nativePriceFormat(decimals) });
  }

  private resetForReload(): void {
    this.clearPostMarketLine();
    this.backfilled = false;
    this.lastAppliedCount = 0;
    this.lastAppliedKey = "";
    this.lastTailBucket = "";
    this.lastRawCount = 0;
    this.lastRawTailBucket = "";
    this.lastRawTailKey = "";
    this.noTradeSuspended = false;
    this.suspendedRawCount = 0;
    this.suspendedRawTailBucket = "";
    this.pendingBoundaryFollowMs = null;
    this.viewportInteractionActive = false;
    this.displayedBars = [];
    this.barHistoryRev = undefined;
    this.tenSecondDisplay = undefined;
    this.barsMsCache = [];
    this.bandsCache = [];
    this.cachedBarCount = 0;
    this.daySeg = null;
    this.lastBarsOp = "reset";
    this.appendedFrom = 0;
    // Wipe the previous (symbol, timeframe)'s bars immediately — otherwise a
    // switch to a series that's empty or slow to arrive (e.g. Daily -> a cold
    // 1m symbol) leaves the old timeframe's candles frozen on screen forever
    // (applyBars early-returns on an empty series, so it would never clear them).
    this.applyPriceFormat(QUOTE_DECIMALS);
    this.candle.setData([]);
    this.volume?.setData([]);
    this.facade.setSessionBands([]);
    this.clearIndicatorSubscriptions();
    this.resubscribeIndicators();
    if (this.watermarkOn) this.facade.setWatermark(bareSymbol(this.config.symbol));
  }

  setPalette(p: Palette): void {
    this.palette = p;
    this.refreshVolumeColors();
    this.postMarketLine?.applyOptions({ color: p.accent });
    this.facade.applyOptions(chartOptions(p, this.config.timeframe));
    this.candle.applyOptions(mainSeriesOptions(this.chartType, p));
    this.candle.applyOptions({ lastValueVisible: this.lastValueVisible });
    if (this.volume) {
      const volume = this.volumeIndicator();
      this.volume.applyOptions({ ...volumeOptions(p), visible: volume ? volumeIsVisible(volume) : false });
      this.volume.setData(this.displayedBars.map((b) => this.toVolume(b)));
    }
    for (const { inst, series } of this.indicators.values()) {
      for (const d of describeIndicator(inst, p)) {
        if (inst.type === "VOLUME") continue;
        series.get(d.key)?.applyOptions({ color: d.color });
      }
    }
    this.setVolumeGeometry(this.volumeIndicator() ? volumeIsVisible(this.volumeIndicator()!) : false);
    this.applyGrid();
  }

  // Main-series data point matched to the active chart type: OHLC for candle/bar,
  // single close value for line/area (LWC line/area series read `.value`).
  private mainPoint(b: DisplayBar): object {
    if (b.dataGap) return { time: toLwcTime(b.bucketStart) };
    return this.usesCloseValues()
      ? { time: toLwcTime(b.bucketStart), value: b.c }
      : toCandle(b);
  }

  private usesCloseValues(): boolean { return this.chartType === "line" || this.chartType === "area"; }

  private visibleCandleRange(): PriceRange | null {
    const range = this.facade.getVisibleLogicalRange();
    if (!range) return null;
    const bars = this.displayedBars;
    const from = Math.max(0, Math.floor(range.from));
    const to = Math.min(bars.length - 1, Math.ceil(range.to));
    return from <= to ? candleRangeOf(bars.slice(from, to + 1)) : null;
  }

  setChartType(type: ChartType): void {
    if (type === this.chartType) return;
    this.clearPostMarketLine();
    this.chartType = type;
    this.candle = this.facade.setMainSeries(type, {
      ...mainSeriesOptions(type, this.palette), priceFormat: nativePriceFormat(this.appliedPriceDecimals),
      autoscaleInfoProvider: this.postMarketAutoscale,
    });
    this.candle.applyOptions({ lastValueVisible: this.lastValueVisible });
    // Force a full re-seed of the new series on the next sync().
    this.backfilled = false;
    this.lastAppliedCount = 0;
    this.lastAppliedKey = "";
    this.lastTailBucket = "";
    this.lastRawCount = 0;
    this.lastRawTailBucket = "";
    this.lastRawTailKey = "";
    this.noTradeSuspended = false;
    this.suspendedRawCount = 0;
    this.suspendedRawTailBucket = "";
    this.pendingBoundaryFollowMs = null;
    this.viewportInteractionActive = false;
    this.displayedBars = [];
    this.barHistoryRev = undefined;
    this.tenSecondDisplay = undefined;
    this.barsMsCache = [];
    this.bandsCache = [];
    this.cachedBarCount = 0;
    this.daySeg = null;
    this.lastBarsOp = "reset";
    this.appendedFrom = 0;
    this.liftCandleToTop();
    const volume = this.volumeIndicator();
    this.setVolumeGeometry(volume ? volumeIsVisible(volume) : false);
  }

  setFills(markers: FillMarker[]): void { this.facade.setFillMarkers(markers); }
  setShowSessions(on: boolean): void { this.showSessions = on; }
  setGrid(on: boolean): void { this.gridVisible = on; this.applyGrid(); }
  setLastValueVisible(on: boolean): void { this.lastValueVisible = on; this.candle.applyOptions({ lastValueVisible: on }); }
  setWatermark(on: boolean): void { this.watermarkOn = on; this.facade.setWatermark(on ? bareSymbol(this.config.symbol) : null); }

  private applyGrid(): void {
    this.facade.applyOptions({ grid: { vertLines: { visible: this.gridVisible }, horzLines: { visible: this.gridVisible } } });
  }

  // Collapse a sub-pane (e.g. MACD) to a thin strip, or restore its prior size.
  // Collapsing remembers the current stretch factor only if it's not already at/below
  // the collapsed floor, so repeated collapse calls don't overwrite the remembered
  // expanded size with the collapsed one.
  //
  // Collapsing also hides every series living in that pane — only the (DOM, separate)
  // legend stays visible, per the "collapse should hide the drawing" behavior — and
  // restores each series to its normal (hidden/per-slot-hidden-aware) visibility on
  // expand. `entry.inst.collapsed` is kept in sync so a later updateIndicator (e.g. a
  // style-only edit made while collapsed) doesn't accidentally re-show it.
  setPaneCollapsed(paneIndex: number, collapsed: boolean): void {
    if (collapsed) {
      const cur = this.facade.paneStretchFactor(paneIndex);
      if (cur > COLLAPSED_STRETCH) this.expandedStretchFactor.set(paneIndex, cur);
      this.facade.setPaneStretchFactor(paneIndex, COLLAPSED_STRETCH);
    } else {
      this.facade.setPaneStretchFactor(paneIndex, this.expandedStretchFactor.get(paneIndex) ?? 1);
    }
    for (const entry of this.indicators.values()) {
      let inPane = false;
      for (const d of describeIndicator(entry.inst, this.palette)) {
        if (d.paneIndex !== paneIndex) continue;
        inPane = true;
        const hidden = entry.inst.hidden ?? false;
        entry.series.get(d.key)?.applyOptions({ visible: !hidden && !d.hidden && !collapsed });
      }
      if (inPane) entry.inst = { ...entry.inst, collapsed };
    }
  }

  resize(w: number, h: number): void { this.facade.resize(w, h); }
  noteUserViewportInteraction(active = false): void {
    if (!usesBoundaryManagedFollow(this.config.timeframe)) return;
    this.viewportInteractionActive = active;
    const mode = classifyManagedViewport(this.facade.getScrollPosition());
    this.setViewportMode(mode);
    if (active || mode !== "live") this.pendingBoundaryFollowMs = null;
  }
  resetZoom(): void { this.setViewportMode("live"); this.facade.resetTimeScale(); this.facade.resetPriceScale(); }
  dispose(): void {
    this.pendingBoundaryFollowMs = null;
    this.clearPostMarketLine();
    for (const id of [...this.indicators.keys()]) this.removeIndicator(id);
    this.facade.remove();
  }
}

function keyOf(b: DisplayBar): string { return `${b.bucketStart}|${b.o}|${b.c}|${b.h}|${b.l}|${b.v}|${b.inProgress}|${b.synthetic === true}|${b.gap === true}|${b.dataGap === true}|${b.volumeOnly === true}`; }
function bareSymbol(s: string): string { return s.replace(/^US\./, ""); }
// Whether bars[from..] is non-decreasing by bucketStart — the property update()'s
// bar-by-bar replay depends on to never hand Lightweight Charts a time that goes
// backwards relative to what it was already given.
function isSorted(bars: Bar[], from: number): boolean {
  for (let i = Math.max(from, 1); i < bars.length; i++) {
    if (bars[i].bucketStart < bars[i - 1].bucketStart) return false;
  }
  return true;
}
function classifyManagedViewport(scrollPosition: number): ManagedViewportMode {
  if (scrollPosition < 0) return "historical";
  return scrollPosition <= RIGHT_OFFSET_BARS ? "live" : "futureDetached";
}
function findBucketIndex(bars: readonly DisplayBar[], bucketStart: string): number {
  const targetMs = Date.parse(bucketStart);
  for (let i = bars.length - 1; i >= 0; i--) {
    const candidateMs = Date.parse(bars[i].bucketStart);
    if ((Number.isFinite(targetMs) && candidateMs === targetMs)
      || (!Number.isFinite(targetMs) && bars[i].bucketStart === bucketStart)) return i;
  }
  return -1;
}
function sameBucketSlots(previous: readonly DisplayBar[], next: readonly DisplayBar[]): boolean {
  return previous.length === next.length && previous.every((bar, i) => Date.parse(bar.bucketStart) === Date.parse(next[i].bucketStart));
}
function sameDataGapSlots(previous: readonly DisplayBar[], next: readonly DisplayBar[], from: number): boolean {
  if (previous.length !== next.length) return false;
  for (let i = from; i < next.length; i++) {
    if (Date.parse(previous[i].bucketStart) !== Date.parse(next[i].bucketStart) || previous[i].dataGap !== next[i].dataGap) return false;
  }
  return true;
}
function lowerBoundMs(times: readonly number[], target: number): number {
  let from = 0;
  let to = times.length;
  while (from < to) {
    const mid = (from + to) >>> 1;
    if (times[mid] < target) from = mid + 1;
    else to = mid;
  }
  return from;
}
function logicalSlotVisible(index: number, range: { from: number; to: number }): boolean {
  return range.from <= index + 0.5 && range.to >= index - 0.5;
}
function rawFlowResumed(bars: readonly Bar[], count: number, tailBucket: string): boolean {
  const tail = bars.at(-1);
  return bars.length > count
    || tail?.bucketStart !== tailBucket;
}
function toCandle(b: DisplayBar) { return { time: toLwcTime(b.bucketStart), open: b.o, high: b.h, low: b.l, close: b.c }; }
function candleRangeOf(bars: readonly DisplayBar[]): PriceRange | null {
  let minValue = Infinity, maxValue = -Infinity;
  for (const b of bars) {
    if (b.dataGap) continue;
    if (b.l < minValue) minValue = b.l;
    if (b.h > maxValue) maxValue = b.h;
  }
  return minValue <= maxValue ? { minValue, maxValue } : null;
}
export function fillEmptyTenSecondSlots(bars: Bar[], nowMs: number, openDDown = false): DisplayBar[] {
  return fillSecondsSlots(bars, nowMs, openDDown, 10_000);
}

function stockSecondPhase(at: number, day: StockSecondDay) {
  if (at < day.startMs || at >= day.endMs) return "closed";
  if (at < day.openMs) return "pre";
  return at < day.closeMs ? "rth" : "post";
}

export function fillSecondsSlots(bars: Bar[], nowMs: number, openDDown: boolean, step: number, day?: StockSecondDay): DisplayBar[] {
  if (bars.length === 0 || !Number.isFinite(nowMs)) return bars;
  const current = Math.floor(Math.min(nowMs, day?.endMs ?? nowMs) / step) * step;
  const phase = (at: number) => day ? stockSecondPhase(at, day) : sessionAt(at);
  const out: DisplayBar[] = [];
  const valid = bars.filter((bar) => Number.isFinite(Date.parse(bar.bucketStart)));
  let previous: Bar | undefined;

  const addNoTradeBars = (base: Bar, fromMs: number, limitMs: number) => {
    if (openDDown && step !== 1000) return;
    const session = phase(fromMs);
    if (session === "closed") return;
    // limitMs is the current bucket start, so only completed slots are filled.
    for (let ms = fromMs + step; ms < limitMs; ms += step) {
      // Do not carry yesterday's close into a new session. A new session gets
      // No-Trade Bars only after its first real bar arrives.
      if (phase(ms) !== session) break;
      const withoutGap = { ...base };
      delete withoutGap.gap;
      delete withoutGap.volumeOnly;
      out.push({ ...withoutGap, bucketStart: new Date(ms).toISOString(), o: base.c, h: base.c, l: base.c, c: base.c, v: 0,
        inProgress: false, synthetic: true });
    }
  };

  const addDataGap = (base: Bar, fromMs: number, limitMs: number) => {
    if (base.symbol.startsWith("PERP.")) {
      if (fromMs + step < limitMs) {
        out.push({ ...base, bucketStart: new Date(fromMs + step).toISOString(), inProgress: false, dataGap: true });
      }
      return;
    }
    const session = phase(fromMs);
    if (session === "closed") return;
    for (let ms = fromMs + step; ms < limitMs; ms += step) {
      if (phase(ms) !== session) break;
      const withoutGap = { ...base };
      delete withoutGap.gap;
      out.push({ ...withoutGap, bucketStart: new Date(ms).toISOString(), inProgress: false, dataGap: true });
    }
  };

  for (const real of valid) {
    const realMs = Date.parse(real.bucketStart);
    // OpenD may publish the next exchange bucket before the synchronized clock
    // reaches it. Keep that raw bar available to stores/indicators, but reveal
    // it only when this display pass reaches its boundary.
    if (realMs > current) break;
    if (previous) {
      const fromMs = Date.parse(previous.bucketStart);
      if (real.gap) addDataGap(previous, fromMs, realMs);
      else addNoTradeBars(previous, fromMs, realMs);
    }
    out.push(real);
    previous = real;
  }
  if (previous && (step !== 1000 || (previous.secondLive && !openDDown))) {
    addNoTradeBars(previous, Date.parse(previous.bucketStart), current);
  }
  return out;
}

// One band per contiguous run of same-session bars, with every edge pinned to a
// real bar's bucketStart (see the applySessions comment above for why: the
// session primitive drops a band whose edge doesn't land on an exact bar time).
// The final band's end is the LAST bar's own time, not lastBar+span — extending
// past the last bar would reintroduce the same null-coordinate problem this
// function exists to avoid.
// Exported (unused by production code — applySessions reads the incrementally-
// maintained bandsCache instead) purely as the from-scratch reference
// ChartController.test.ts's equivalence tests assert bandsCache against.
export function bandsFromBars(bars: Bar[]): Band[] {
  const bands: Band[] = [];
  for (const b of bars) {
    const startMs = Date.parse(b.bucketStart);
    const session = sessionAt(startMs);
    const cur = bands[bands.length - 1];
    if (cur && cur.session === session) continue; // still inside the same run
    if (cur) cur.endMs = startMs; // close the previous run at this bar
    bands.push({ startMs, endMs: startMs, session });
  }
  const last = bands[bands.length - 1];
  if (last) last.endMs = Date.parse(bars[bars.length - 1].bucketStart);
  return bands;
}
