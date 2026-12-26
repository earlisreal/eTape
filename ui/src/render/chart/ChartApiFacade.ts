import type { Band } from "./sessions";
import type { FillMarker } from "./diamondMarker";

export interface LwcSeries {
  setData(data: unknown[]): void;
  update(bar: unknown, historicalUpdate?: boolean): void;
  applyOptions(options: unknown): void;
  createPriceLine(options: unknown): LwcPriceLine;
  removePriceLine(line: LwcPriceLine): void;
  // Zero-based draw-order index within the series' pane — higher renders on top.
  // Used to keep the candle painted over overlay indicator lines (LWC v5.0.6+).
  setSeriesOrder(order: number): void;
}

export interface LwcPriceLine { applyOptions(options: unknown): void }

export type MainKind = "candle" | "bar" | "line" | "area";

export interface CrosshairMove {
  logical: number | null;
  timeMs: number | null;
  point: { x: number; y: number } | null;
  paneIndex: number;
}

// The minimal slice of Lightweight Charts v5 the controller drives. ChartPanel
// implements this over a real IChartApi; ChartController.test.ts implements a fake.
export interface ChartApiFacade {
  // The main price series (candle/bar/line/area). Recreated in place on a
  // chart-type change; always carries the diamond + drawings primitives and is the
  // series used for price<->coordinate conversion.
  setMainSeries(kind: MainKind, options: unknown): LwcSeries;
  // Indicator + volume series only (never the main series — no primitives attached).
  addSeries(kind: "line" | "histogram", options: unknown, paneIndex: number): LwcSeries;
  removeSeries(series: LwcSeries): void;
  // Configure the margins of a price scale by id ("" is the Volume Indicator scale).
  // The right (candle) scale is configured via chart options, not this method.
  setPriceScaleMargins(priceScaleId: string, margins: { top: number; bottom: number }): void;
  setSessionBands(bands: Band[]): void;  // forwarded to the session pane-primitive
  setFillMarkers(markers: FillMarker[]): void; // forwarded to the diamond series-primitive
  timeToCoordinate(timeMs: number): number | null;
  priceToCoordinate(price: number): number | null;
  logicalToCoordinate(logical: number): number | null;
  coordinateToLogical(x: number): number | null;
  candleAt?(x: number): { time: number; high: number; low: number } | null;
  coordinateToPrice(y: number): number | null;
  setPanZoomEnabled(on: boolean): void;
  scrollToRealTime(): void;
  getScrollPosition(): number;
  resetTimeScale(): void; // default bar spacing + scroll to the latest bar
  resetPriceScale(): void; // re-enable the right price scale's autoScale (undo a manual vertical drag)
  resize(width: number, height: number): void;
  applyOptions(options: unknown): void;
  setOrderCrosshair(color: string | null, pointer?: MouseEvent): void; // current pointer keeps captured risk drags moving
  setWatermark(text: string | null): void; // symbol watermark on the main pane (null clears)
  // TV chrome additions:
  takeScreenshot(): HTMLCanvasElement;               // PNG export (camera button)
  setCrosshairPosition(timeMs: number, price: number, showHorizontalLine: boolean): void;
  clearCrosshairPosition(): void;
  setCrosshairHorizontalLineVisible(visible: boolean): void;
  subscribeCrosshairMove(cb: (event: CrosshairMove) => void): () => void; // legend value tracking
  paneHeights(): number[];                            // legend per-pane vertical offsets
  paneStretchFactor(paneIndex: number): number;       // relative pane size (LWC default 1) — collapse/expand
  setPaneStretchFactor(paneIndex: number, factor: number): void;
  priceScaleWidth(): number;                          // right-axis width — insets per-pane header controls
  getVisibleRange(): { from: number; to: number } | null;  // visible time range (UTC seconds)
  setVisibleRange(range: { from: number; to: number }): void;
  getVisibleLogicalRange(): { from: number; to: number } | null;
  setVisibleLogicalRange(range: { from: number; to: number }): void;
  remove(): void;
}
