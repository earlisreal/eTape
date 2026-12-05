import { bucketStartMs, TIMEFRAMES, type Timeframe } from "./barBucket";
import { timeframeToMs } from "./drawings/geometry";

export function mapCrosshairBar(
  sourceTimeMs: number,
  sourceTimeframe: Timeframe,
  destinationBars: readonly { bucketStart: string; dataGap?: boolean }[],
  destinationTimeframe: Timeframe,
  symbol = "",
): number | null {
  if (!Number.isFinite(sourceTimeMs)) return null;
  const sourcePeriod = bucketStartMs(sourceTimeMs, sourceTimeframe, symbol);
  const sourceOrder = TIMEFRAMES.indexOf(sourceTimeframe);
  const destinationOrder = TIMEFRAMES.indexOf(destinationTimeframe);
  const containsSource = sourceOrder <= destinationOrder;
  const soughtTime = containsSource ? bucketStartMs(sourceTimeMs, destinationTimeframe, symbol) : sourcePeriod;

  let low = 0;
  let high = destinationBars.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (Date.parse(destinationBars[mid].bucketStart) < soughtTime) low = mid + 1;
    else high = mid;
  }

  if (containsSource) {
    return low < destinationBars.length && Date.parse(destinationBars[low].bucketStart) === soughtTime
      && !destinationBars[low].dataGap ? low : null;
  }

  for (let i = low; i < destinationBars.length; i++) {
    const timeMs = Date.parse(destinationBars[i].bucketStart);
    if (bucketStartMs(timeMs, sourceTimeframe, symbol) !== sourcePeriod) return null;
    if (!destinationBars[i].dataGap) return i;
  }
  return null;
}

// Blank logical slots advance by the chart interval from the newest loaded
// timestamp. Calendar intervals use the same bucket starts as loaded bars.
export function futureCrosshairTime(
  barsMs: readonly number[], logical: number, timeframe: Timeframe, symbol: string,
): number | null {
  const tail = barsMs.at(-1);
  const slots = logical - (barsMs.length - 1);
  if (tail === undefined || slots < 1 || !Number.isInteger(slots)) return null;
  const step = timeframeToMs(timeframe);
  if (timeframe !== "D" && timeframe !== "W" && timeframe !== "M") return tail + slots * step;

  // Use noon UTC to stay inside the target exchange date across DST changes.
  const date = new Date(tail);
  date.setUTCHours(12, 0, 0, 0);
  if (timeframe === "M") date.setUTCMonth(date.getUTCMonth() + slots);
  else date.setUTCDate(date.getUTCDate() + slots * (timeframe === "W" ? 7 : 1));
  return bucketStartMs(date.getTime(), timeframe, symbol);
}

export function futureCrosshairLogical(
  barsMs: readonly number[], timeMs: number, timeframe: Timeframe, symbol: string,
): number | null {
  const tail = barsMs.at(-1);
  if (tail === undefined || timeMs <= tail) return null;
  const step = timeframeToMs(timeframe);
  let slots: number;
  if (timeframe === "M") {
    const period = new Date(bucketStartMs(timeMs, timeframe, symbol));
    const last = new Date(tail);
    slots = (period.getUTCFullYear() - last.getUTCFullYear()) * 12 + period.getUTCMonth() - last.getUTCMonth();
  } else if (timeframe === "D" || timeframe === "W") {
    slots = Math.round((bucketStartMs(timeMs, timeframe, symbol) - tail) / step);
  } else {
    slots = Math.floor((timeMs - tail) / step);
  }
  return slots >= 1 ? barsMs.length - 1 + slots : null;
}
