// ui/src/chrome/panels/tv/legendView.ts
import type { Bar } from "../../../wire/contract";
import type { IndicatorReader } from "../../../render/chart/ChartController";
import type { Palette } from "../../../render/palette";
import type { VolumeProfileProjection } from "../../../render/chart/volumeProfileController";
import {
  INDICATOR_CATALOG, volumeColorFor, volumeIsVisible, withDefaultParams, describeIndicator,
  type IndicatorInstance,
} from "../../../render/chart/indicatorSeries";

export interface LegendIndicatorRow {
  instanceId: string; label: string; paneIndex: number; values: (number | null)[]; colors: string[];
  hidden?: boolean; slotHidden?: boolean[];
  profile?: VolumeProfileProjection;
  // MACD only: "open" when the fast (macd) line is at/above the slow (signal)
  // line at this bar, "close" when below, null when either value is missing
  // or the indicator isn't MACD.
  signal?: "open" | "close" | null;
}
export interface LegendView {
  o: number | null; h: number | null; l: number | null; c: number | null; changePct: number | null; up: boolean;
  turnover: number | null;
  volume: number | null; volumeColor?: string | null; volumeHidden?: boolean;
  barState: "volumeOnly" | "noTrade" | null; indicators: LegendIndicatorRow[];
}

type LegendBar = Bar & { synthetic?: boolean; dataGap?: boolean };

// points is sorted ascending by timeMs (IndicatorStore's snapshot-sort +
// append-in-order behavior guarantees this) — binary search for the rightmost
// index whose timeMs <= ms, i.e. the value still in effect at `ms`. Returns
// null when no point qualifies (ms is before every point, or points is empty).
function valueAt(points: { timeMs: number; value: number }[], ms: number): number | null {
  let lo = 0, hi = points.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].timeMs <= ms) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans === -1 ? null : points[ans].value;
}

function labelOf(inst: IndicatorInstance): string {
  const entry = INDICATOR_CATALOG[inst.type];
  const params = withDefaultParams(inst.type, inst.params);
  const nums = entry.params.map((sp) => params[sp.key]).join(" ");
  const src = inst.type === "EMA" || inst.type === "SMA" ? " close" : "";
  return nums ? `${entry.label} ${nums}${src}` : entry.label;
}

export function computeLegendView(
  bars: readonly LegendBar[], reader: IndicatorReader, instances: IndicatorInstance[], palette: Palette, logical: number | null,
  profile?: VolumeProfileProjection,
): LegendView {
  const has = bars.length > 0;
  const i = !has ? -1 : logical === null ? bars.length - 1 : Math.max(0, Math.min(bars.length - 1, Math.round(logical)));
  const selected = has ? bars[i] : null;
  const b = selected?.dataGap ? null : selected;
  const prev = b && i > 0 && !bars[i - 1].dataGap ? bars[i - 1] : null;
  const barMs = b ? Date.parse(b.bucketStart) : NaN;
  const changePct = b && prev && prev.c !== 0 ? ((b.c - prev.c) / prev.c) * 100 : null;
  const volumeInst = instances.find((inst) => inst.type === "VOLUME");
  const indicators: LegendIndicatorRow[] = instances.filter((inst) => inst.type !== "VOLUME").map((inst) => {
    const descs = describeIndicator(inst, palette);
    if (inst.type === "VOLUME_PROFILE") return {
      instanceId: inst.instanceId, label: labelOf(inst), paneIndex: 0, values: [], colors: [],
      hidden: !!inst.hidden || descs.every((d) => d.hidden),
      profile: profile ?? { status: "idle", result: null, detail: "" },
    };
    const values = descs.map((d) => (b ? valueAt(reader.series(d.key), barMs) : null));
    const slotHidden = descs.map((d) => d.hidden);
    // Slot order is fixed by INDICATOR_CATALOG.MACD: [0]=macd (fast), [1]=signal (slow).
    const [fast, slow] = values;
    const signal: "open" | "close" | null =
      inst.type === "MACD" && fast !== null && slow !== null ? (fast >= slow ? "open" : "close") : null;
    return {
      instanceId: inst.instanceId,
      label: labelOf(inst),
      paneIndex: INDICATOR_CATALOG[inst.type].slots[0].paneIndex,
      values,
      colors: descs.map((d) => d.color),
      hidden: (inst.hidden ?? false) || slotHidden.every(Boolean),
      slotHidden,
      signal,
    };
  });
  return {
    o: b?.o ?? null, h: b?.h ?? null, l: b?.l ?? null, c: b?.c ?? null, changePct,
    up: b ? b.c >= b.o : true,
    turnover: b?.turnover ?? null,
    volume: volumeInst && !volumeIsVisible(volumeInst) ? null : b?.v ?? null,
    volumeColor: volumeInst && b ? volumeColorFor(volumeInst, palette, b.c >= b.o) : null,
    volumeHidden: volumeInst ? !volumeIsVisible(volumeInst) : false,
    barState: b?.synthetic ? "noTrade" : b?.volumeOnly ? "volumeOnly" : null,
    indicators,
  };
}
