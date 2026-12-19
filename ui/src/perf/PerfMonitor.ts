// Optional in-memory measurements for one window. When disabled, recording
// avoids timestamp reads, allocations and store mutations.

/** Per-surface paint-duration stats: last sample, running max, and a smoothed EWMA trend. */
export interface PaintStat {
  last: number;
  max: number;
  ewma: number;
  label?: string;
}

/** Per-surface buildTapeRows scan-length stats (temporary — Tasks 1-4 remove the need for this). */
export interface ScanStat {
  last: number;
  max: number;
}

export interface PerfSnapshot {
  enabled: boolean;
  paint: Record<string, PaintStat>;
  scan: Record<string, ScanStat>;
  frame: TimingSummary & { intervalMs: number | null; cadenceMs: number | null; droppedFrames: number };
  dispatch: TimingSummary;
  nextFrame: TimingSummary;
  checks: TimingSummary;
  wsMsgsPerSec: number;
  ticksPerSec: number;
  unchangedUpdates: number;
  seriesReloads: number;
}

interface TimingSummary { p95: number | null; max: number | null }

const EWMA_ALPHA = 0.2;
const ROLLING_WINDOW_MS = 1000;
const SAMPLE_LIMIT = 1200;
const CALIBRATION_SAMPLES = 20;
const EMPTY_TIMING = { p95: null, max: null };

class TimingSamples {
  private values: number[] = [];
  private next = 0;

  add(ms: number): void {
    this.values[this.next] = ms;
    this.next = (this.next + 1) % SAMPLE_LIMIT;
  }

  clear(): void { this.values = []; this.next = 0; }

  sorted(): number[] { return this.values.slice().sort((a, b) => a - b); }
}

function percentile(sorted: number[], portion: number): number | null {
  return sorted[Math.ceil(sorted.length * portion) - 1] ?? null;
}

function summarize(sorted: number[]): TimingSummary {
  return { p95: percentile(sorted, 0.95), max: sorted.at(-1) ?? null };
}

const EMPTY_SNAPSHOT: PerfSnapshot = {
  enabled: false,
  paint: {},
  scan: {},
  frame: { ...EMPTY_TIMING, intervalMs: null, cadenceMs: null, droppedFrames: 0 },
  dispatch: EMPTY_TIMING,
  nextFrame: EMPTY_TIMING,
  checks: EMPTY_TIMING,
  wsMsgsPerSec: 0,
  ticksPerSec: 0,
  unchangedUpdates: 0,
  seriesReloads: 0,
};

export class PerfMonitor {
  enabled = false;

  private readonly paintStats = new Map<string, PaintStat>();
  private readonly scanStats = new Map<string, ScanStat>();

  private lastFrameTime: number | null = null;
  private lastFrameInterval: number | null = null;
  private quietIntervals: number[] = [];
  private cadenceMs: number | null = null;
  private readonly frameGaps = new TimingSamples();
  private readonly dispatch = new TimingSamples();
  private readonly nextFrame = new TimingSamples();
  private readonly checks = new TimingSamples();
  private pendingInputTime: number | null = null;

  // Rolling one-second windows for message/tick throughput. Rolled lazily —
  // on the next record() past the window boundary, or on snapshot() itself
  // (so a caller polling on an interval sees the rate decay to zero during
  // an idle period, not just on the next message).
  private msgWindowStart = 0;
  private msgWindowCount = 0;
  private msgsPerSec = 0;
  private tickWindowStart = 0;
  private tickWindowCount = 0;
  private ticksPerSec = 0;
  private unchangedUpdates = 0;
  private seriesReloads = 0;

  constructor(private readonly now: () => number = () => performance.now()) {}

  enable(): void {
    // Start every enabled session with a clean slate — stale numbers from a
    // previous session (or from before the toggle) would be misleading.
    this.reset();
    this.enabled = true;
  }

  disable(): void {
    this.enabled = false;
    this.reset();
  }

  private reset(): void {
    this.paintStats.clear();
    this.scanStats.clear();
    this.lastFrameTime = null;
    this.lastFrameInterval = null;
    this.quietIntervals = [];
    this.cadenceMs = null;
    this.frameGaps.clear();
    this.dispatch.clear();
    this.nextFrame.clear();
    this.checks.clear();
    this.pendingInputTime = null;
    this.msgWindowStart = this.now();
    this.msgWindowCount = 0;
    this.msgsPerSec = 0;
    this.tickWindowStart = this.msgWindowStart;
    this.tickWindowCount = 0;
    this.ticksPerSec = 0;
    this.unchangedUpdates = 0;
    this.seriesReloads = 0;
  }

  countUnchanged(): void {
    if (this.enabled) this.unchangedUpdates++;
  }

  countSeriesReload(): void {
    if (this.enabled) this.seriesReloads++;
  }

  recordInput(timeStamp: number): void {
    if (!this.enabled) return;
    const now = this.now();
    if (!Number.isFinite(timeStamp) || timeStamp < 0 || timeStamp > now) return;
    this.dispatch.add(now - timeStamp);
    this.pendingInputTime = Math.min(this.pendingInputTime ?? timeStamp, timeStamp);
  }

  recordChecks(durationMs: number): void {
    if (this.enabled) this.checks.add(durationMs);
  }

  interruptFrameSequence(): void {
    if (!this.enabled) return;
    this.lastFrameTime = this.lastFrameInterval = this.pendingInputTime = null;
  }

  forgetSurface(id: string): void {
    this.paintStats.delete(id);
    this.scanStats.delete(id);
  }

  /** Record how long one surface's paint() call took, in ms. */
  recordPaint(id: string, durationMs: number, label?: string): void {
    if (!this.enabled) return;
    const existing = this.paintStats.get(id);
    if (!existing) {
      this.paintStats.set(id, { last: durationMs, max: durationMs, ewma: durationMs, ...(label ? { label } : {}) });
      return;
    }
    if (label) existing.label = label;
    existing.last = durationMs;
    if (durationMs > existing.max) existing.max = durationMs;
    existing.ewma += EWMA_ALPHA * (durationMs - existing.ewma);
  }

  /** Called once per Scheduler frame: records the gap since the previous frame and flags drops. */
  frameTick(paintedLastFrame = false): void {
    if (!this.enabled) return;
    const now = this.now();
    if (this.lastFrameTime !== null) {
      const interval = now - this.lastFrameTime;
      this.lastFrameInterval = interval;
      this.frameGaps.add(interval);
      if (this.cadenceMs === null && !paintedLastFrame && this.pendingInputTime === null && interval > 0) {
        this.quietIntervals.push(interval);
        if (this.quietIntervals.length === CALIBRATION_SAMPLES) {
          this.cadenceMs = percentile(this.quietIntervals.sort((a, b) => a - b), 0.2);
          this.quietIntervals = [];
        }
      }
    }
    this.lastFrameTime = now;
    if (this.pendingInputTime !== null) {
      this.nextFrame.add(now - this.pendingInputTime);
      this.pendingInputTime = null;
    }
  }

  /** Count one inbound WS snapshot/delta message (topic currently unused — aggregate rate only). */
  countMessage(topic: string): void {
    if (!this.enabled) return;
    void topic; // kept in the signature for call-site clarity; no per-topic breakdown (keep this diagnostic tool simple)
    this.rollMsgWindow(this.now());
    this.msgWindowCount++;
  }

  /** Count n ticks delivered in a single md.tape message payload. */
  countTicks(n: number): void {
    if (!this.enabled) return;
    this.rollTickWindow(this.now());
    this.tickWindowCount += n;
  }

  /** Record buildTapeRows's scanned-loop-iterations count for one surface (temporary stat). */
  recordScan(id: string, scanned: number): void {
    if (!this.enabled) return;
    const existing = this.scanStats.get(id);
    if (!existing) {
      this.scanStats.set(id, { last: scanned, max: scanned });
      return;
    }
    existing.last = scanned;
    if (scanned > existing.max) existing.max = scanned;
  }

  /** Plain-object view for the HUD to render. Cheap to call on a ~250ms poll; not for the hot path. */
  snapshot(): PerfSnapshot {
    if (!this.enabled) return EMPTY_SNAPSHOT;
    const now = this.now();
    this.rollMsgWindow(now);
    this.rollTickWindow(now);
    const gaps = this.frameGaps.sorted();
    const cadenceMs = this.cadenceMs;
    return {
      enabled: true,
      paint: mapToObject(this.paintStats),
      scan: mapToObject(this.scanStats),
      frame: {
        ...summarize(gaps),
        intervalMs: this.lastFrameInterval, cadenceMs,
        droppedFrames: cadenceMs === null ? 0 : gaps.filter((ms) => ms > cadenceMs * 1.5).length,
      },
      dispatch: summarize(this.dispatch.sorted()),
      nextFrame: summarize(this.nextFrame.sorted()),
      checks: summarize(this.checks.sorted()),
      wsMsgsPerSec: this.msgsPerSec,
      ticksPerSec: this.ticksPerSec,
      unchangedUpdates: this.unchangedUpdates,
      seriesReloads: this.seriesReloads,
    };
  }

  private rollMsgWindow(now: number): void {
    if (now - this.msgWindowStart >= ROLLING_WINDOW_MS) {
      this.msgsPerSec = this.msgWindowCount;
      this.msgWindowCount = 0;
      this.msgWindowStart = now;
    }
  }

  private rollTickWindow(now: number): void {
    if (now - this.tickWindowStart >= ROLLING_WINDOW_MS) {
      this.ticksPerSec = this.tickWindowCount;
      this.tickWindowCount = 0;
      this.tickWindowStart = now;
    }
  }
}

function mapToObject<T>(m: Map<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [k, v] of m) out[k] = v;
  return out;
}

// Shared singleton — every hot-path caller (Scheduler, WsClient, registry,
// TapePanel) imports and uses this instance so one toggle controls all of
// them. Disabled by default: zero overhead until a session explicitly opts
// in via initPerfFromQuery() or the HUD's runtime toggle.
export const perf = new PerfMonitor();

/** Reads `?perf=1` from a query string (e.g. location.search) and enables the shared singleton. */
export function initPerfFromQuery(search: string): void {
  if (new URLSearchParams(search).get("perf") === "1") perf.enable();
}
