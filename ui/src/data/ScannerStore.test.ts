import { describe, it, expect, vi } from "vitest";
import { ScannerStore } from "./ScannerStore";
import type { ScannerRankPayload, ScanHitPayload, SnapshotMsg, DeltaMsg } from "../wire/contract";

const rank = (kind: "snapshot" | "delta", session: string, payload: Partial<ScannerRankPayload>, scannerId = "legacy") =>
  ({ kind, topic: "scanner.rank", key: `${scannerId}/${session}`, payload: {
    scannerId, session, refreshedAt: "", discoveryAt: "", status: "ready", rows: [], ...payload,
  } } as SnapshotMsg | DeltaMsg);
const hit = (session: string, payload: Partial<ScanHitPayload>, scannerId = "legacy") =>
  ({ kind: "delta", topic: "scanner.hit", key: `${scannerId}/${session}`, payload: { scannerId, session, symbol: "", at: "", ...payload } } as DeltaMsg);
const r = (symbol: string, changePct: number) =>
  ({ symbol, shortSellRestricted: false, changePct, last: 1, floatShares: 1_000_000, volume: 1000, sessionVolume: 1000, turnover: null, relativeVolume: null, shortInterest: null, shortInterestAsOf: null });

describe("ScannerStore", () => {
  it("requires a fresh rank from the same board and session after reconnect", () => {
    const store = new ScannerStore();
    store.apply(rank("snapshot", "rth", { rows: [r("A", 12)] }, "desk/source"));
    store.disconnect();
    expect(store.view("rth", "desk/source").rows).toHaveLength(1);
    expect(store.receivedRank("desk/source", "rth")).toBe(false);
    store.apply(rank("snapshot", "rth", {}, "desk/other"));
    expect(store.receivedRank("desk/source", "rth")).toBe(false);
    store.apply(rank("delta", "rth", { rows: [r("B", 12)] }, "desk/source"));
    expect(store.receivedRank("desk/source", "rth")).toBe(true);
  });

  it("alerts once when the first symbol arrives after a silent empty refresh", () => {
    const s = new ScannerStore();
    const onHit = vi.fn();
    s.onNewHit(onHit);
    s.apply(rank("snapshot", "rth", { rows: [r("A", 12)] }));
    s.apply(rank("delta", "rth", { baseline: true, refreshRevision: 1, refreshResult: { requestId: "one" } }));
    expect(onHit).not.toHaveBeenCalled();
    expect(s.view("rth").rows).toEqual([]);
    s.apply(rank("delta", "rth", { refreshRevision: 1, rows: [r("A", 11)] }));
    expect(s.view("rth").rows[0].isUnseen).toBe(true);
    s.apply(hit("rth", { symbol: "A" }));
    expect(onHit.mock.calls).toEqual([["A"]]);
  });
  it("normalizes legacy rows without REL VOL", () => {
    const s = new ScannerStore();
    s.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket", payload: {
      refreshedAt: "2026-07-06T13:00:00Z",
      rows: [{ symbol: "US.LEGACY", shortSellRestricted: false, changePct: 1, last: 1, floatShares: null, volume: 1 }],
    } } as unknown as SnapshotMsg);
    expect(s.view("premarket").rows[0].relativeVolume).toBeNull();
    expect(s.view("premarket").rows[0].sessionVolume).toBeNull();
    expect(s.view("premarket").rows[0].turnover).toBeNull();
    expect(s.view("premarket").rows[0].shortInterest).toBeNull();
    expect(s.view("premarket").rows[0].shortInterestAsOf).toBeNull();
  });

  it("snapshot seeds the baseline without flashing", () => {
    const s = new ScannerStore();
    s.apply(rank("snapshot", "premarket", { refreshedAt: "t0", rows: [r("A", 5), r("B", 3)] }));
    const v = s.view("premarket");
    expect(v.refreshedAt).toBe("t0");
    expect(v.rows.every((row) => !row.isNewHit && !row.muted)).toBe(true);
  });

  it("delta flashes newcomers and mutes carried-over rows", () => {
    const s = new ScannerStore();
    s.apply(rank("snapshot", "premarket", { refreshedAt: "t0", rows: [r("A", 5)] }));
    s.apply(rank("delta", "premarket", { refreshedAt: "t1", rows: [r("A", 6), r("B", 9)] }));
    const byId = Object.fromEntries(s.view("premarket").rows.map((row) => [row.symbol, row]));
    expect(byId.B.isNewHit).toBe(true);
    expect(byId.A.isNewHit).toBe(false);
    expect(byId.A.muted).toBe(true);
  });

  it("a second delta no longer flashes a now-seen symbol", () => {
    const s = new ScannerStore();
    s.apply(rank("snapshot", "premarket", { refreshedAt: "t0", rows: [r("A", 5)] }));
    s.apply(rank("delta", "premarket", { refreshedAt: "t1", rows: [r("A", 6), r("B", 9)] }));
    s.apply(rank("delta", "premarket", { refreshedAt: "t2", rows: [r("A", 6), r("B", 9)] }));
    expect(s.view("premarket").rows.find((row) => row.symbol === "B")?.isNewHit).toBe(false);
  });

  it("scanner.hit force-flashes a symbol present in the current ranking", () => {
    const s = new ScannerStore();
    s.apply(rank("snapshot", "premarket", { refreshedAt: "t0", rows: [r("A", 5)] }));
    s.apply(hit("premarket", { symbol: "A", at: "t0.5" }));
    expect(s.view("premarket").rows.find((row) => row.symbol === "A")?.isNewHit).toBe(true);
  });

  it("resetSeen silently re-baselines; the next delta does not flash carried-over rows", () => {
    const s = new ScannerStore();
    s.apply(rank("snapshot", "premarket", { refreshedAt: "t0", rows: [r("A", 5)] }));
    s.apply(rank("delta", "premarket", { refreshedAt: "t1", rows: [r("A", 6)] }));
    s.resetSeen("premarket");
    s.apply(rank("delta", "premarket", { refreshedAt: "t2", rows: [r("A", 6)] })); // empty seen ⇒ silent baseline
    expect(s.view("premarket").rows[0].isNewHit).toBe(false);
  });

  it("sessions are isolated (independent seen-sets)", () => {
    const s = new ScannerStore();
    s.apply(rank("snapshot", "premarket", { refreshedAt: "t0", rows: [r("A", 5)] }));
    s.apply(rank("snapshot", "rth", { refreshedAt: "t1", rows: [r("A", 2)] })); // rth baseline (silent)
    s.apply(rank("delta", "rth", { refreshedAt: "t2", rows: [r("A", 2), r("B", 9)] }));
    const rth = Object.fromEntries(s.view("rth").rows.map((row) => [row.symbol, row]));
    expect(rth.B.isNewHit).toBe(true);  // new in rth
    expect(rth.A.isNewHit).toBe(false); // carried over in rth
    expect(s.view("premarket").rows[0].isNewHit).toBe(false); // premarket untouched
  });

  it("follows the RTH board while the last confirmed price is still premarket", () => {
    const s = new ScannerStore();
    const early = "2026-07-08T13:29:59Z";
    const open = "2026-07-08T13:30:01Z";
    s.apply(rank("snapshot", "premarket", { sessionAt: early, refreshedAt: early, rows: [r("A", 30)] }));
    s.apply(rank("delta", "rth", { sessionAt: open, refreshedAt: early, rows: [r("A", 30)] }));
    expect(s.currentView().session).toBe("rth");
    expect(s.currentView().rows[0].changePct).toBe(30);
    s.apply(rank("delta", "rth", { sessionAt: open, refreshedAt: open, rows: [r("A", 2)] }));
    expect(s.currentView().rows[0].changePct).toBe(2);
  });

  it("silently seeds recovered rows alongside real RTH arrivals", () => {
    const s = new ScannerStore();
    const onHit = vi.fn();
    s.onNewHit(onHit);
    s.apply(rank("snapshot", "rth", { rows: [r("A", 10)] }));
    s.apply(rank("delta", "rth", { rows: [r("A", 2), r("EARLY", 25), r("LIVE", 30)], quietSymbols: ["EARLY"] }));
    expect(onHit.mock.calls).toEqual([["LIVE"]]);
    const rows = Object.fromEntries(s.currentView().rows.map((row) => [row.symbol, row]));
    expect(rows.EARLY.isUnseen).toBe(false);
    expect(rows.LIVE.isUnseen).toBe(true);
  });

  it("keeps each panel board, seen-set, and new-hit listener independent", () => {
    const s = new ScannerStore();
    const aHit = vi.fn();
    const bHit = vi.fn();
    s.onNewHit(aHit, "main/scanner-a");
    s.onNewHit(bHit, "main/scanner-b");
    s.apply(rank("snapshot", "rth", { refreshedAt: "t0", rows: [r("A", 5)] }, "main/scanner-a"));
    s.apply(rank("snapshot", "rth", { refreshedAt: "t0", rows: [r("A", 5)] }, "main/scanner-b"));
    s.apply(rank("delta", "rth", { refreshedAt: "t1", rows: [r("A", 6), r("B", 9)] }, "main/scanner-a"));
    expect(aHit).toHaveBeenCalledWith("B");
    expect(bHit).not.toHaveBeenCalled();
    expect(s.view("rth", "main/scanner-a").rows.map((row) => row.symbol)).toEqual(["A", "B"]);
    expect(s.view("rth", "main/scanner-b").rows.map((row) => row.symbol)).toEqual(["A"]);
  });

  it("removes only the deleted panel's cached boards", () => {
    const s = new ScannerStore();
    s.apply(rank("snapshot", "rth", { refreshedAt: "2026-10-03T13:00:00Z", rows: [r("A", 5)] }, "main/scanner-a"));
    s.apply(rank("snapshot", "rth", { refreshedAt: "2026-10-03T13:00:00Z", rows: [r("B", 5)] }, "main/scanner-b"));
    s.apply({ kind: "delta", topic: "scanner.rank", key: "main/scanner-a", payload: {
      scannerId: "main/scanner-a", session: "", refreshedAt: "", discoveryAt: "", status: "deleted", rows: [],
    } } as DeltaMsg);
    expect(s.currentView("main/scanner-a").session).toBeNull();
    expect(s.currentView("main/scanner-b").rows.map((row) => row.symbol)).toEqual(["B"]);
  });

  it("clears a closed panel board on its paused baseline", () => {
    const s = new ScannerStore();
    s.apply(rank("snapshot", "rth", { refreshedAt: "t0", rows: [r("A", 5)] }, "main/scanner-a"));
    s.apply(rank("delta", "rth", { status: "paused", baseline: true, rows: [] }, "main/scanner-a"));
    expect(s.view("rth", "main/scanner-a").rows).toEqual([]);
    expect(s.view("rth", "main/scanner-a").status).toBe("paused");
    expect(s.currentView("main/scanner-a").status).toBe("paused");
  });

  it("a reconnect re-snapshot is a clean baseline (no flash, no stale mute)", () => {
    const s = new ScannerStore();
    s.apply(rank("snapshot", "premarket", { refreshedAt: "t0", rows: [r("A", 5)] }));
    s.apply(rank("delta", "premarket", { refreshedAt: "t1", rows: [r("A", 6)] })); // A seen → muted
    s.apply(rank("snapshot", "premarket", { refreshedAt: "t2", rows: [r("A", 6), r("B", 3)] })); // reconnect
    expect(s.view("premarket").rows.every((row) => !row.isNewHit && !row.muted)).toBe(true);
  });

  it("view of an unknown session is empty", () => {
    expect(new ScannerStore().view("afterhours")).toEqual({ rows: [], refreshedAt: null, discoveryAt: null, status: null, filters: null });
  });
});

// Distinct name to avoid colliding with the file's existing `rank(kind, session, payload)`.
const rankMsg = (kind: "snapshot" | "delta", symbols: string[]) => ({
  kind, topic: "scanner.rank" as const, key: "premarket",
  payload: { scannerId: "legacy", session: "premarket", refreshedAt: "2026-07-06T13:00:00Z", discoveryAt: "2026-07-06T13:00:00Z", status: "ready" as const, rows: symbols.map((symbol) => ({ symbol, shortSellRestricted: false, changePct: 5, last: 1, floatShares: 1, volume: 1, sessionVolume: 1, turnover: null, relativeVolume: null, shortInterest: null, shortInterestAsOf: null })) },
} as SnapshotMsg | DeltaMsg);

describe("ScannerStore.onNewHit", () => {
  it("first delta is a silent baseline; genuinely-new later rows fire", () => {
    const s = new ScannerStore();
    const cb = vi.fn();
    s.onNewHit(cb);
    s.apply(rankMsg("delta", ["AAA"]));        // empty seen ⇒ silent baseline
    s.apply(rankMsg("delta", ["AAA", "BBB"])); // BBB new ⇒ fires
    expect(cb.mock.calls.map((c) => c[0])).toEqual(["BBB"]);
  });

  it("is silent on snapshots and for already-seen symbols", () => {
    const s = new ScannerStore();
    const cb = vi.fn();
    s.onNewHit(cb);
    s.apply(rankMsg("snapshot", ["AAA"]));  // seeds silently
    s.apply(rankMsg("delta", ["AAA"]));     // already seen
    expect(cb).not.toHaveBeenCalled();
  });

  it("fires on a scanner.hit force-flash even for an already-seen symbol", () => {
    const s = new ScannerStore();
    const cb = vi.fn();
    s.onNewHit(cb);
    s.apply(rankMsg("snapshot", ["AAA"]));  // AAA now seen, silent
    s.apply({ kind: "delta", topic: "scanner.hit", key: "premarket", payload: { scannerId: "legacy", session: "premarket", symbol: "AAA", at: "2026-07-06T13:01:00Z" } });
    expect(cb).toHaveBeenCalledWith("AAA");
  });
});

describe("ScannerStore.currentView", () => {
  const iso = (h: number) => `2026-07-08T${String(h).padStart(2, "0")}:00:00.000Z`;

  it("returns null session when no data has arrived", () => {
    expect(new ScannerStore().currentView()).toEqual({ session: null, rows: [], refreshedAt: null, discoveryAt: null, status: null, filters: null });
  });

  it("returns the session with the freshest refreshedAt", () => {
    const s = new ScannerStore();
    s.apply(rank("snapshot", "premarket", { refreshedAt: iso(8), rows: [r("A", 5)] }));
    s.apply(rank("snapshot", "rth", { refreshedAt: iso(10), rows: [r("B", 9)] }));
    expect(s.currentView().session).toBe("rth");
    expect(s.currentView().rows[0].symbol).toBe("B");
  });

  it("keeps visible rows while their first quote snapshot is pending", () => {
    const s = new ScannerStore();
    s.apply(rank("snapshot", "rth", { refreshedAt: "", rows: [r("B", 9)] }));
    expect(s.currentView().session).toBe("rth");
    expect(s.currentView().rows[0].symbol).toBe("B");
    expect(s.currentView().refreshedAt).toBe("");
  });

  it("follows the rollover as a newer session overtakes", () => {
    const s = new ScannerStore();
    s.apply(rank("snapshot", "rth", { refreshedAt: iso(10), rows: [r("B", 9)] }));
    expect(s.currentView().session).toBe("rth");
    s.apply(rank("snapshot", "afterhours", { refreshedAt: iso(17), rows: [r("C", 4)] }));
    expect(s.currentView().session).toBe("afterhours");
  });
});
