import { PaintStore } from "./store";
import type { SnapshotMsg, DeltaMsg, IndicatorSeriesWindow } from "../wire/contract";
import { perf } from "../perf/PerfMonitor";

export interface IndicatorPoint { timeMs: number; value: number }

// One strictly ascending, unique series per indicator instanceId (delivered as the
// message `key`). Snapshot replaces the whole series (backfill); delta appends a
// new point, or inserts/upserts at its chronological position when it arrives late.
export class IndicatorStore extends PaintStore {
  private readonly wireSeries = new Map<string, { key: string; liveDuringQuery?: Set<number> }>();
  private readonly loading = new Set<string>();
  private readonly byInstance = new Map<string, IndicatorPoint[]>();
  // Bumped per instanceId on every apply()/reset() for that id — backs the
  // key-scoped getRev(instanceId) overload below. The base PaintStore's own
  // rev counter (bumped via markDirty()) still backs the no-arg getRev()
  // global fallback, unchanged.
  private readonly revs = new Map<string, number>();
  private readonly historyRevs = new Map<string, number>();
  private readonly visible = new Map<string, { fromMs: number; toMs: number }>();

  private bumpRev(id: string, historyChanged = false): void {
    const rev = (this.revs.get(id) ?? 0) + 1;
    this.revs.set(id, rev);
    if (historyChanged) this.historyRevs.set(id, rev);
    this.markDirty();
  }

  getHistoryRev(id: string): number { return this.historyRevs.get(id) ?? 0; }

  forChart(panelId: string) {
    // Some older workspaces reused saved indicator IDs across panels.
    const prefix = `${panelId.length}:${panelId}`;
    const key = (slot: string) => prefix + slot;
    return {
      key,
      series: (slot: string) => this.series(key(slot)),
      getRev: (slot: string) => this.getRev(key(slot)),
      getHistoryRev: (slot: string) => this.getHistoryRev(key(slot)),
      reset: (slot: string) => this.reset(key(slot)),
    };
  }

  registerWireSeries(keys: ReadonlyMap<string, string>): () => void {
    for (const [wireKey, key] of keys) {
      this.wireSeries.set(wireKey, { key });
      this.loading.add(key);
    }
    return () => {
      for (const [wireKey, key] of keys) {
        this.wireSeries.delete(wireKey);
        this.loading.delete(key);
      }
    };
  }

  applyWire(message: SnapshotMsg | DeltaMsg): void {
    const binding = this.wireSeries.get(message.key ?? "");
    if (!binding) return;
    if (message.kind === "delta") binding.liveDuringQuery?.add((message.payload as IndicatorPoint).timeMs);
    this.apply(message, binding.key);
  }

  beginWireHistory(keys: readonly string[]) {
    const arrivals = new Map<string, Set<number>>();
    for (const wireKey of keys) {
      const binding = this.wireSeries.get(wireKey);
      if (!binding) continue;
      binding.liveDuringQuery = new Set();
      arrivals.set(wireKey, binding.liveDuringQuery);
    }
    return {
      merge: (series: IndicatorSeriesWindow[], fromMs: number) => {
        const pointsByKey = new Map(series.map(({ seriesKey, points }) => [seriesKey, points]));
        for (const [wireKey, live] of arrivals) {
          const binding = this.wireSeries.get(wireKey);
          if (!binding) continue;
          const points = pointsByKey.get(wireKey) ?? [];
          this.loading.delete(binding.key);
          this.mergeWindow(binding.key, points.filter(point => !live.has(point.timeMs)), fromMs, Number.POSITIVE_INFINITY);
        }
      },
      dispose: () => {
        for (const wireKey of arrivals.keys()) {
          const binding = this.wireSeries.get(wireKey);
          if (binding) delete binding.liveDuringQuery;
        }
      },
    };
  }

  apply(m: SnapshotMsg | DeltaMsg, id = m.key ?? ""): void {
    if (m.kind === "snapshot") {
      const byTime = new Map<number, IndicatorPoint>();
      for (const point of m.payload as IndicatorPoint[]) byTime.set(point.timeMs, point);
      const pts = [...byTime.values()].sort((a, b) => a.timeMs - b.timeMs);
      this.byInstance.set(id, pts);
      this.bumpRev(id, true);
      return;
    }
    const pt = m.payload as IndicatorPoint;
    const arr = this.byInstance.get(id) ?? [];
    const last = arr[arr.length - 1];
    if (!last || pt.timeMs > last.timeMs) {
      arr.push(pt); // common case: a genuinely newer point at the tail
    } else {
      let i = arr.length - 1;
      while (i >= 0 && arr[i].timeMs > pt.timeMs) i--;
      if (i >= 0 && arr[i].timeMs === pt.timeMs) {
        if (arr[i].value === pt.value) {
          perf.countUnchanged();
          return;
        }
        arr[i] = pt;
      } else {
        arr.splice(i + 1, 0, pt);
      }
    }
    this.byInstance.set(id, arr);
    this.bumpRev(id, last !== undefined && pt.timeMs < last.timeMs);
  }

  series(instanceId: string): IndicatorPoint[] {
    if (this.loading.has(instanceId)) return [];
    const all = this.byInstance.get(instanceId) ?? [];
    const range = this.visible.get(instanceId);
    if (!range || all.length === 0) return all;
    if (all[0].timeMs >= range.fromMs && all[all.length - 1].timeMs < range.toMs) return all;
    return all.filter((p) => p.timeMs >= range.fromMs && p.timeMs < range.toMs);
  }

  mergeWindow(instanceId: string, points: IndicatorPoint[], fromMs: number, toMs: number, select = true): void {
    const byTime = new Map((this.byInstance.get(instanceId) ?? []).map((p) => [p.timeMs, p]));
    for (const point of points) byTime.set(point.timeMs, point);
    this.byInstance.set(instanceId, [...byTime.values()].sort((a, b) => a.timeMs - b.timeMs));
    if (select) this.visible.set(instanceId, { fromMs, toMs });
    this.bumpRev(instanceId, true);
  }

  // Drop a series' points — called on symbol/timeframe switch so the previous
  // symbol's data doesn't linger under the new one until its snapshot arrives.
  // Also bumps the instance's rev: an indicator disappearing is a real visual
  // change a per-instance consumer must see, not just new/updated points.
  reset(instanceId: string): void {
    this.byInstance.delete(instanceId);
    // The selected viewport belongs to the same symbol/timeframe generation as
    // the points. Keeping it would filter a newly re-specified indicator through
    // the previous timeframe's window before the follow-up query lands.
    this.visible.delete(instanceId);
    this.bumpRev(instanceId, true);
  }

  /**
   * Per-instanceId revision when given (starts at 0, increments by 1 on each
   * apply()/reset() for that id). Omitting it falls back to the existing
   * global PaintStore revision — back-compat for callers not yet migrated to
   * key-scoped reads.
   */
  getRev(instanceId?: string): number {
    if (instanceId === undefined) return super.getRev();
    return this.revs.get(instanceId) ?? 0;
  }
}
