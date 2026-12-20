import { describe, it, expect, vi } from "vitest";
import { makeStores, routeToStore, connectStores } from "./registry";
import type { SnapshotMsg, DeltaMsg, TopicName, Tick } from "../wire/contract";
import { perf } from "../perf/PerfMonitor";

describe("routeToStore", () => {
  it("dispatches each topic to its store", () => {
    const stores = makeStores();
    routeToStore(stores, { kind: "snapshot", topic: "md.quote", key: "US.AAPL",
      payload: { symbol: "US.AAPL", bid: 1, ask: 2, last: 1.5, ts: "t" } });
    expect(stores.quote.get("US.AAPL")?.last).toBe(1.5);

    routeToStore(stores, { kind: "snapshot", topic: "sys.health",
      payload: { links: [{ link: "ui-engine", ms: 1, min: 1, avg: 1, max: 1, status: "ok" }] } });
    expect(stores.health.getSnapshot().links).toHaveLength(1);
  });

  it("routes active indicator subscriptions to their chart slots and discards retired points", () => {
    const stores = makeStores();
    const retire = stores.indicators.registerWireSeries(new Map([["active#signal", "macd-1#signal"]]));
    routeToStore(stores, { kind: "snapshot", topic: "md.indicator", key: "active#signal",
      payload: [{ timeMs: 1000, value: 10 }] });
    const history = stores.indicators.beginWireHistory(["active#signal"]);
    routeToStore(stores, { kind: "delta", topic: "md.indicator", key: "active#signal",
      payload: { timeMs: 1000, value: 11 } });
    expect(stores.indicators.series("macd-1#signal")).toEqual([]);
    history.merge([{ seriesKey: "active#signal", points: [{ timeMs: 500, value: 9 }, { timeMs: 1000, value: 10 }] }], 500);
    history.dispose();
    retire();
    routeToStore(stores, { kind: "delta", topic: "md.indicator", key: "active#signal",
      payload: { timeMs: 1000, value: 12 } });
    expect(stores.indicators.series("macd-1#signal")).toEqual([{ timeMs: 500, value: 9 }, { timeMs: 1000, value: 11 }]);
    expect(stores.indicators.series("active#signal")).toEqual([]);
  });

  it("reports the md.tape payload's tick count to the shared perf singleton", () => {
    const stores = makeStores();
    const ticks: Tick[] = [
      { symbol: "US.AAPL", price: 1, size: 1, direction: "BUY", transactionType: "regular", significance: "none", condition: "automaticMatch", rawType: 1, rawTypeSign: 0, deliverySource: "realtime", rangeEligible: true, lastEligible: true, volumeEligible: true, ts: "t" },
      { symbol: "US.AAPL", price: 1, size: 1, direction: "SELL", transactionType: "regular", significance: "large", condition: "automaticMatch", rawType: 1, rawTypeSign: 0, deliverySource: "realtime", rangeEligible: true, lastEligible: true, volumeEligible: true, ts: "t" },
    ];
    const spy = vi.spyOn(perf, "countTicks");
    routeToStore(stores, { kind: "delta", topic: "md.tape", payload: ticks });
    expect(spy).toHaveBeenCalledWith(2);
    expect(stores.health.getSnapshot().feedConnected).toBe(true);
    spy.mockRestore();
  });

  it("routes md.tape.status to the low-frequency status store", () => {
    const stores = makeStores();
    routeToStore(stores, { kind: "delta", topic: "md.tape.status", payload: {
      symbol: "US.AAPL", pool: "EXTENDED", baselineCount: 10, largeAvailable: false, largeThreshold: 0,
      exceptionalAvailable: false, exceptionalThreshold: 0, provisional: true, full: false, state: "warming",
    }});
    expect(stores.tapeStatus.get("US.AAPL")?.pool).toBe("EXTENDED");
  });
});

describe("connectStores", () => {
  it("subscribes requested topics and routes their messages", () => {
    const stores = makeStores();
    const handlers = new Map<string, (m: SnapshotMsg | DeltaMsg) => void>();
    const fakeClient = {
      subscribe(topic: TopicName, cb: (m: SnapshotMsg | DeltaMsg) => void) {
        handlers.set(topic, cb);
        return () => handlers.delete(topic);
      },
    };
    const dispose = connectStores(fakeClient, stores, ["md.quote", "sys.health"]);
    expect([...handlers.keys()].sort()).toEqual(["md.quote", "sys.health"]);

    handlers.get("md.quote")!({ kind: "snapshot", topic: "md.quote", key: "US.X",
      payload: { symbol: "US.X", bid: 1, ask: 2, last: 3, ts: "t" } });
    expect(stores.quote.get("US.X")?.last).toBe(3);

    dispose();
    expect(handlers.size).toBe(0);
  });
});
