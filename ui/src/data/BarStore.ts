import { PaintStore } from "./store";
import type { Bar, SnapshotMsg, DeltaMsg } from "../wire/contract";
import { perf } from "../perf/PerfMonitor";

function sameBar(a: Bar, b: Bar): boolean {
  return a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v && (a.turnover ?? null) === (b.turnover ?? null)
    && a.inProgress === b.inProgress && !!a.gap === !!b.gap && !!a.volumeOnly === !!b.volumeOnly && !!a.secondLive === !!b.secondLive;
}

// One ordered series per (symbol, timeframe). The last bar may be in-progress
// (updates in place on every push); it finalizes only when a bar with the same
// bucketStart arrives with inProgress:false, or a later bucket appears. Quiet
// symbols may hold a partial past its wall-clock end — never a "closed" bar.
export class BarStore extends PaintStore {
  private readonly series_ = new Map<string, Bar[]>();
  private readonly visible = new Map<string, { fromMs: number; toMs: number }>();
  private readonly covered = new Map<string, { fromMs: number; toMs: number }[]>();
  // Bumped per (symbol, timeframe) on every apply() for that key — backs the
  // key-scoped getRev(symbol, timeframe) overload below. The base PaintStore's
  // own rev counter (bumped via markDirty()) still backs the no-arg getRev()
  // global fallback, unchanged.
  private readonly revs = new Map<string, number>();
  private readonly historyRevs = new Map<string, number>();
  private readonly secondLiveRevs = new Map<string, Map<string, number>>();

  private key(symbol: string, timeframe: string): string { return `${symbol}:${timeframe}`; }

  private bumpRev(k: string, historyChanged = false): void {
    const rev = (this.revs.get(k) ?? 0) + 1;
    this.revs.set(k, rev);
    if (historyChanged) this.historyRevs.set(k, rev);
    this.markDirty();
  }

  getHistoryRev(symbol: string, timeframe: string): number {
    return this.historyRevs.get(this.key(symbol, timeframe)) ?? 0;
  }

  apply(m: SnapshotMsg | DeltaMsg): void {
    if (m.kind === "snapshot") {
      const bars = (m.payload as Bar[]).slice().sort((a, b) => a.bucketStart.localeCompare(b.bucketStart));
      if (bars.length > 0) {
        const k = this.key(bars[0].symbol, bars[0].timeframe);
        this.series_.set(k, bars);
        this.bumpRev(k, true);
      }
      return;
    }
    if (Array.isArray(m.payload)) {
      this.prependBatch(m.payload as Bar[]);
      return;
    }
    const b = m.payload as Bar;
    const k = this.key(b.symbol, b.timeframe);
    let arr = this.series_.get(k) ?? [];
    const last = arr[arr.length - 1];
    if (!last || b.bucketStart > last.bucketStart) {
      arr.push(b); // common case: new bucket at the tail (or first bar ever)
    } else if (b.bucketStart === last.bucketStart) {
      if (sameBar(last, b)) {
        perf.countUnchanged();
        return;
      }
      arr[arr.length - 1] = b; // upsert in place (in-progress update or finalize)
    } else {
      // Out-of-order delta (reconnect replay, a late tick belonging to an earlier
      // bucket): keep the series sorted so a downstream consumer (e.g. the chart
      // controller feeding Lightweight Charts, which throws on a non-monotonic
      // time) never sees bucketStart go backwards.
      const idx = arr.findIndex((x) => x.bucketStart === b.bucketStart);
      if (idx >= 0) {
        if (sameBar(arr[idx], b)) {
          perf.countUnchanged();
          return;
        }
        arr = arr.slice();
        arr[idx] = b; // late revision to an already-recorded earlier bucket
      } else {
        arr = arr.slice();
        let i = arr.length - 1;
        while (i >= 0 && arr[i].bucketStart > b.bucketStart) i--;
        arr.splice(i + 1, 0, b);
      }
    }
    this.series_.set(k, arr);
    this.bumpRev(k, last !== undefined && b.bucketStart < last.bucketStart);
    if (b.timeframe === "1s") {
      let revisions = this.secondLiveRevs.get(k);
      if (!revisions) this.secondLiveRevs.set(k, revisions = new Map());
      revisions.set(b.bucketStart, this.revs.get(k) ?? 0);
    }
  }

  series(symbol: string, timeframe: string): Bar[] {
    const k = this.key(symbol, timeframe);
    const all = this.series_.get(k) ?? [];
    const range = this.visible.get(k);
    if (!range || all.length === 0) return all;
    const from = Date.parse(all[0].bucketStart) >= range.fromMs ? 0 : this.countBefore(symbol, timeframe, range.fromMs);
    const to = Date.parse(all[all.length - 1].bucketStart) < range.toMs ? all.length : this.countBefore(symbol, timeframe, range.toMs);
    return from === 0 && to === all.length ? all : all.slice(from, to);
  }

  latestBar(symbol: string, timeframe: string): Bar | undefined {
    return this.series_.get(this.key(symbol, timeframe))?.at(-1);
  }

  mergeStockDay(symbol: string, bars: Bar[], startMs: number, endMs: number, queryRev: number): void {
    const k = this.key(symbol, "1s");
    const byTime = new Map(bars.map((bar) => [bar.bucketStart, bar]));
    const revisions = this.secondLiveRevs.get(k);
    for (const bar of this.series_.get(k) ?? []) {
      const at = Date.parse(bar.bucketStart);
      if (at < startMs || at >= endMs) {
        revisions?.delete(bar.bucketStart);
      } else if (!byTime.has(bar.bucketStart) || (revisions?.get(bar.bucketStart) ?? 0) > queryRev) {
        byTime.set(bar.bucketStart, bar);
      }
    }
    this.series_.set(k, [...byTime.values()].sort((a, b) => a.bucketStart.localeCompare(b.bucketStart)));
    this.visible.set(k, { fromMs: startMs, toMs: endMs });
    this.bumpRev(k, true);
  }

  captureWindow(symbol: string, timeframe: string): readonly Bar[] {
    return this.series_.get(this.key(symbol, timeframe))?.slice() ?? [];
  }

  mergeWindow(symbol: string, timeframe: string, bars: Bar[], fromMs: number, toMs: number, select = true, before?: readonly Bar[]): void {
    const k = this.key(symbol, timeframe);
    const byTime = new Map((this.series_.get(k) ?? []).map((b) => [b.bucketStart, b]));
    const prior = before && new Map(before.map((bar) => [bar.bucketStart, bar]));
    for (const bar of bars) {
      const current = byTime.get(bar.bucketStart);
      if (!prior || !current || current === prior.get(bar.bucketStart)) byTime.set(bar.bucketStart, bar);
    }
    this.series_.set(k, [...byTime.values()].sort((a, b) => a.bucketStart.localeCompare(b.bucketStart)));
    const ranges = [...(this.covered.get(k) ?? []), { fromMs, toMs }].sort((a, b) => a.fromMs - b.fromMs);
    const merged: { fromMs: number; toMs: number }[] = [];
    for (const range of ranges) {
      const last = merged[merged.length - 1];
      if (last && range.fromMs <= last.toMs) last.toMs = Math.max(last.toMs, range.toMs);
      else merged.push({ ...range });
    }
    this.covered.set(k, merged);
    if (select) {
      const current = this.visible.get(k);
      this.visible.set(k, current
        ? { fromMs: Math.min(current.fromMs, fromMs), toMs: Math.max(current.toMs, toMs) }
        : { fromMs, toMs });
    }
    this.bumpRev(k, true);
  }

  selectWindow(symbol: string, timeframe: string, fromMs: number, toMs: number): void {
    const k = this.key(symbol, timeframe);
    this.visible.set(k, { fromMs, toMs });
    this.bumpRev(k, true);
  }

  expandWindow(symbol: string, timeframe: string, fromMs: number, toMs: number): void {
    const k = this.key(symbol, timeframe);
    const current = this.visible.get(k);
    this.visible.set(k, current
      ? { fromMs: Math.min(current.fromMs, fromMs), toMs: Math.max(current.toMs, toMs) }
      : { fromMs, toMs });
    this.bumpRev(k, true);
  }

  clearSelection(symbol: string, timeframe: string): void {
    const k = this.key(symbol, timeframe);
    if (this.visible.delete(k)) this.bumpRev(k, true);
  }

  countBefore(symbol: string, timeframe: string, timeMs: number): number {
    const all = this.series_.get(this.key(symbol, timeframe)) ?? [];
    let lo = 0; let hi = all.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (Date.parse(all[mid].bucketStart) < timeMs) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  missingRanges(symbol: string, timeframe: string, fromMs: number, toMs: number): { fromMs: number; toMs: number }[] {
    let cursor = fromMs; const out: { fromMs: number; toMs: number }[] = [];
    for (const range of this.covered.get(this.key(symbol, timeframe)) ?? []) {
      if (range.toMs <= cursor) continue;
      if (range.fromMs >= toMs) break;
      if (range.fromMs > cursor) out.push({ fromMs: cursor, toMs: Math.min(range.fromMs, toMs) });
      cursor = Math.max(cursor, range.toMs);
    }
    if (cursor < toMs) out.push({ fromMs: cursor, toMs });
    return out;
  }

  inProgressBar(symbol: string, timeframe: string): Bar | undefined {
    const arr = this.series_.get(this.key(symbol, timeframe));
    const last = arr?.[arr.length - 1];
    return last?.inProgress ? last : undefined;
  }

  /**
   * Per-(symbol, timeframe) revision when both are given (starts at 0,
   * increments by 1 on each apply() for that key). Omitting either falls
   * back to the existing global PaintStore revision — back-compat for
   * callers not yet migrated to key-scoped reads.
   */
  getRev(symbol?: string, timeframe?: string): number {
    if (symbol === undefined || timeframe === undefined) return super.getRev();
    return this.revs.get(this.key(symbol, timeframe)) ?? 0;
  }

  // prependBatch inserts a strictly-older, ascending run at the FRONT of a
  // series (the deep-history BarPrepend delta). Bars not strictly older than the
  // current earliest are dropped (idempotent against reconnect re-snapshots).
  private prependBatch(older: Bar[]): void {
    if (older.length === 0) return;
    const first = older[0];
    const k = this.key(first.symbol, first.timeframe);
    const arr = this.series_.get(k) ?? [];
    const earliest = arr[0]?.bucketStart;
    const fresh = earliest === undefined ? older : older.filter((b) => b.bucketStart < earliest);
    if (fresh.length === 0) return;
    fresh.sort((a, b) => (a.bucketStart < b.bucketStart ? -1 : a.bucketStart > b.bucketStart ? 1 : 0));
    this.series_.set(k, [...fresh, ...arr]);
    this.bumpRev(k, true);
  }
}
