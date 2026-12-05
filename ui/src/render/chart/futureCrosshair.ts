import type { IChartApi, ISeriesApi, Logical, SeriesType } from "lightweight-charts";

type PriceSeries = Pick<ISeriesApi<SeriesType>, "priceToCoordinate" | "priceFormatter">;

// LWC's time-based crosshair API snaps unknown times to loaded bars. Draw at
// the receiver's logical slot without adding chart data or dispatching input.
export function createFutureCrosshair(chart: IChartApi, host: HTMLElement, series: () => PriceSeries | null) {
  const overlay = document.createElement("div");
  overlay.dataset.testid = "synced-future-crosshair";
  overlay.setAttribute("aria-hidden", "true");
  Object.assign(overlay.style, { position: "absolute", inset: "0", zIndex: "2", pointerEvents: "none", overflow: "hidden" });
  const vertical = document.createElement("div");
  vertical.dataset.crosshairVertical = "";
  Object.assign(vertical.style, { position: "absolute", top: "0", width: "1px" });
  const horizontal = document.createElement("div");
  horizontal.dataset.crosshairHorizontal = "";
  Object.assign(horizontal.style, { position: "absolute", height: "1px" });
  const label = document.createElement("div");
  Object.assign(label.style, { position: "absolute", transform: "translateY(-50%)", color: "white",
    padding: "2px 4px", boxSizing: "border-box", overflow: "hidden", whiteSpace: "nowrap" });
  overlay.append(vertical, horizontal, label);
  overlay.hidden = true;
  host.append(overlay);

  let pending: number | null = null;
  let position: { logical: number; price: number | null };
  const dash = (direction: string, color: string) => `repeating-linear-gradient(to ${direction}, ${color} 0 3px, transparent 3px 6px)`;
  const render = () => {
    pending = null;
    const timeScale = chart.timeScale();
    const x = timeScale.logicalToCoordinate(position.logical as Logical);
    const width = timeScale.width();
    overlay.hidden = x === null || x < 0 || x >= width;
    if (overlay.hidden || x === null) return;

    const { crosshair, layout } = chart.options();
    const left = chart.priceScale("left").width();
    vertical.style.left = `${left + Math.round(x)}px`;
    vertical.style.height = `${host.clientHeight - timeScale.height()}px`;
    vertical.style.background = dash("bottom", crosshair.vertLine.color);

    const main = series();
    const { price } = position;
    const y = price !== null && crosshair.horzLine.visible ? main?.priceToCoordinate(price) ?? null : null;
    horizontal.hidden = y === null || y < 0 || y >= chart.paneSize(0).height;
    label.hidden = horizontal.hidden || !crosshair.horzLine.labelVisible;
    if (horizontal.hidden || y === null || price === null || !main) return;

    const top = `${Math.round(y)}px`;
    Object.assign(horizontal.style, { left: `${left}px`, top, width: `${width}px`, background: dash("right", crosshair.horzLine.color) });
    Object.assign(label.style, { left: `${left + width}px`, top, maxWidth: `${chart.priceScale("right").width()}px`,
      font: `${layout.fontSize}px ${layout.fontFamily}`, background: crosshair.horzLine.labelBackgroundColor });
    label.textContent = main.priceFormatter().format(price);
  };

  const hide = () => {
    if (pending !== null) cancelAnimationFrame(pending);
    pending = null;
    overlay.hidden = true;
  };
  return {
    show(logical: number, price: number | null) {
      position = { logical, price };
      if (pending === null) pending = requestAnimationFrame(render);
    },
    hide,
    dispose() { hide(); overlay.remove(); },
  };
}
