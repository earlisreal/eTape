import type { Palette } from "../palette";

// Loose structural types — these mirror the subset of LWC v5 ChartOptions /
// series options we set, without importing LWC's option types (keeps the module
// pure + trivially testable). ChartPanel passes them to createChart/addSeries as-is.
export interface DeepChartOptions {
  layout?: { background?: { type: "solid"; color: string }; textColor?: string };
  grid?: { vertLines?: { color: string }; horzLines?: { color: string } };
  crosshair?: { mode?: number; vertLine?: { color: string }; horzLine?: { color: string } };
  rightPriceScale?: { borderColor: string; scaleMargins?: { top: number; bottom: number }; minimumWidth?: number };
  localization?: { timeFormatter?: (time: number) => string };
  timeScale?: {
    borderColor: string; rightOffset: number; secondsVisible: boolean; timeVisible: boolean;
    // fixRightEdge deliberately omitted from this surface — see chartOptions()'s
    // comment: LWC hardcodes the max right offset to 0 whenever it's set,
    // clamping any positive rightOffset back to 0.
    fixLeftEdge?: boolean; shiftVisibleRangeOnNewBar?: boolean;
    tickMarkFormatter?: (time: number, tickMarkType: number, locale: string) => string | null;
  };
  autoSize?: boolean;
}
export interface CandleOpts {
  upColor: string; downColor: string;
  wickUpColor: string; wickDownColor: string;
  borderUpColor: string; borderDownColor: string;
  borderVisible: boolean;
}
export interface HistogramOpts {
  priceScaleId: string;
  priceFormat: { type: "volume" };
  color?: string;
  visible?: boolean;
  lastValueVisible?: boolean;
  priceLineVisible?: boolean;
}

// CrosshairMode.Normal === 0 in LWC — the crosshair follows the pointer freely
// (TradingView's own default). Magnet (1) / MagnetOHLC (3) are NOT usable here:
// LWC's Magnet considers every visible series on the pane's visible price scales
// (verified in lightweight-charts.development.mjs, Magnet._internal_align — only
// overlay-scale series are excluded), so with VWAP/EMA/SMA on the shared right
// scale the horizontal line snaps to indicator lines, not just the candles.
const CROSSHAIR_FREE = 0;

// The chart trades in UTCTimestamp seconds (see ChartController's toLwcTime),
// and Lightweight Charts renders axis/crosshair labels in UTC unless told
// otherwise. eTape is US-equities-only (CLAUDE.md), so every label — axis tick
// marks and the crosshair time — must read US/Eastern instead. Intl formatters
// are built once at module scope (not per tick) and reuse the America/New_York
// idiom already established in render/format.ts / barBucket.ts.
const ET_ZONE = "America/New_York";
const ET_TICK = {
  year: new Intl.DateTimeFormat("en-US", { timeZone: ET_ZONE, year: "numeric" }),
  month: new Intl.DateTimeFormat("en-US", { timeZone: ET_ZONE, month: "short" }),
  day: new Intl.DateTimeFormat("en-US", { timeZone: ET_ZONE, month: "short", day: "numeric" }),
  time: new Intl.DateTimeFormat("en-US", { timeZone: ET_ZONE, hour12: false, hour: "2-digit", minute: "2-digit" }),
  timeWithSeconds: new Intl.DateTimeFormat("en-US", {
    timeZone: ET_ZONE, hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit",
  }),
};
const ET_PREVIEW_DATE = new Intl.DateTimeFormat("en-US", {
  timeZone: ET_ZONE, weekday: "short", month: "short", day: "numeric", year: "numeric",
});
const ET_PREVIEW_TIME = {
  minute: new Intl.DateTimeFormat("en-US", {
    timeZone: ET_ZONE, hour12: false, hour: "2-digit", minute: "2-digit",
  }),
  second: new Intl.DateTimeFormat("en-US", {
    timeZone: ET_ZONE, hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit",
  }),
};

// TickMarkType (LWC v5): Year=0, Month=1, DayOfMonth=2, Time=3, TimeWithSeconds=4.
// `time` is always a UTCTimestamp (seconds) for our data (every timeframe, incl.
// D/W/M, goes through toLwcTime/toLwcTimeMs) — guard defensively anyway so an
// unexpected shape falls back to LWC's own default formatter (`null`) instead
// of throwing mid-paint.
function tickMarkFormatter(time: number, tickMarkType: number): string | null {
  if (typeof time !== "number") return null;
  const ms = time * 1000;
  switch (tickMarkType) {
    case 0: return ET_TICK.year.format(ms);
    case 1: return ET_TICK.month.format(ms);
    case 2: return ET_TICK.day.format(ms);
    case 3: return ET_TICK.time.format(ms);
    case 4: return ET_TICK.timeWithSeconds.format(ms);
    default: return null;
  }
}
function timeFormatter(time: number, timeframe: string): string {
  if (typeof time !== "number") return String(time);
  const ms = time * 1000;
  const date = ET_PREVIEW_DATE.format(ms);
  if (["D", "W", "M"].includes(timeframe)) return date;
  return `${date} ${ET_PREVIEW_TIME[timeframe.endsWith("s") ? "second" : "minute"].format(ms)}`;
}

// The Volume Indicator rides an invisible overlay scale confined to the bottom VOLUME_BAND of
// the main pane; the candle (right) scale reserves that same band at its bottom
// unless Volume Overlap is enabled. Without these margins LWC's default scaleMargins let
// the volume histogram autoscale across ~80% of the pane, swallowing the candles.
export const VOLUME_BAND = 0.25;
export const CANDLE_SCALE_MARGINS = { top: 0.08, bottom: VOLUME_BAND } as const;
export const CANDLE_SCALE_MARGINS_WITHOUT_VOLUME = { top: 0.08, bottom: 0 } as const;
export const CANDLE_SCALE_MARGINS_WITH_OVERLAP = { top: 0.08, bottom: 0.08 } as const;
export const VOLUME_SCALE_MARGINS = { top: 1 - VOLUME_BAND, bottom: 0 } as const;
export const NO_VOLUME_SCALE_MARGINS = { top: 1, bottom: 0 } as const;

// TradingView draws studies as thin lines behind the price action, not the LWC
// default (3px, drawn on top). See ChartController's indicator series creation.
export const INDICATOR_LINE_WIDTH = 1;

export interface PriceRange { minValue: number; maxValue: number }

// Overlay studies (EMA/SMA/VWAP) sharing the candle price scale must never be
// allowed to crush the candles down to a sliver — a far-off value (e.g. a
// long-period MA over reverse-split-adjusted history, where price has since
// moved several multiples) would otherwise dominate the shared scale.
// Excluding overlays from autoscale entirely avoids that, but makes the line
// invisible whenever it's off the candles' own range — common on eTape's
// low-float/reverse-split-heavy movers, where a 200-period MA is routinely
// several multiples away from the current price. Bound the expansion instead:
// the scale may stretch up to `factor`x the candles' own [low, high] span to
// fit the overlay, clipping anything further out than that.
export const OVERLAY_AUTOSCALE_FACTOR = 3;

export function boundedOverlayAutoscale(
  getCandleRange: () => PriceRange | null,
  factor: number,
): (base: () => { priceRange: PriceRange | null } | null) => { priceRange: PriceRange | null } {
  return (base) => {
    const info = base();
    const candle = getCandleRange();
    if (!info?.priceRange || !candle) return { priceRange: null };
    const span = candle.maxValue - candle.minValue;
    if (span <= 0) return { priceRange: null };
    const pad = (factor - 1) * span;
    const minValue = Math.max(info.priceRange.minValue, candle.minValue - pad);
    const maxValue = Math.min(info.priceRange.maxValue, candle.maxValue + pad);
    return minValue <= maxValue ? { priceRange: { minValue, maxValue } } : { priceRange: null };
  };
}

// Resting right-margin (empty bars past the latest bar) and the floor for the
// pan cap below — the symmetric counterpart to fixLeftEdge + LEFT_PAD_BARS on the
// left. LWC has no native "capped but non-zero" right-edge option (see the
// timeScale comment below), so ChartPanel enforces the cap in a
// subscribeVisibleLogicalRangeChange handler.
export const RIGHT_OFFSET_BARS = 4;

export function usesBoundaryManagedFollow(timeframe: string): boolean {
  return timeframe === "1s" || timeframe === "10s" || timeframe === "1m";
}

// Returns the scroll position to snap back to when the current one overshoots the
// cap, or null when it's already within bounds. `scrollPosition` is LWC's
// distance-from-right-edge-to-latest-bar, measured in bars; `visibleBars` is the
// current viewport width in bars (to - from of the visible logical range).
//
// TradingView-style max right pan: let the user drag all the way until the latest
// bar reaches the left edge, rather than stopping at the resting margin.
// scrollPosition === visibleBars puts the latest bar exactly at the left edge, so
// visibleBars - 1 leaves it one bar-width inside (still visible under rounding).
// The cap never goes below RIGHT_OFFSET_BARS, so tiny viewports (few visible bars,
// deeply zoomed in) can't collapse the pan range below the resting margin.
export function clampRightScroll(scrollPosition: number, visibleBars: number): number | null {
  const maxScroll = Math.max(RIGHT_OFFSET_BARS, visibleBars - 1);
  return scrollPosition > maxScroll ? maxScroll : null;
}

export function chartOptions(p: Palette, timeframe: string): DeepChartOptions {
  return {
    layout: { background: { type: "solid", color: p.bg }, textColor: p.text },
    grid: { vertLines: { color: p.grid }, horzLines: { color: p.grid } },
    crosshair: {
      mode: CROSSHAIR_FREE,
      vertLine: { color: p.crosshair },
      horzLine: { color: p.crosshair },
    },
    // Initial gutter; ChartPanel retains wider measured labels to prevent resize feedback.
    rightPriceScale: { borderColor: p.border, scaleMargins: CANDLE_SCALE_MARGINS_WITHOUT_VOLUME, minimumWidth: 56 },
    localization: { timeFormatter: (time) => timeFormatter(time, timeframe) },
    timeScale: {
      borderColor: p.border, rightOffset: RIGHT_OFFSET_BARS, secondsVisible: true, timeVisible: true,
      // rightOffset alone (no fixRightEdge): verified against
      // lightweight-charts.development.mjs — TimeScale._private__maxRightOffset()
      // returns the literal constant 0 whenever fixRightEdge is true, REGARDLESS
      // of rightOffset's value. That clamp runs on every _correctOffset() call
      // (initial load, scrollToRealTime, resetTimeScale, every resize), so
      // fixRightEdge+rightOffset together always collapse to zero padding — the
      // 4-bar right margin never actually appeared with fixRightEdge set. Leaving
      // it unset (default false) lets rightOffset's margin take effect; the
      // tradeoff is LWC itself places no ceiling on how far right the user can
      // scroll into blank future space (LWC has no "capped but non-zero"
      // right-edge mode), so ChartPanel enforces its own dynamic cap via
      // clampRightScroll — see that function's comment above.
      // Left edge stays unlocked: negative logical indexes provide enough blank
      // pan area to request a full older viewport after gesture release.
      // Exchange timestamps can enter the next 10s/1m bucket before the browser
      // wall clock. The controller accepts those bars immediately but owns the
      // visual follow so it can wait for the actual bucket boundary.
      fixLeftEdge: false, shiftVisibleRangeOnNewBar: !usesBoundaryManagedFollow(timeframe),
      tickMarkFormatter,
    },
    autoSize: false, // we drive resize via ResizeObserver → controller.resize()
  };
}

export function candleOptions(p: Palette): CandleOpts {
  return {
    upColor: p.up, downColor: p.down,
    wickUpColor: p.up, wickDownColor: p.down,
    borderUpColor: p.up, borderDownColor: p.down,
    borderVisible: true,
  };
}

export type ChartType = "candle" | "bar" | "line" | "area";

// Options for the main price series, per chart type. Candle/bar carry OHLC colors;
// line/area are single-value. Area gradient is TV's default green wash.
export function mainSeriesOptions(t: ChartType, p: Palette): object {
  switch (t) {
    case "candle":
      return candleOptions(p);
    case "bar":
      return { upColor: p.up, downColor: p.down, openVisible: true, thinBars: false };
    case "line":
      return { color: p.up, lineWidth: 2, priceLineVisible: true, lastValueVisible: true };
    case "area":
      return { lineColor: p.up, topColor: "rgba(8,153,129,.28)", bottomColor: "rgba(8,153,129,0)", lineWidth: 2 };
  }
}

export function volumeOptions(p: Palette): HistogramOpts {
  void p; // signature parity with chartOptions/candleOptions; volume color is per-bar, not palette-level
  // Overlaid on the main pane, its own invisible scale; per-bar color is set on
  // each data point (up/down) at setData/update time by the controller.
  // lastValueVisible/priceLineVisible: false — Volume is a background
  // histogram, not a tracked series; its last-value label's width varies with
  // magnitude (e.g. "1.2M" vs "823.4K") and previously made the shared right axis
  // column (and so the whole plot area) resize/shift as new bars streamed in.
  return { priceScaleId: "", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false };
}
