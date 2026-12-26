// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import {
  ChartController, LEFT_PAD_BARS, bandsFromBars, fillEmptyTenSecondSlots, fillSecondsSlots,
  type BarReader, type IndicatorController, type CommandSender,
} from "./ChartController";
import type { ChartApiFacade, CrosshairMove, LwcSeries } from "./ChartApiFacade";
import { LIGHT, DARK } from "../palette";
import type { Bar } from "../../wire/contract";
import { defaultVolumeIndicator, withDefaultParams } from "./indicatorSeries";
import type { Band } from "./sessions";
import { IndicatorStore } from "../../data/IndicatorStore";
import { BarStore } from "../../data/BarStore";

it("shows covered quiet seconds but leaves a confirmed interruption blank", () => {
  const start = Date.parse("2026-12-24T09:00:00Z");
  const day = { startMs: start, openMs: start + 19_800_000, closeMs: start + 32_400_000, endMs: start + 46_800_000, nextMs: start + 345_600_000 };
  const at = (seconds: number): Bar => ({
    symbol: "US.AAPL", timeframe: "1s", bucketStart: new Date(start + seconds * 1000).toISOString(),
    o: 10, h: 10, l: 10, c: 10, v: 100, inProgress: false,
  });
  const bars = [at(5), { ...at(9), c: 11 }, { ...at(12), gap: true, volumeOnly: true, v: 7, secondLive: true }];
  const display = fillSecondsSlots(bars, start + 14_900, false, 1000, day);
  expect(display.filter(bar => bar.synthetic).map(bar => bar.bucketStart)).toEqual([at(6), at(7), at(8), at(13)].map(bar => bar.bucketStart));
  expect(display.filter(bar => bar.dataGap).map(bar => bar.bucketStart)).toEqual([at(10), at(11)].map(bar => bar.bucketStart));
  expect(display.find(bar => bar.volumeOnly)?.v).toBe(7);
});

function fakeSeries(onAppend?: () => void): LwcSeries & { calls: string[]; updates: unknown[]; setDataCalls: unknown[][]; orderCalls: number[]; optionCalls: unknown[];
  priceLines: Array<{ options: Record<string, unknown>; removed: boolean }> } {
  const calls: string[] = [];
  const updates: unknown[] = [];
  const setDataCalls: unknown[][] = [];
  const orderCalls: number[] = [];
  const optionCalls: unknown[] = [];
  const priceLines: Array<{ options: Record<string, unknown>; removed: boolean; applyOptions: (options: unknown) => void }> = [];
  let lastTime = -Infinity;
  const timeOf = (value: unknown): number | null => {
    const time = (value as { time?: unknown } | null)?.time;
    return typeof time === "number" && Number.isFinite(time) ? time : null;
  };
  return {
    calls, updates, setDataCalls, orderCalls, optionCalls, priceLines,
    setData: (data) => {
      calls.push("setData");
      setDataCalls.push(data as unknown[]);
      lastTime = timeOf(data[data.length - 1]) ?? -Infinity;
    },
    update: (bar, historicalUpdate) => {
      const time = timeOf(bar);
      if (!historicalUpdate && time !== null && time < lastTime) throw new Error("Cannot update oldest data");
      if (time !== null && time > lastTime) { onAppend?.(); lastTime = time; }
      calls.push("update"); updates.push(bar);
    },
    applyOptions: (o) => { calls.push("applyOptions"); optionCalls.push(o); },
    createPriceLine: (options) => {
      const line = { options: options as Record<string, unknown>, removed: false,
        applyOptions: (next: unknown) => { line.options = { ...line.options, ...next as object }; } };
      priceLines.push(line);
      return line;
    },
    removePriceLine: (line) => { const found = priceLines.find((candidate) => candidate === line); if (found) found.removed = true; },
    setSeriesOrder: (order) => { calls.push("setSeriesOrder"); orderCalls.push(order); },
  };
}

function fakeFacade() {
  const created: Array<{ kind: string; pane: number; options: unknown; series: ReturnType<typeof fakeSeries> }> = [];
  const scaleMargins: Array<{ id: string; margins: { top: number; bottom: number } }> = [];
  const stretchFactors = new Map<number, number>();
  const setVisibleRangeCalls: Array<{ from: number; to: number }> = [];
  const setVisibleLogicalRangeCalls: Array<{ from: number; to: number }> = [];
  const scroll = { value: 0 };
  const facade: ChartApiFacade & { created: typeof created; scrolls: number; resets: number; priceResets: number; bands: number; lastBands: unknown[]; scaleMargins: typeof scaleMargins }
    & { mainKind: string; screenshots: number; crosshairCb: ((event: CrosshairMove) => void) | null }
    & { watermark: string | null; lastOptions: unknown; stretchFactors: typeof stretchFactors }
    & { visibleRange: { from: number; to: number } | null; setVisibleRangeCalls: typeof setVisibleRangeCalls }
    & { visibleLogicalRange: { from: number; to: number } | null; setVisibleLogicalRangeCalls: typeof setVisibleLogicalRangeCalls; scrollPosition: number } = {
    created, scrolls: 0, resets: 0, priceResets: 0, bands: 0, lastBands: [], scaleMargins,
    mainKind: "", screenshots: 0, crosshairCb: null,
    watermark: null, lastOptions: null, stretchFactors,
    visibleRange: null, setVisibleRangeCalls, visibleLogicalRange: null, setVisibleLogicalRangeCalls,
    setMainSeries: (kind, o) => { const s = fakeSeries(() => { scroll.value--; }); created.push({ kind, pane: 0, options: o, series: s }); facade.mainKind = kind; return s; },
    takeScreenshot: () => { facade.screenshots++; return {} as unknown as HTMLCanvasElement; },
    setCrosshairPosition: () => {}, clearCrosshairPosition: () => {}, setCrosshairHorizontalLineVisible: () => {},
    subscribeCrosshairMove: (cb) => { facade.crosshairCb = cb; return () => { facade.crosshairCb = null; }; },
    paneHeights: () => [400, 120],
    paneStretchFactor: (i) => stretchFactors.get(i) ?? 1,
    setPaneStretchFactor: (i, f) => { stretchFactors.set(i, f); },
    priceScaleWidth: () => 60,
    addSeries: (kind, o, pane) => { const s = fakeSeries(); created.push({ kind, pane, options: o, series: s }); return s; },
    removeSeries: () => {},
    setPriceScaleMargins: (id, margins) => { scaleMargins.push({ id, margins }); },
    setSessionBands: (b) => { facade.bands++; facade.lastBands = b; },
    setFillMarkers: () => {},
    timeToCoordinate: () => 0,
    priceToCoordinate: () => 0,
    logicalToCoordinate: () => 0,
    coordinateToLogical: () => 0,
    coordinateToPrice: () => 0,
    setPanZoomEnabled: () => {},
    setOrderCrosshair: () => {},
    scrollToRealTime: () => { facade.scrolls++; scroll.value = 4; },
    get scrollPosition() { return scroll.value; },
    set scrollPosition(value: number) { scroll.value = value; },
    getScrollPosition: () => scroll.value,
    resetTimeScale: () => { facade.resets++; },
    resetPriceScale: () => { facade.priceResets++; },
    getVisibleRange: () => facade.visibleRange,
    setVisibleRange: (r) => { setVisibleRangeCalls.push(r); facade.visibleRange = r; },
    getVisibleLogicalRange: () => facade.visibleLogicalRange,
    setVisibleLogicalRange: (r) => { setVisibleLogicalRangeCalls.push(r); facade.visibleLogicalRange = r; },
    resize: () => {},
    applyOptions: (o) => { facade.lastOptions = { ...(facade.lastOptions as object | null), ...(o as object) }; },
    setWatermark: (t) => { facade.watermark = t; },
    remove: () => {},
  };
  return facade;
}

const bar = (bucketStart: string, c: number, inProgress = false): Bar =>
  ({ symbol: "US.AAPL", timeframe: "1m", bucketStart, o: c, h: c, l: c, c, v: 100, inProgress });
const tenSecondBar = (bucketStart: string, c: number, inProgress = false): Bar =>
  ({ ...bar(bucketStart, c, inProgress), timeframe: "10s" });
function barReaderOf(bars: Bar[]): BarReader { return { series: () => bars }; }
// A reader whose returned series can be swapped wholesale between sync() calls
// — mirrors mutableIndicatorReader below, but for bars. Used to simulate a
// symbol switch where the NEW symbol's bars are a completely different array
// (not just barReaderOf's fixed reference), independent of setSymbol's own
// resetForReload bookkeeping.
function mutableBarReader(initial: Bar[]): BarReader & { set: (b: Bar[]) => void } {
  let current = initial;
  return { series: () => current, set: (b) => { current = b; } };
}
// A timeframe-aware reader — needed to simulate a switch onto a timeframe
// whose series is empty/not-yet-arrived while another timeframe is populated
// (e.g. Daily seeded independently of a cold 1m symbol).
function barReaderByTf(byTf: Record<string, Bar[]>): BarReader {
  return { series: (_symbol, tf) => byTf[tf] ?? [] };
}
const emptyIndicators: IndicatorController = { series: () => [], reset: () => {}, getRev: () => 0 };
const addVolume = (ctrl: ChartController): void => { ctrl.addIndicator(defaultVolumeIndicator("c1")); };
function indicatorReaderOf(points: { timeMs: number; value: number }[]): IndicatorController {
  return { series: () => points, reset: () => {}, getRev: () => 0 };
}
// A reader whose series() result can be swapped between sync() calls — simulates
// IndicatorStore handing back a fresh generation (e.g. a snapshot for a different
// timeframe) mid-session, the way a rapid re-subscribe race does. reset() mirrors
// IndicatorStore.reset: drops the points, so a post-reset sync() can't redraw them.
function mutableIndicatorReader(initial: { timeMs: number; value: number }[]): IndicatorController & { set: (pts: { timeMs: number; value: number }[]) => void } {
  let points = initial;
  let revision = 0;
  return {
    series: () => points,
    set: (next) => { points = next; revision++; },
    reset: () => { points = []; revision++; },
    getRev: () => revision,
  };
}
function commandSpy(): CommandSender & { names: string[]; calls: Array<{ name: string; args: unknown }> } {
  const names: string[] = [];
  const calls: Array<{ name: string; args: unknown }> = [];
  return {
    names, calls,
    sendCommand: (n, a) => { names.push(n); calls.push({ name: n, args: a }); return Promise.resolve({ status: "accepted" }); },
  };
}

const make = (reader: BarReader, cmd = commandSpy(), ind: IndicatorController = emptyIndicators) => {
  const facade = fakeFacade();
  const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" }, { bars: reader, indicators: ind, commands: cmd });
  ctrl.mount();
  addVolume(ctrl);
  return { facade, ctrl, cmd };
};
const make10s = (reader: BarReader, cmd = commandSpy()) => {
  const facade = fakeFacade();
  const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "10s" },
    { bars: reader, indicators: emptyIndicators, commands: cmd });
  ctrl.mount();
  addVolume(ctrl);
  return { facade, ctrl, cmd };
};

it("replaces a delayed one-second placeholder without reloading earlier candles", () => {
  const first = Date.parse("2026-12-18T14:31:00Z");
  const second = (offset: number, close: number): Bar => ({
    ...bar(new Date(first + offset * 1000).toISOString(), close, false), timeframe: "1s", secondLive: true,
  });
  const store = new BarStore();
  store.apply({ kind: "snapshot", topic: "md.bars", payload: [second(0, 10), second(1, 10), second(2, 10), second(3, 10)] });
  const facade = fakeFacade();
  const controller = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1s" },
    { bars: store, indicators: emptyIndicators, commands: commandSpy() });
  controller.mount();
  addVolume(controller);
  controller.sync(first + 7000);
  const series = facade.created[0].series;
  const loads = series.setDataCalls.length;
  store.apply({ kind: "delta", topic: "md.bars", payload: second(4, 11) });
  controller.sync(first + 7100);
  expect(series.setDataCalls).toHaveLength(loads);
  expect(controller.displayBars().slice(-3).map(b => [b.c, !!b.synthetic])).toEqual([[11, false], [11, true], [11, true]]);
});

it("updates the forming 10-second candle without reclassifying completed candles", () => {
  const store = new BarStore();
  const now = Date.parse("2026-12-18T16:15:02Z");
  const bars = Array.from({ length: 1_000 }, (_, i) =>
    tenSecondBar(new Date(now - 2_000 - (999 - i) * 10_000).toISOString(), 10, i === 999));
  store.apply({ kind: "snapshot", topic: "md.bars", payload: bars });
  const { ctrl } = make10s(store);
  ctrl.sync(now);
  const latest = { ...bars[999], c: 11, h: 11, v: 120 };
  store.apply({ kind: "delta", topic: "md.bars", payload: latest });
  const format = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
  try {
    ctrl.sync(now + 1000);
    expect(ctrl.displayBars().at(-1)).toEqual(latest);
    expect(format.mock.calls.length).toBeLessThan(20);
  } finally {
    format.mockRestore();
  }
});

it("matches a fresh 10-second projection through a boundary, outage, and late real candle", () => {
  const store = new BarStore();
  const now = Date.parse("2026-11-02T14:30:00Z"); // the first open after the fall clock change
  const makeBar = (offset: number, price: number, extra?: Partial<Bar>) =>
    ({ ...tenSecondBar(new Date(now + offset).toISOString(), price), ...extra });
  store.apply({ kind: "snapshot", topic: "md.bars", payload: [
    makeBar(-40_000, 100), makeBar(-20_000, 101), makeBar(-10_000, 101),
  ] });
  let down = false;
  const { ctrl } = make10sWithViewport(store, () => down);
  function check(ms: number, suspend = false) {
    ctrl.sync(now + ms);
    expect(ctrl.displayBars()).toEqual(fillEmptyTenSecondSlots(store.series("US.AAPL", "10s"), now + ms, suspend));
  }
  function push(offset: number, price: number, extra?: Partial<Bar>) {
    store.apply({ kind: "delta", topic: "md.bars", payload: makeBar(offset, price, extra) });
  }
  check(0);
  push(0, 102);
  push(30_000, 102, { volumeOnly: true });
  check(10_000);
  check(35_000);
  push(10_000, 103);
  push(30_000, 104, { volumeOnly: true });
  check(35_000);
  down = true;
  check(55_000, true);
  down = false;
  check(55_000, true);
  push(60_000, 105, { gap: true, inProgress: true });
  check(60_000);
});

it("restores the 10-second projection after a clock correction temporarily hides all candles", () => {
  const store = new BarStore();
  const now = Date.parse("2026-12-18T15:00:00Z");
  const bars = [-20_000, -10_000, 0].map((offset) => tenSecondBar(new Date(now + offset).toISOString(), 100));
  store.apply({ kind: "snapshot", topic: "md.bars", payload: bars });
  const { ctrl } = make10s(store);
  ctrl.sync(now);
  ctrl.sync(now - 30_000);
  expect(ctrl.displayBars()).toEqual([]);
  ctrl.sync(now);
  expect(ctrl.displayBars()).toEqual(bars);
});

it("keeps the drawn 1-minute series stable between market data and the next paint", () => {
  const store = new BarStore();
  const from = Date.parse("2026-12-18T15:00:00Z");
  const first = bar(new Date(from).toISOString(), 100);
  const next = bar(new Date(from + 120_000).toISOString(), 101);
  store.mergeWindow("US.AAPL", "1m", [first], from, from + 1);
  store.expandWindow("US.AAPL", "1m", from, Infinity);
  const { ctrl } = make(store);
  ctrl.sync(from);
  store.apply({ kind: "delta", topic: "md.bars", payload: next });
  expect(ctrl.displayBars()).toEqual([first]);
  expect(ctrl.barsMs()).toEqual([from]);
  ctrl.sync(from + 120_000);
  expect(ctrl.displayBars()).toEqual([first, next]);
  expect(ctrl.barsMs()).toEqual([from, from + 120_000]);
});
const make10sWithViewport = (reader: BarReader, openDDown = () => false) => {
  const facade = fakeFacade();
  const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "10s" },
    {
      bars: reader, indicators: emptyIndicators, commands: commandSpy(),
      isOpenDDown: openDDown,
    });
  ctrl.mount();
  addVolume(ctrl);
  return { facade, ctrl };
};

describe("ChartController", () => {
  it("fills only the active 10s session with marked flat display bars", () => {
    const real = { ...bar("2026-07-06T23:59:40Z", 10), timeframe: "10s", gap: true };
    const filled = fillEmptyTenSecondSlots([real], Date.parse("2026-07-07T00:00:20Z"));
    expect(filled.map((b) => [b.bucketStart, b.o, b.h, b.l, b.c, b.v, b.synthetic, b.gap])).toEqual([
      ["2026-07-06T23:59:40Z", 10, 10, 10, 10, 100, undefined, true],
      ["2026-07-06T23:59:50.000Z", 10, 10, 10, 10, 0, true, undefined],
    ]);
  });

  it("does not copy Volume-Only metadata onto a synthetic No-Trade fill", () => {
    const real = { ...tenSecondBar("2026-07-06T13:30:00Z", 10), v: 25, volumeOnly: true };
    const filled = fillEmptyTenSecondSlots([real], Date.parse("2026-07-06T13:30:20Z"));
    expect(filled[0]).toMatchObject({ volumeOnly: true, v: 25 });
    expect(filled[0].synthetic).toBeUndefined();
    expect(filled[1]).toMatchObject({ v: 0, synthetic: true });
    expect(filled[1].volumeOnly).toBeUndefined();
  });

  it("stops gap filling at the closed-session boundary", () => {
    const real = { ...bar("2026-07-06T23:59:40Z", 10), timeframe: "10s" };
    const filled = fillEmptyTenSecondSlots([real], Date.parse("2026-07-07T13:30:20Z"));
    expect(filled.map((b) => [b.bucketStart, b.synthetic])).toEqual([
      ["2026-07-06T23:59:40Z", undefined],
      ["2026-07-06T23:59:50.000Z", true],
    ]);
  });

  it("renders completed 10s gaps flat without the current interval", () => {
    const bars = [{ ...bar("2026-07-06T13:30:00Z", 10), timeframe: "10s" }];
    const facade = fakeFacade();
    const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "10s" }, { bars: barReaderOf(bars), indicators: emptyIndicators, commands: commandSpy() });
    ctrl.mount();
    addVolume(ctrl);
    ctrl.sync(Date.parse("2026-07-06T13:30:20Z"));
    expect(facade.created[0].series.setDataCalls.at(-1)).toEqual([
      { time: Date.parse("2026-07-06T13:30:00Z") / 1000, open: 10, high: 10, low: 10, close: 10 },
      { time: Date.parse("2026-07-06T13:30:10Z") / 1000, open: 10, high: 10, low: 10, close: 10 },
    ]);
    expect(facade.created[1].series.setDataCalls.at(-1)).toEqual([
      { time: Date.parse("2026-07-06T13:30:00Z") / 1000, value: 100, color: LIGHT.volUp },
      { time: Date.parse("2026-07-06T13:30:10Z") / 1000 },
    ]);
    expect(ctrl.displayBars().at(-1)?.synthetic).toBe(true);
  });

  it("adds a No-Trade Bar only after its 10-second interval completes", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const { facade, ctrl } = make10s(barReaderOf([tenSecondBar(new Date(base).toISOString(), 10)]));
    ctrl.sync(base + 10_000);
    expect(ctrl.displayBars().map((b) => [b.bucketStart, b.synthetic])).toEqual([
      [new Date(base).toISOString(), undefined],
    ]);

    ctrl.sync(base + 20_000);
    expect(ctrl.displayBars().map((b) => [b.bucketStart, b.synthetic])).toEqual([
      [new Date(base).toISOString(), undefined],
      [new Date(base + 10_000).toISOString(), true],
    ]);
    expect(facade.created[0].series.updates.at(-1)).toEqual({ time: (base + 10_000) / 1000, open: 10, high: 10, low: 10, close: 10 });
  });

  it("does not carry No-Trade Bars across sessions or into a session without a real bar", () => {
    const premarket = { ...tenSecondBar("2026-07-06T13:29:50Z", 10), inProgress: false };
    const rth = { ...tenSecondBar("2026-07-06T13:30:20Z", 11), inProgress: false };
    expect(fillEmptyTenSecondSlots([premarket, rth], Date.parse("2026-07-06T13:30:30Z"))).toEqual([premarket, rth]);
    expect(fillEmptyTenSecondSlots([premarket], Date.parse("2026-07-06T13:30:30Z"))).toEqual([premarket]);
  });

  it("renders a confirmed Data Gap as empty time-scale slots", () => {
    const bars = [
      { ...tenSecondBar("2026-07-06T13:30:00Z", 10), gap: true },
      { ...tenSecondBar("2026-07-06T13:30:30Z", 11), gap: true },
    ];
    const filled = fillEmptyTenSecondSlots(bars, Date.parse("2026-07-06T13:30:40Z"));
    expect(filled.map((b) => [b.bucketStart, b.synthetic, b.dataGap, b.gap])).toEqual([
      ["2026-07-06T13:30:00Z", undefined, undefined, true],
      ["2026-07-06T13:30:10.000Z", undefined, true, undefined],
      ["2026-07-06T13:30:20.000Z", undefined, true, undefined],
      ["2026-07-06T13:30:30Z", undefined, undefined, true],
    ]);
  });

  it("suspends No-Trade Bars while OpenD health is down", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    let down = false;
    const reader = mutableBarReader([tenSecondBar(new Date(base).toISOString(), 10)]);
    const { ctrl } = make10sWithViewport(reader, () => down);
    ctrl.sync(base + 20_000);
    expect(ctrl.displayBars().map((b) => b.bucketStart)).toEqual([
      new Date(base).toISOString(), new Date(base + 10_000).toISOString(),
    ]);

    down = true;
    ctrl.sync(base + 30_000);
    expect(ctrl.displayBars().map((b) => b.bucketStart)).toEqual([new Date(base).toISOString()]);
  });

  it("keeps No-Trade creation suspended until raw flow resumes", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    let down = true;
    const reader = mutableBarReader([tenSecondBar(new Date(base).toISOString(), 10)]);
    const { ctrl } = make10sWithViewport(reader, () => down);
    ctrl.sync(base + 20_000);
    down = false;
    ctrl.sync(base + 30_000);
    expect(ctrl.displayBars().map((b) => b.bucketStart)).toEqual([new Date(base).toISOString()]);

    reader.set([
      tenSecondBar(new Date(base).toISOString(), 10),
      { ...tenSecondBar(new Date(base + 30_000).toISOString(), 11), gap: true },
    ]);
    ctrl.sync(base + 40_000);
    expect(ctrl.displayBars().map((b) => [b.bucketStart, b.dataGap, b.synthetic])).toEqual([
      [new Date(base).toISOString(), undefined, undefined],
      [new Date(base + 10_000).toISOString(), true, undefined],
      [new Date(base + 20_000).toISOString(), true, undefined],
      [new Date(base + 30_000).toISOString(), undefined, undefined],
    ]);
  });

  it("removes provisional No-Trade Bars when a resumed gap is confirmed", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const reader = mutableBarReader([tenSecondBar(new Date(base).toISOString(), 10)]);
    const { facade, ctrl } = make10sWithViewport(reader);
    ctrl.sync(base + 30_000);
    const beforeLogical = { from: -4, to: 2 };
    const beforeTime = { from: base / 1000 - 60, to: (base + 20_000) / 1000 };
    facade.visibleLogicalRange = beforeLogical;
    facade.visibleRange = beforeTime;
    const scrollsBefore = facade.scrolls;

    reader.set([
      tenSecondBar(new Date(base).toISOString(), 10),
      { ...tenSecondBar(new Date(base + 30_000).toISOString(), 11), gap: true },
    ]);
    ctrl.sync(base + 40_000);

    expect(ctrl.displayBars().map((b) => [b.bucketStart, b.synthetic, b.dataGap, b.gap])).toEqual([
      [new Date(base).toISOString(), undefined, undefined, undefined],
      [new Date(base + 10_000).toISOString(), undefined, true, undefined],
      [new Date(base + 20_000).toISOString(), undefined, true, undefined],
      [new Date(base + 30_000).toISOString(), undefined, undefined, true],
    ]);
    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.visibleLogicalRange).toEqual(beforeLogical);
  });

  it("preserves the viewport when the previous newest candle is completely outside", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const reader = mutableBarReader([tenSecondBar(new Date(base).toISOString(), 10)]);
    const { facade, ctrl } = make10sWithViewport(reader);
    ctrl.sync(base + 20_000);
    const before = { from: -4, to: 0.49 };
    facade.visibleLogicalRange = before;
    const scrollsBefore = facade.scrolls;

    ctrl.sync(base + 30_000);

    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual(before);
  });

  it("follows when any part of the previous newest candle is visible", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const { facade, ctrl } = make10sWithViewport(barReaderOf([tenSecondBar(new Date(base).toISOString(), 10)]));
    ctrl.sync(base + 20_000);
    facade.visibleLogicalRange = { from: -4, to: 0.5 };

    ctrl.sync(base + 30_000);

    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual({ from: -3, to: 1.5 });
  });

  it("consumes a large Future Buffer before shifting the viewport", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const { facade, ctrl } = make10sWithViewport(barReaderOf([tenSecondBar(new Date(base).toISOString(), 10)]));
    ctrl.sync(base + 20_000);
    const before = { from: -4, to: 7 };
    facade.visibleLogicalRange = before;

    ctrl.sync(base + 30_000);
    ctrl.sync(base + 40_000);
    expect(facade.setVisibleLogicalRangeCalls.slice(-2)).toEqual([before, before]);

    ctrl.sync(base + 50_000);
    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual({ from: -3, to: 8 });
  });

  it("repairs a No-Trade Bar in place without moving the viewport", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const reader = mutableBarReader([tenSecondBar(new Date(base).toISOString(), 10)]);
    const { facade, ctrl } = make10sWithViewport(reader);
    ctrl.sync(base + 20_000);
    const before = { from: -4, to: 2 };
    facade.visibleLogicalRange = before;
    const scrollsBefore = facade.scrolls;
    reader.set([
      tenSecondBar(new Date(base).toISOString(), 10),
      tenSecondBar(new Date(base + 10_000).toISOString(), 12, true),
    ]);

    ctrl.sync(base + 20_000);

    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.visibleLogicalRange).toEqual(before);
    expect(ctrl.displayBars()[1].synthetic).toBeUndefined();
  });

  it("preserves a user-panned history viewport through multiple rollovers", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const { facade, ctrl } = make10sWithViewport(barReaderOf([tenSecondBar(new Date(base).toISOString(), 10)]));
    ctrl.sync(base);
    facade.scrollPosition = -2;
    facade.visibleLogicalRange = { from: -12, to: 0 };
    ctrl.noteUserViewportInteraction();
    const scrollsBefore = facade.scrolls;

    ctrl.sync(base + 10_000);
    ctrl.sync(base + 20_000);
    ctrl.sync(base + 30_000);

    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.setVisibleLogicalRangeCalls.length).toBeGreaterThan(0);
  });

  it("replaces a completed No-Trade Bar with a real update without rebuilding", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const reader = mutableBarReader([tenSecondBar(new Date(base).toISOString(), 10)]);
    const { facade, ctrl } = make10s(reader);
    ctrl.sync(base + 10_000);
    reader.set([
      tenSecondBar(new Date(base).toISOString(), 10),
      tenSecondBar(new Date(base + 10_000).toISOString(), 12, true),
    ]);
    ctrl.sync(base + 10_000);
    expect(facade.created[0].series.setDataCalls).toHaveLength(1);
    expect(facade.created[0].series.updates.at(-1)).toEqual({
      time: (base + 10_000) / 1000, open: 12, high: 12, low: 12, close: 12,
    });
    expect(facade.created[1].series.updates.at(-1)).toEqual({
      time: (base + 10_000) / 1000, value: 100, color: LIGHT.volUp,
    });
    expect(ctrl.displayBars().at(-1)?.synthetic).toBeUndefined();
  });

  it("a resumed 10s real bar replaces its No-Trade Bar and keeps earlier gaps", () => {
    const reader = mutableBarReader([{ ...bar("2026-07-06T13:30:00Z", 10), timeframe: "10s" }]);
    const facade = fakeFacade();
    const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "10s" }, { bars: reader, indicators: emptyIndicators, commands: commandSpy() });
    ctrl.mount();
    addVolume(ctrl);
    ctrl.sync(Date.parse("2026-07-06T13:30:20Z"));
    const scrollsBefore = facade.scrolls;
    reader.set([
      { ...bar("2026-07-06T13:30:00Z", 10), timeframe: "10s" },
      { ...bar("2026-07-06T13:30:20Z", 12, true), timeframe: "10s" },
    ]);
    ctrl.sync(Date.parse("2026-07-06T13:30:20Z"));
    const candle = facade.created[0].series;
    const volume = facade.created[1].series;
    expect(candle.setDataCalls).toHaveLength(1);
    expect(candle.updates.at(-1)).toEqual({ time: Date.parse("2026-07-06T13:30:20Z") / 1000, open: 12, high: 12, low: 12, close: 12 });
    expect(volume.updates.at(-1)).toEqual({ time: Date.parse("2026-07-06T13:30:20Z") / 1000, value: 100, color: LIGHT.volUp });
    expect(facade.scrolls).toBe(scrollsBefore);
    expect(ctrl.displayBars().at(-1)?.synthetic).toBeUndefined();
  });

  it("updates a delayed real bar at the existing timestamp without navigating", () => {
    const reader = mutableBarReader([{ ...bar("2026-07-06T13:30:00Z", 10), timeframe: "10s" }]);
    const facade = fakeFacade();
    const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "10s" }, { bars: reader, indicators: emptyIndicators, commands: commandSpy() });
    ctrl.mount();
    addVolume(ctrl);
    ctrl.sync(Date.parse("2026-07-06T13:30:20Z"));
    const beforeTime = {
      from: Date.parse("2026-07-06T13:29:00Z") / 1000,
      to: Date.parse("2026-07-06T13:30:20Z") / 1000,
    };
    facade.scrollPosition = 4;
    facade.visibleRange = beforeTime;
    facade.visibleLogicalRange = { from: -10, to: 6 };
    const scrollsBefore = facade.scrolls;
    reader.set([
      { ...bar("2026-07-06T13:30:00Z", 10), timeframe: "10s" },
      { ...bar("2026-07-06T13:30:10Z", 10), timeframe: "10s" },
    ]);
    ctrl.sync(Date.parse("2026-07-06T13:30:20Z"));
    expect(facade.created[0].series.setDataCalls).toHaveLength(1);
    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.setVisibleRangeCalls).toHaveLength(0);
    expect(ctrl.displayBars()[1].synthetic).toBeUndefined();
  });

  it("preserves a historical viewport when a delayed real bar arrives", () => {
    const reader = mutableBarReader([{ ...bar("2026-07-06T13:30:00Z", 10), timeframe: "10s" }]);
    const facade = fakeFacade();
    const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "10s" }, { bars: reader, indicators: emptyIndicators, commands: commandSpy() });
    ctrl.mount();
    addVolume(ctrl);
    ctrl.sync(Date.parse("2026-07-06T13:30:20Z"));
    const beforeTime = {
      from: Date.parse("2026-07-06T13:28:00Z") / 1000,
      to: Date.parse("2026-07-06T13:30:10Z") / 1000,
    };
    facade.scrollPosition = -1;
    facade.visibleRange = beforeTime;
    facade.visibleLogicalRange = { from: -10, to: 1 };
    const scrollsBefore = facade.scrolls;
    reader.set([
      { ...bar("2026-07-06T13:30:00Z", 10), timeframe: "10s" },
      { ...bar("2026-07-06T13:30:10Z", 10), timeframe: "10s" },
    ]);
    ctrl.sync(Date.parse("2026-07-06T13:30:20Z"));
    expect(facade.created[0].series.setDataCalls).toHaveLength(1);
    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.visibleRange).toEqual(beforeTime);
    expect(ctrl.displayBars()[1].synthetic).toBeUndefined();
  });

  it("10s future-detached incremental append consumes one empty slot", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const { facade, ctrl } = make10s(barReaderOf([tenSecondBar(new Date(base).toISOString(), 10)]));
    ctrl.sync(base + 10_000);
    const beforeLogical = { from: -2, to: 5 };
    facade.scrollPosition = 20;
    facade.visibleLogicalRange = beforeLogical;
    const scrollsBefore = facade.scrolls;
    ctrl.sync(base + 20_000);
    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual(beforeLogical);
  });

  it("10s future-detached batch preserves the logical viewport while consuming multiple slots", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const { facade, ctrl } = make10s(barReaderOf([tenSecondBar(new Date(base).toISOString(), 10)]));
    ctrl.sync(base + 10_000);
    const beforeLogical = { from: 1, to: 8 };
    facade.scrollPosition = 20;
    facade.visibleLogicalRange = beforeLogical;
    const scrollsBefore = facade.scrolls;
    ctrl.sync(base + 60_000);
    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual(beforeLogical);
  });

  it("10s append at the four-bar threshold preserves zoom while shifting the range", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const { facade, ctrl } = make10s(barReaderOf([tenSecondBar(new Date(base).toISOString(), 10)]));
    ctrl.sync(base + 10_000);
    const beforeLogical = { from: -1, to: 4 };
    facade.scrollPosition = 6;
    facade.visibleLogicalRange = beforeLogical;
    const scrollsBefore = facade.scrolls;
    ctrl.sync(base + 30_000);
    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual({ from: 1, to: 6 });
  });

  it("10s future-detached batch shifts the range once it reaches four bars", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const { facade, ctrl } = make10s(barReaderOf([tenSecondBar(new Date(base).toISOString(), 10)]));
    ctrl.sync(base + 10_000);
    facade.scrollPosition = 6;
    facade.visibleLogicalRange = { from: -1, to: 4 };
    const scrollsBefore = facade.scrolls;
    ctrl.sync(base + 40_000);
    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual({ from: 2, to: 7 });
  });

  it("10s ordinary live append shifts the visible range without resetting zoom", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const { facade, ctrl } = make10s(barReaderOf([tenSecondBar(new Date(base).toISOString(), 10)]));
    ctrl.sync(base + 10_000);
    facade.scrollPosition = 4;
    facade.visibleLogicalRange = { from: 0, to: 1 };
    const scrollsBefore = facade.scrolls;
    ctrl.sync(base + 20_000);
    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual({ from: 1, to: 2 });
  });

  it("10s historical append never follows live", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const { facade, ctrl } = make10s(barReaderOf([tenSecondBar(new Date(base).toISOString(), 10)]));
    ctrl.sync(base + 10_000);
    facade.scrollPosition = -2;
    facade.visibleLogicalRange = { from: -20, to: -10 };
    const scrollsBefore = facade.scrolls;
    ctrl.sync(base + 30_000);
    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual({ from: -20, to: -10 });
  });

  it("holds an early 10s candle until its boundary, then paints without navigating", () => {
    const base = Date.parse("2026-07-06T13:31:00Z");
    const bars = [tenSecondBar(new Date(base).toISOString(), 10)];
    const { facade, ctrl } = make10s(barReaderOf(bars));
    ctrl.sync(base);
    facade.scrollPosition = 4;
    const beforeLogical = { from: -10, to: 4 };
    facade.visibleLogicalRange = beforeLogical;
    const scrollsBefore = facade.scrolls;
    const candle = facade.created[0].series;
    const volume = facade.created[1].series;
    const candleUpdatesBefore = candle.updates.length;
    const volumeUpdatesBefore = volume.updates.length;

    bars.push(tenSecondBar(new Date(base + 10_000).toISOString(), 11, true));
    ctrl.sync(base + 8_000);

    expect(bars).toHaveLength(2); // market-data truth remains immediate
    expect(ctrl.displayBars()).toHaveLength(1);
    expect(candle.updates).toHaveLength(candleUpdatesBefore);
    expect(volume.updates).toHaveLength(volumeUpdatesBefore);
    expect(facade.scrolls).toBe(scrollsBefore);

    ctrl.sync(base + 10_000);
    expect(candle.updates.at(-1)).toEqual({
      time: (base + 10_000) / 1000, open: 11, high: 11, low: 11, close: 11,
    });
    expect(volume.updates.at(-1)).toEqual({
      time: (base + 10_000) / 1000, value: 100, color: LIGHT.volUp,
    });
    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual({ from: -9, to: 5 });
    ctrl.sync(base + 11_000);
    ctrl.sync(base + 12_000);
    expect(facade.scrolls).toBe(scrollsBefore);
  });

  it("paints an early 1m bar immediately, then follows exactly once at its boundary", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const bars = [bar(new Date(base).toISOString(), 10)];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync(base);
    facade.scrollPosition = 4;
    const beforeLogical = { from: -10, to: 4 };
    facade.visibleLogicalRange = beforeLogical;
    const scrollsBefore = facade.scrolls;

    bars.push(bar(new Date(base + 60_000).toISOString(), 11, true));
    ctrl.sync(base + 58_000);

    expect(facade.created[0].series.updates.at(-1)).toEqual({
      time: (base + 60_000) / 1000, open: 11, high: 11, low: 11, close: 11,
    });
    expect(facade.created[1].series.updates.at(-1)).toEqual({
      time: (base + 60_000) / 1000, value: 100, color: LIGHT.volUp,
    });
    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual(beforeLogical);

    facade.scrollPosition = 3;
    ctrl.sync(base + 60_000);
    expect(facade.scrolls).toBe(scrollsBefore + 1);
    ctrl.sync(base + 61_000);
    ctrl.sync(base + 62_000);
    expect(facade.scrolls).toBe(scrollsBefore + 1);
  });

  it.each([
    ["10s", 10_000, tenSecondBar],
    ["1m", 60_000, bar],
  ] as const)("%s live append follows immediately when data arrives after the boundary", (timeframe, spanMs, makeBar) => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const bars: Bar[] = [makeBar(new Date(base).toISOString(), 10)];
    const made = timeframe === "10s" ? make10s(barReaderOf(bars)) : make(barReaderOf(bars));
    made.ctrl.sync(base);
    made.facade.scrollPosition = 4;
    made.facade.visibleLogicalRange = { from: -10, to: 4 };
    const scrollsBefore = made.facade.scrolls;
    bars.push(makeBar(new Date(base + spanMs).toISOString(), 11, true));
    made.ctrl.sync(base + spanMs + 250);
    if (timeframe === "10s") {
      expect(made.facade.scrolls).toBe(scrollsBefore);
      expect(made.facade.setVisibleLogicalRangeCalls.at(-1)).toEqual({ from: -9, to: 5 });
    } else {
      expect(made.facade.scrolls).toBe(scrollsBefore + 1);
    }
  });

  it.each([
    ["10s", 10_000, tenSecondBar],
    ["1m", 60_000, bar],
  ] as const)("%s historical browsing is never followed after an early append", (timeframe, spanMs, makeBar) => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const bars: Bar[] = [makeBar(new Date(base).toISOString(), 10)];
    const made = timeframe === "10s" ? make10s(barReaderOf(bars)) : make(barReaderOf(bars));
    made.ctrl.sync(base);
    made.facade.scrollPosition = -2;
    made.facade.visibleLogicalRange = { from: -20, to: -10 };
    const scrollsBefore = made.facade.scrolls;
    bars.push(makeBar(new Date(base + spanMs).toISOString(), 11, true));
    made.ctrl.sync(base + spanMs - 2_000);
    made.ctrl.sync(base + spanMs);
    made.facade.scrollPosition = 4;
    made.ctrl.sync(base + spanMs + 1_000);
    expect(made.facade.scrolls).toBe(scrollsBefore);
  });

  it.each([
    ["history", -2],
    ["future space", 8],
  ] as const)("boundary follow yields when the user moves into %s before the boundary", (_label, userScrollPosition) => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const bars = [bar(new Date(base).toISOString(), 10)];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync(base);
    facade.scrollPosition = 4;
    facade.visibleLogicalRange = { from: -10, to: 4 };
    bars.push(bar(new Date(base + 60_000).toISOString(), 11, true));
    ctrl.sync(base + 58_000);
    const scrollsBefore = facade.scrolls;
    facade.scrollPosition = userScrollPosition;
    ctrl.sync(base + 60_000);
    facade.scrollPosition = 4;
    ctrl.sync(base + 61_000);
    expect(facade.scrolls).toBe(scrollsBefore);
  });

  it("keeps an early 10s bar hidden until its boundary, then follows by logical range", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const reader = mutableBarReader([tenSecondBar(new Date(base).toISOString(), 10)]);
    const { facade, ctrl } = make10s(reader);
    ctrl.sync(base);
    const beforeLogical = { from: -4, to: 5 };
    facade.scrollPosition = 5;
    facade.visibleLogicalRange = beforeLogical;
    const scrollsBefore = facade.scrolls;
    reader.set([
      tenSecondBar(new Date(base).toISOString(), 10),
      tenSecondBar(new Date(base + 10_000).toISOString(), 11),
      tenSecondBar(new Date(base + 20_000).toISOString(), 12, true),
    ]);
    ctrl.sync(base + 18_000);
    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual(beforeLogical);
    expect(ctrl.displayBars().at(-1)?.bucketStart).toBe(new Date(base + 10_000).toISOString());
    facade.scrollPosition = 4;
    ctrl.sync(base + 20_000);
    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual({ from: -3, to: 6 });
  });

  it.each([
    ["10s", 10_000, tenSecondBar],
    ["1m", 60_000, bar],
  ] as const)("%s live rebuild keeps visual rollover boundary-synchronized", (timeframe, spanMs, makeBar) => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const reader = mutableBarReader([
      makeBar(new Date(base).toISOString(), 10),
      makeBar(new Date(base + spanMs).toISOString(), 11),
    ]);
    const made = timeframe === "10s" ? make10s(reader) : make(reader);
    made.ctrl.sync(base + spanMs);
    made.facade.scrollPosition = 4;
    const beforeLogical = { from: -10, to: 5 };
    made.facade.visibleLogicalRange = beforeLogical;
    const scrollsBefore = made.facade.scrolls;
    const candle = made.facade.created[0].series;
    reader.set([
      makeBar(new Date(base - spanMs).toISOString(), 9),
      makeBar(new Date(base).toISOString(), 10),
      makeBar(new Date(base + spanMs).toISOString(), 11),
      makeBar(new Date(base + 2 * spanMs).toISOString(), 12, true),
    ]);
    made.ctrl.sync(base + 2 * spanMs - 2_000);
    const isTenSeconds = timeframe === "10s";
    expect(candle.setDataCalls).toHaveLength(2);
    expect(candle.setDataCalls.at(-1)?.at(-1)).toEqual(expect.objectContaining({
      time: (base + (isTenSeconds ? spanMs : 2 * spanMs)) / 1000,
    }));
    if (isTenSeconds) {
      expect(made.facade.scrolls).toBe(scrollsBefore);
      expect(made.facade.setVisibleLogicalRangeCalls.at(-1)).toEqual({ from: -9, to: 6 });
    } else {
      expect(made.facade.scrolls).toBe(scrollsBefore);
      expect(made.facade.setVisibleLogicalRangeCalls.at(-1)).toEqual(beforeLogical);
    }
    made.facade.scrollPosition = isTenSeconds ? 4 : 3;
    made.ctrl.sync(base + 2 * spanMs);
    if (isTenSeconds) {
      expect(made.facade.scrolls).toBe(scrollsBefore);
      expect(made.facade.setVisibleLogicalRangeCalls.at(-1)).toEqual({ from: -8, to: 7 });
    } else {
      expect(made.facade.scrolls).toBe(scrollsBefore + 1);
    }
  });

  it("symbol reload cannot inherit an early 1m boundary follow", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const reader = mutableBarReader([bar(new Date(base).toISOString(), 10)]);
    const { facade, ctrl } = make(reader);
    ctrl.sync(base);
    facade.scrollPosition = 4;
    facade.visibleLogicalRange = { from: -10, to: 4 };
    reader.set([
      bar(new Date(base).toISOString(), 10),
      bar(new Date(base + 60_000).toISOString(), 11, true),
    ]);
    ctrl.sync(base + 58_000);
    ctrl.setSymbol("US.NVDA");
    reader.set([bar(new Date(base).toISOString(), 20)]);
    const scrollsBeforeReload = facade.scrolls;
    ctrl.sync(base + 60_000);
    expect(facade.scrolls).toBe(scrollsBeforeReload + 1);
  });

  it("preserves a future-detached viewport when a 10s No-Trade Bar becomes real", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const reader = mutableBarReader([tenSecondBar(new Date(base).toISOString(), 10)]);
    const { facade, ctrl } = make10s(reader);
    ctrl.sync(base + 20_000);
    const beforeLogical = { from: -10, to: 6 };
    const beforeTime = { from: base / 1000 - 60, to: (base + 20_000) / 1000 };
    facade.scrollPosition = 20;
    facade.visibleLogicalRange = beforeLogical;
    facade.visibleRange = beforeTime;
    const scrollsBefore = facade.scrolls;
    reader.set([tenSecondBar(new Date(base).toISOString(), 10), tenSecondBar(new Date(base + 10_000).toISOString(), 10)]);
    ctrl.sync(base + 20_000);
    expect(facade.created[0].series.setDataCalls).toHaveLength(1);
    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.visibleLogicalRange).toEqual(beforeLogical);
  });

  it("10s delayed replacement never navigates even when the newest candle is visible", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const reader = mutableBarReader([tenSecondBar(new Date(base).toISOString(), 10)]);
    const { facade, ctrl } = make10s(reader);
    ctrl.sync(base + 20_000);
    facade.scrollPosition = 4;
    facade.visibleLogicalRange = { from: -10, to: 6 };
    const scrollsBefore = facade.scrolls;
    reader.set([tenSecondBar(new Date(base).toISOString(), 10), tenSecondBar(new Date(base + 10_000).toISOString(), 10)]);
    ctrl.sync(base + 20_000);
    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.visibleLogicalRange).toEqual({ from: -10, to: 6 });
  });

  it("future-detached 10s rebuild preserves an unchanged-length range", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const reader = mutableBarReader([tenSecondBar(new Date(base).toISOString(), 10)]);
    const { facade, ctrl } = make10s(reader);
    ctrl.sync(base + 20_000);
    const beforeLogical = { from: 2, to: 9 };
    facade.scrollPosition = 12;
    facade.visibleLogicalRange = beforeLogical;
    reader.set([tenSecondBar(new Date(base).toISOString(), 10), tenSecondBar(new Date(base + 10_000).toISOString(), 10)]);
    ctrl.sync(base + 20_000);
    expect(facade.setVisibleLogicalRangeCalls).toHaveLength(0);
    expect(facade.visibleLogicalRange).toEqual(beforeLogical);
    expect(facade.scrolls).toBe(1);
  });

  it("future-detached 10s rebuild consumes tail extensions after the old tail", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const reader = mutableBarReader([
      tenSecondBar(new Date(base).toISOString(), 10),
      tenSecondBar(new Date(base + 30_000).toISOString(), 11),
    ]);
    const { facade, ctrl } = make10s(reader);
    ctrl.sync(base + 30_000);
    const beforeLogical = { from: 0, to: 3 };
    facade.scrollPosition = 10;
    facade.visibleLogicalRange = beforeLogical;
    reader.set([
      tenSecondBar(new Date(base).toISOString(), 10),
      tenSecondBar(new Date(base + 10_000).toISOString(), 10),
      tenSecondBar(new Date(base + 30_000).toISOString(), 11),
      tenSecondBar(new Date(base + 40_000).toISOString(), 12),
    ]);
    ctrl.sync(base + 50_000);
    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual({ from: 1, to: 4 });
    expect(facade.scrolls).toBe(1);
  });

  it("preserves an active gesture range through a 10s rebuild", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const reader = mutableBarReader([
      tenSecondBar(new Date(base).toISOString(), 10),
      tenSecondBar(new Date(base + 30_000).toISOString(), 11),
    ]);
    const { facade, ctrl } = make10s(reader);
    ctrl.sync(base + 30_000);
    const beforeLogical = { from: 0, to: 3 };
    facade.scrollPosition = 0;
    facade.visibleLogicalRange = beforeLogical;
    ctrl.noteUserViewportInteraction(true);
    reader.set([
      tenSecondBar(new Date(base).toISOString(), 10),
      tenSecondBar(new Date(base + 10_000).toISOString(), 10),
      tenSecondBar(new Date(base + 30_000).toISOString(), 11),
      tenSecondBar(new Date(base + 40_000).toISOString(), 12),
    ]);

    ctrl.sync(base + 50_000);

    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual(beforeLogical);
    expect(facade.scrolls).toBe(1);
  });

  it("future-detached 10s rebuild shifts the logical range for a front prepend", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const reader = mutableBarReader([
      tenSecondBar(new Date(base + 30_000).toISOString(), 10),
      tenSecondBar(new Date(base + 40_000).toISOString(), 11),
    ]);
    const { facade, ctrl } = make10s(reader);
    ctrl.sync(base + 40_000);
    facade.scrollPosition = 10;
    facade.visibleLogicalRange = { from: -1, to: 2 };
    reader.set([
      tenSecondBar(new Date(base + 20_000).toISOString(), 9),
      tenSecondBar(new Date(base + 30_000).toISOString(), 10),
      tenSecondBar(new Date(base + 40_000).toISOString(), 11),
    ]);
    ctrl.sync(base + 40_000);
    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual({ from: 0, to: 3 });
    expect(facade.scrolls).toBe(1);
  });

  it("future-detached 10s rebuild handles front prepend and tail extension together", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const reader = mutableBarReader([
      tenSecondBar(new Date(base + 30_000).toISOString(), 10),
      tenSecondBar(new Date(base + 40_000).toISOString(), 11),
    ]);
    const { facade, ctrl } = make10s(reader);
    ctrl.sync(base + 40_000);
    facade.scrollPosition = 10;
    facade.visibleLogicalRange = { from: -1, to: 2 };
    reader.set([
      tenSecondBar(new Date(base + 20_000).toISOString(), 9),
      tenSecondBar(new Date(base + 30_000).toISOString(), 10),
      tenSecondBar(new Date(base + 40_000).toISOString(), 11),
      tenSecondBar(new Date(base + 50_000).toISOString(), 12),
      tenSecondBar(new Date(base + 60_000).toISOString(), 13),
    ]);
    ctrl.sync(base + 60_000);
    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual({ from: 2, to: 5 });
    expect(facade.scrolls).toBe(1);
  });

  it("preserves zoom and Future Buffer when a 10s tail slot disappears", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const { facade, ctrl } = make10s(barReaderOf([
      tenSecondBar(new Date(base).toISOString(), 10),
    ]));
    ctrl.sync(base + 30_000);
    expect(ctrl.displayBars()).toHaveLength(3);
    const beforeLogical = { from: -100, to: 30 };
    facade.scrollPosition = 25;
    facade.visibleLogicalRange = beforeLogical;
    facade.visibleRange = { from: base / 1000, to: (base + 20_000) / 1000 };

    // Reproduce the captured structural shrink: the prior display tail vanishes
    // while the user still has detached future space and the remaining slots are
    // an unchanged prefix. A timestamp restore makes LWC fit those anchors and
    // asynchronously changes bar spacing.
    ctrl.sync(base + 20_000);

    expect(ctrl.displayBars()).toHaveLength(2);
    expect(facade.setVisibleRangeCalls).toHaveLength(0);
    expect(facade.setVisibleLogicalRangeCalls.at(-1)).toEqual(beforeLogical);
  });

  it("a 10s rebuild with a missing old tail preserves time instead of jumping live", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const reader = mutableBarReader([
      tenSecondBar(new Date(base).toISOString(), 10),
      tenSecondBar(new Date(base + 10_000).toISOString(), 11),
    ]);
    const { facade, ctrl } = make10s(reader);
    ctrl.sync(base + 10_000);
    const beforeTime = { from: (base - 60_000) / 1000, to: (base + 10_000) / 1000 };
    facade.scrollPosition = 10;
    facade.visibleRange = beforeTime;
    facade.visibleLogicalRange = { from: -4, to: 3 };
    const scrollsBefore = facade.scrolls;
    reader.set([
      tenSecondBar(new Date(base + 20_000).toISOString(), 12),
      tenSecondBar(new Date(base + 30_000).toISOString(), 13),
    ]);
    ctrl.sync(base + 30_000);
    expect(facade.scrolls).toBe(scrollsBefore);
    expect(facade.setVisibleRangeCalls.at(-1)).toEqual(beforeTime);
  });

  it("a fresh 10s load still opens at live", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const { facade, ctrl } = make10s(barReaderOf([tenSecondBar(new Date(base).toISOString(), 10)]));
    ctrl.sync(base);
    expect(facade.scrolls).toBe(1);
  });

  it("keeps the existing 1m visible-latest rebuild behavior", () => {
    const base = Date.parse("2026-07-06T13:30:00Z");
    const reader = mutableBarReader([bar(new Date(base).toISOString(), 10), bar(new Date(base + 60_000).toISOString(), 11)]);
    const { facade, ctrl } = make(reader);
    ctrl.sync();
    facade.scrollPosition = 4;
    facade.visibleLogicalRange = { from: 0, to: 1 };
    reader.set([
      bar(new Date(base).toISOString(), 10),
      bar(new Date(base + 30_000).toISOString(), 10.5),
      bar(new Date(base + 60_000).toISOString(), 11),
    ]);
    const scrollsBefore = facade.scrolls;
    ctrl.sync();
    expect(facade.scrolls).toBe(scrollsBefore + 1);
  });

  it("updates a reconnect batch's delayed interior bar before its hidden suffix", () => {
    const reader = mutableBarReader([{ ...bar("2026-07-06T13:30:00Z", 10), timeframe: "10s" }]);
    const facade = fakeFacade();
    const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "10s" }, { bars: reader, indicators: emptyIndicators, commands: commandSpy() });
    ctrl.mount();
    addVolume(ctrl);
    ctrl.sync(Date.parse("2026-07-06T13:30:20Z"));
    reader.set([
      { ...bar("2026-07-06T13:30:00Z", 10), timeframe: "10s" },
      { ...bar("2026-07-06T13:30:10Z", 11), timeframe: "10s" },
      { ...bar("2026-07-06T13:30:30Z", 13), timeframe: "10s" },
    ]);
    ctrl.sync(Date.parse("2026-07-06T13:30:20Z"));
    expect(facade.created[0].series.setDataCalls).toHaveLength(1);
    expect(facade.created[1].series.updates.at(-1)).toEqual({ time: Date.parse("2026-07-06T13:30:10Z") / 1000, value: 100, color: LIGHT.volUp });
  });

  it("rebuilds when a corrected close changes its No-Trade suffix", () => {
    const bars = [{ ...bar("2026-07-06T13:30:00Z", 10), timeframe: "10s" }];
    const { facade, ctrl } = (() => {
      const facade = fakeFacade();
      const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "10s" }, { bars: barReaderOf(bars), indicators: emptyIndicators, commands: commandSpy() });
      ctrl.mount();
      addVolume(ctrl);
      return { facade, ctrl };
    })();
    ctrl.sync(Date.parse("2026-07-06T13:30:20Z"));
    bars[0] = { ...bar("2026-07-06T13:30:00Z", 12), timeframe: "10s" };
    ctrl.sync(Date.parse("2026-07-06T13:30:20Z"));
    expect(facade.created[0].series.setDataCalls).toHaveLength(2);
    expect(ctrl.displayBars()[1].c).toBe(12);
  });

  it("mount creates only the main series; Volume is added by the panel", () => {
    const facade = fakeFacade();
    const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: commandSpy() });
    ctrl.mount();
    expect(facade.created.map((c) => c.kind)).toEqual(["candle"]);
  });

  it("Volume stays in its bottom band so it never floods the candles", () => {
    const facade = fakeFacade();
    const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: commandSpy() });
    ctrl.mount();
    addVolume(ctrl);
    // The Volume Indicator scale ("") must get top-heavy margins (top ≥ 0.5, bottom 0)
    // so volume sits in a bottom band. Without this LWC's default margins let volume
    // autoscale across most of the pane, overlapping the candlesticks.
    const vol = facade.scaleMargins.find((m) => m.id === "");
    expect(vol).toBeDefined();
    expect(vol!.margins.bottom).toBe(0);
    expect(vol!.margins.top).toBeGreaterThanOrEqual(0.5);
  });

  it("first sync with backfill calls setData, not update", () => {
    const bars = [bar("2026-07-06T13:30:00Z", 10), bar("2026-07-06T13:31:00Z", 11)];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync();
    const candle = facade.created[0].series;
    expect(candle.calls).toContain("setData");
    expect(candle.calls).not.toContain("update");
  });

  it("second sync with only the last bar changed calls update once", () => {
    const bars = [bar("2026-07-06T13:30:00Z", 10, false), bar("2026-07-06T13:31:00Z", 11, true)];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync();                       // backfill → setData
    bars[1] = bar("2026-07-06T13:31:00Z", 11.5, true); // in-progress tick
    const candle = facade.created[0].series;
    const before = candle.calls.filter((c) => c === "update").length;
    ctrl.sync();
    const after = candle.calls.filter((c) => c === "update").length;
    expect(after - before).toBe(1);
    expect(candle.calls.filter((c) => c === "setData")).toHaveLength(1);
  });

  it("resets to the default resting position on a fresh backfill, but not on a tail-only update", () => {
    const bars = [bar("2026-07-06T13:30:00Z", 10, true)];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync(); // fresh backfill -> scrolls once to latest bar + RIGHT_OFFSET_BARS padding
    expect(facade.scrolls).toBe(1);
    bars[0] = bar("2026-07-06T13:30:00Z", 10.5, true);
    ctrl.sync(); // tail-only revision -> must not force another scroll
    expect(facade.scrolls).toBe(1);
  });

  it("setSymbol resets the horizontal scroll to the default resting position, not whatever the previous symbol was left at", () => {
    const bars = [bar("2026-07-06T13:30:00Z", 10), bar("2026-07-06T13:31:00Z", 11)];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync(); // initial backfill already scrolls to the default resting position
    const scrollsAfterInitial = facade.scrolls;
    ctrl.setSymbol("US.NVDA");
    ctrl.sync(); // reload backfill for the new symbol
    expect(facade.scrolls).toBe(scrollsAfterInitial + 1);
  });

  it("resetZoom resets the time scale to default spacing + the latest bar, and re-enables price autoScale", () => {
    const { facade, ctrl } = make(barReaderOf([]));
    expect(facade.resets).toBe(0);
    expect(facade.priceResets).toBe(0);
    ctrl.resetZoom();
    expect(facade.resets).toBe(1);
    expect(facade.priceResets).toBe(1);
  });

  it("addIndicator subscribes and creates the descriptor series; remove unsubscribes", () => {
    const { facade, ctrl, cmd } = make(barReaderOf([]));
    ctrl.addIndicator({ instanceId: "vwap-1", type: "VWAP", params: {} });
    expect(cmd.names).toContain("SubscribeIndicator");
    expect(facade.created.some((c) => c.kind === "line")).toBe(true);
    ctrl.removeIndicator("vwap-1");
    expect(cmd.names).toContain("UnsubscribeIndicator");
  });

  it("addIndicator draws thin lines behind the candle, with no per-indicator price line", () => {
    const { facade, ctrl } = make(barReaderOf([]));
    ctrl.addIndicator({ instanceId: "vwap-1", type: "VWAP", params: {} });
    const line = facade.created.find((c) => c.kind === "line");
    expect(line?.options).toMatchObject({ lineWidth: 1, priceLineVisible: false });
    // Candle (created[0]) is lifted back to the top draw order after the indicator
    // is added, so it stays painted over the overlay line.
    const candle = facade.created[0].series;
    expect(candle.orderCalls.length).toBeGreaterThan(0);
    expect(candle.orderCalls.at(-1)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("main-pane overlay lines (EMA/SMA/VWAP) exclude themselves from autoscale before any candle range is known", () => {
    const { facade, ctrl } = make(barReaderOf([]));
    ctrl.addIndicator({ instanceId: "ema-1", type: "EMA", params: { period: 200 } });
    const line = facade.created.find((c) => c.kind === "line");
    const options = line?.options as { autoscaleInfoProvider?: (base: () => unknown) => { priceRange: unknown } };
    expect(options.autoscaleInfoProvider).toBeTypeOf("function");
    expect(options.autoscaleInfoProvider!(() => ({ priceRange: { minValue: 12, maxValue: 18 } })))
      .toEqual({ priceRange: null });
  });

  it("main-pane overlays autoscale against visible candles after panning through split-adjusted history", () => {
    const bars = [
      bar("2026-07-06T13:30:00Z", 970),
      bar("2026-07-06T13:31:00Z", 980),
      bar("2026-07-06T13:32:00Z", 0.30),
      bar("2026-07-06T13:33:00Z", 0.32),
    ];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync();
    ctrl.addIndicator({ instanceId: "ema-1", type: "EMA", params: { period: 200 } });
    const line = facade.created.find((c) => c.kind === "line");
    const options = line?.options as { autoscaleInfoProvider?: (base: () => unknown) => { priceRange: unknown } };
    const autoscale = () => options.autoscaleInfoProvider!(() => ({ priceRange: { minValue: 980, maxValue: 980 } }));

    facade.visibleLogicalRange = { from: 2.1, to: 2.2 }; // rounds outward to recent bars 2..3
    expect(autoscale()).toEqual({ priceRange: null });
    facade.visibleLogicalRange = { from: -0.2, to: 0.2 }; // rounds outward to historical bars 0..1
    expect(autoscale()).toEqual({ priceRange: { minValue: 980, maxValue: 980 } });
    facade.visibleLogicalRange = { from: 2.1, to: 2.2 };
    expect(autoscale()).toEqual({ priceRange: null });
  });

  it("sets initial data once, then applies only live tail updates", () => {
	const bars = [bar("2026-07-06T13:30:00Z", 10), bar("2026-07-06T13:31:00Z", 11, true)];
	const { facade, ctrl } = make(barReaderOf(bars));
	ctrl.sync();
	bars.push(bar("2026-07-06T13:32:00Z", 12, true));
	ctrl.sync();
	const candle = facade.created[0].series;
	expect(candle.setDataCalls).toHaveLength(1);
	expect(candle.updates).toHaveLength(2);
  });

  it("MACD's sub-pane lines keep autoscaling their own pane (no priceRange override)", () => {
    const { facade, ctrl } = make(barReaderOf([]));
    ctrl.addIndicator({ instanceId: "macd-1", type: "MACD", params: { fast: 12, slow: 26, signal: 9 } });
    const subpaneLines = facade.created.filter((c) => c.kind === "line" && c.pane === 1);
    expect(subpaneLines.length).toBeGreaterThan(0);
    for (const c of subpaneLines) {
      expect((c.options as { autoscaleInfoProvider?: unknown }).autoscaleInfoProvider).toBeUndefined();
    }
  });

  it("removeIndicator re-lifts the candle above any remaining indicators", () => {
    const { facade, ctrl } = make(barReaderOf([]));
    ctrl.addIndicator({ instanceId: "vwap-1", type: "VWAP", params: {} });
    const candle = facade.created[0].series;
    const before = candle.orderCalls.length;
    ctrl.removeIndicator("vwap-1");
    expect(candle.orderCalls.length).toBeGreaterThan(before);
  });

  it("addIndicator sends exactly one SubscribeIndicator with the controller's config; reload re-sends for the new symbol/timeframe", () => {
    const { ctrl, cmd } = make(barReaderOf([]));
    ctrl.addIndicator({ instanceId: "vwap-1", type: "VWAP", params: {} });
    const subscribes = cmd.calls.filter((c) => c.name === "SubscribeIndicator");
    expect(subscribes).toHaveLength(1);
    expect(subscribes[0].args).toEqual({
      instanceId: expect.any(String), symbol: "US.AAPL", timeframe: "1m", type: "VWAP", params: withDefaultParams("VWAP", {}),
    });
    const first = (subscribes[0].args as { instanceId: string }).instanceId;

    cmd.calls.length = 0;
    ctrl.setSelection("US.NVDA", "5m");
    const resubscribes = cmd.calls.filter((c) => c.name === "SubscribeIndicator");
    expect(resubscribes).toHaveLength(1);
    expect(resubscribes[0].args).toEqual({
      instanceId: expect.any(String), symbol: "US.NVDA", timeframe: "5m", type: "VWAP", params: withDefaultParams("VWAP", {}),
    });
    expect((resubscribes[0].args as { instanceId: string }).instanceId).not.toBe(first);
    expect(cmd.calls).toContainEqual({ name: "UnsubscribeIndicator", args: { instanceId: first } });
  });

  it("updateIndicator: param edit re-subscribes; color-only edit does not", () => {
    const { ctrl, cmd } = make(barReaderOf([]));
    ctrl.addIndicator({ instanceId: "ema-1", type: "EMA", params: { period: 9 } });
    cmd.names.length = 0;
    ctrl.updateIndicator({ instanceId: "ema-1", type: "EMA", params: { period: 21 } }); // param change
    expect(cmd.names).toEqual(["UnsubscribeIndicator", "SubscribeIndicator"]);
    cmd.names.length = 0;
    ctrl.updateIndicator({ instanceId: "ema-1", type: "EMA", params: { period: 21 }, colors: { line: "#123456" } });
    expect(cmd.names).toEqual([]); // color-only → applied in place, no re-subscribe
  });

  it("setSymbol re-backfills (next sync calls setData again) and re-subscribes indicators", () => {
    const bars = [bar("2026-07-06T13:30:00Z", 10)];
    const { facade, ctrl, cmd } = make(barReaderOf(bars));
    ctrl.addIndicator({ instanceId: "vwap-1", type: "VWAP", params: {} });
    ctrl.sync();
    const candle = facade.created[0].series;
    const setDataBefore = candle.calls.filter((c) => c === "setData").length;
    cmd.names.length = 0;
    ctrl.setSymbol("US.NVDA");
    ctrl.sync();
    // +2, not +1: setSymbol's resetForReload() clears the stale series with an
    // immediate setData([]) (so the old symbol's candles never linger on
    // screen), then the following sync() backfills the new symbol with a
    // second setData call.
    expect(candle.calls.filter((c) => c === "setData").length).toBe(setDataBefore + 2);
    expect(cmd.names).toContain("SubscribeIndicator"); // re-subscribed for the new symbol
  });

  it("switching timeframe to a not-yet-populated series clears the stale candles instead of freezing them", () => {
    // Regression test: Daily -> 1m used to leave the Daily candles on screen
    // when the 1m series was still empty (Daily can be seeded independently
    // of 1m, so this is the common case, not an edge case).
    const dailyBars = [bar("2026-07-05T00:00:00Z", 9), bar("2026-07-06T00:00:00Z", 10)];
    const reader = barReaderByTf({ D: dailyBars, "1m": [] });
    const facade = fakeFacade();
    const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "D" },
      { bars: reader, indicators: emptyIndicators, commands: commandSpy() });
    ctrl.mount();
    addVolume(ctrl);
    ctrl.sync(); // backfill Daily
    const preview = () => (facade.lastOptions as { localization?: { timeFormatter?: (time: number) => string } })
      .localization?.timeFormatter?.(Date.parse("2026-07-06T13:30:00Z") / 1000);
    expect(preview()).toBe("Mon, Jul 6, 2026");
    const candle = facade.created[0].series;
    const volume = facade.created[1].series;
    // 2 real bars + LEFT_PAD_BARS leading whitespace points (Bug 4: farthest-left
    // pan leaves empty margin before the earliest real bar, mirroring rightOffset).
    expect(candle.setDataCalls.at(-1)).toHaveLength(2 + LEFT_PAD_BARS);

    ctrl.setTimeframe("10s");
    expect(preview()).toBe("Mon, Jul 6, 2026 09:30:00");
    ctrl.setTimeframe("1m"); // 1m series is currently empty
    expect(preview()).toBe("Mon, Jul 6, 2026 09:30");
    // resetForReload() must clear immediately — before any sync() call —
    // so the Daily candles never remain frozen on screen.
    expect(candle.setDataCalls.at(-1)).toEqual([]);
    expect(volume.setDataCalls.at(-1)).toEqual([]);

    ctrl.sync(); // 1m is empty; applyBars early-returns and must not resurrect Daily's bars
    expect(candle.setDataCalls.at(-1)).toEqual([]);
  });

  it("indicator series: update() fast-path on growth; setSymbol reload forces a full setData again", () => {
    const points: { timeMs: number; value: number }[] = [{ timeMs: 1_000, value: 1 }];
    const { facade, ctrl } = make(barReaderOf([bar("2026-07-06T13:30:00Z", 10)]), commandSpy(), indicatorReaderOf(points));
    ctrl.addIndicator({ instanceId: "vwap-1", type: "VWAP", params: {} });
    const ind = facade.created.find((c) => c.kind === "line")!.series;

    ctrl.sync(); // first application — full setData
    expect(ind.calls.filter((c) => c === "setData")).toHaveLength(1);
    expect(ind.calls).not.toContain("update");

    points.push({ timeMs: 2_000, value: 2 }); // one new point appended
    ctrl.sync();
    expect(ind.calls.filter((c) => c === "setData")).toHaveLength(1); // no additional full setData
    // 2, not 1: the growth loop also re-flushes the previously-last point (index 0,
    // unchanged here) alongside the genuinely new one, in case it was itself revised
    // during the same missed window — see the "growth that also revises..." test below.
    expect(ind.calls.filter((c) => c === "update")).toHaveLength(2);

    ctrl.setSymbol("US.NVDA"); // reload — indicatorApplied cleared
    // +2, not +1 (mirrors the candle series in the "setSymbol re-backfills" test
    // above): resetForReload() clears the stale points with an immediate
    // setData([]) — and resets the shared store entry, see the dedicated test
    // below — then the following sync() backfills the new symbol with a second
    // setData call.
    expect(ind.calls.filter((c) => c === "setData")).toHaveLength(2);
    ctrl.sync();
    expect(ind.calls.filter((c) => c === "setData")).toHaveLength(3); // full setData again post-reload
  });

  it("keeps a 10s indicator chronological through a premarket opening burst", () => {
    const open = Date.parse("2026-09-11T08:00:00Z"); // 04:00 ET
    const key = "vwap-1";
    const indicators = new IndicatorStore();
    indicators.apply({ kind: "snapshot", topic: "md.indicator", key, payload: [
      { timeMs: open - 10_000, value: 1 },
    ] });
    const facade = fakeFacade();
    const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "10s" }, {
      bars: barReaderOf([tenSecondBar(new Date(open - 10_000).toISOString(), 1)]),
      indicators, commands: commandSpy(),
    });
    ctrl.mount();
    addVolume(ctrl);
    ctrl.addIndicator({ instanceId: key, type: "VWAP", params: {} });
    const line = facade.created.find((c) => c.kind === "line")!.series;

    ctrl.sync();
    indicators.apply({ kind: "delta", topic: "md.indicator", key, payload: { timeMs: open + 10_000, value: 2 } });
    ctrl.sync();

    const setDataBeforeLate = line.setDataCalls.length;
    indicators.apply({ kind: "delta", topic: "md.indicator", key, payload: { timeMs: open, value: 1.5 } });
    ctrl.sync();
    expect(line.setDataCalls).toHaveLength(setDataBeforeLate + 1);
    expect(line.setDataCalls.at(-1)).toEqual([
      { time: (open - 10_000) / 1000, value: 1 },
      { time: open / 1000, value: 1.5 },
      { time: (open + 10_000) / 1000, value: 2 },
    ]);

    indicators.apply({ kind: "delta", topic: "md.indicator", key, payload: { timeMs: open, value: 1.75 } });
    ctrl.sync();
    expect(line.setDataCalls.at(-1)).toEqual([
      { time: (open - 10_000) / 1000, value: 1 },
      { time: open / 1000, value: 1.75 },
      { time: (open + 10_000) / 1000, value: 2 },
    ]);

    indicators.apply({ kind: "delta", topic: "md.indicator", key, payload: { timeMs: open + 20_000, value: 3 } });
    ctrl.sync();
    expect(line.setDataCalls).toHaveLength(setDataBeforeLate + 2);
    expect(line.updates.at(-1)).toEqual({ time: (open + 20_000) / 1000, value: 3 });
  });

  it("setSymbol clears the previous symbol's indicator points from the shared store, not just the LWC series", () => {
    // Regression test: resetForReload used to clear the candle/Volume series but
    // leave each indicator's LWC series AND its IndicatorStore entry (keyed by
    // instanceId, not symbol) holding the OLD symbol's points. Those stale,
    // differently-priced points stayed drawn until a fresh snapshot arrived, and
    // dragged the shared price scale down (0-based autoscale + a down-spike) the
    // next time the user reset the view / jumped to the latest bar — fixed by a
    // browser refresh only because that fully rebuilds the series from scratch.
    const store = mutableIndicatorReader([{ timeMs: 1_000, value: 5 }, { timeMs: 2_000, value: 6 }]);
    const { facade, ctrl } = make(barReaderOf([bar("2026-07-06T13:30:00Z", 10)]), commandSpy(), store);
    ctrl.addIndicator({ instanceId: "vwap-1", type: "VWAP", params: {} });
    ctrl.sync(); // draws the old symbol's points
    const ind = facade.created.find((c) => c.kind === "line")!.series;
    expect(ind.setDataCalls.at(-1)).toEqual([
      { time: 1, value: 5 },
      { time: 2, value: 6 },
    ]);

    ctrl.setSymbol("US.NVDA");
    // resetForReload must clear immediately — before any sync() — same as the
    // candle/Volume series, so the old symbol's line never lingers on screen.
    expect(ind.setDataCalls.at(-1)).toEqual([]);

    // The store itself must also be reset (not just the LWC series): if the new
    // symbol's snapshot happens to land with the same length and last timestamp
    // as the old one — routine when switching symbols on the same 1m grid mid-
    // session — applyIndicators' `continues` guard would otherwise treat it as a
    // continuation and only update() the last point, stranding the rest as the
    // old symbol's stale values.
    expect(store.series("vwap-1")).toEqual([]);
  });

  it("falls back to setData when the store hands back a different generation under the same series (rapid timeframe-switch race)", () => {
    // IndicatorStore is keyed purely by instanceId — a rapid re-subscribe (e.g.
    // clicking 1m/5m/1m/5m) can land a snapshot for a different bucket grid onto
    // the SAME instanceId, without an intervening resetForReload (that only runs
    // synchronously on the click; the mismatched snapshot arrives later, async).
    // A same-or-greater length must not be trusted as a real continuation — else
    // update() gets called with a time that goes backwards relative to what's
    // already on the LWC series, which throws ("Cannot update oldest data") and,
    // after enough repeats, tears down the whole chart (Scheduler).
    const ind = mutableIndicatorReader([{ timeMs: 1_000, value: 1 }, { timeMs: 2_000, value: 2 }]);
    const { facade, ctrl } = make(barReaderOf([bar("2026-07-06T13:30:00Z", 10)]), commandSpy(), ind);
    ctrl.addIndicator({ instanceId: "vwap-1", type: "VWAP", params: {} });
    const line = facade.created.find((c) => c.kind === "line")!.series;

    ctrl.sync(); // first application — full setData, applied = 2
    expect(line.calls.filter((c) => c === "setData")).toHaveLength(1);

    // A different generation lands: same length as before, but a disjoint,
    // earlier time range (e.g. a 1m snapshot after a 5m one).
    ind.set([{ timeMs: 100, value: 9 }, { timeMs: 200, value: 8 }]);
    ctrl.sync();
    expect(line.calls.filter((c) => c === "setData")).toHaveLength(2); // fell back, not update()
    expect(line.calls).not.toContain("update");

    // And again with a longer array — length growth alone must not be trusted either.
    ind.set([{ timeMs: 50, value: 5 }, { timeMs: 150, value: 6 }, { timeMs: 250, value: 7 }]);
    ctrl.sync();
    expect(line.calls.filter((c) => c === "setData")).toHaveLength(3);
    expect(line.calls).not.toContain("update");
  });

  it("updateIndicator (param edit) does not reuse the stale applied count against the new re-added series", () => {
    const points: { timeMs: number; value: number }[] = [
      { timeMs: 1_000, value: 1 }, { timeMs: 2_000, value: 2 }, { timeMs: 3_000, value: 3 },
    ];
    const { facade, ctrl } = make(barReaderOf([]), commandSpy(), indicatorReaderOf(points));
    ctrl.addIndicator({ instanceId: "ema-1", type: "EMA", params: { period: 9 } });
    ctrl.sync(); // full setData against the original series; indicatorApplied["ema-1"] = 3

    // Param edit → removeIndicator (old series discarded) + addIndicator (brand-new, empty
    // series under the SAME key, since key = instanceId for a single-slot indicator like EMA).
    // The engine recomputes and returns a same-or-greater-length series under that key.
    points.length = 0;
    points.push({ timeMs: 1_000, value: 10 }, { timeMs: 2_000, value: 20 }, { timeMs: 3_000, value: 30 });
    ctrl.updateIndicator({ instanceId: "ema-1", type: "EMA", params: { period: 21 } });

    const lineSeries = facade.created.filter((c) => c.kind === "line");
    expect(lineSeries).toHaveLength(2); // old series (removed) + new series (re-added)
    const newSeries = lineSeries[1].series;

    ctrl.sync();
    // The new series must get the FULL array via setData — not zero calls (stale applied
    // count equals the new length, so the append loop would run zero iterations) and not
    // a partial tail-only update().
    expect(newSeries.calls.filter((c) => c === "setData")).toHaveLength(1);
    expect(newSeries.calls).not.toContain("update");
  });

  it("same-length in-progress-bar revision (last point's value changes) is applied via update(), not dropped", () => {
    const points: { timeMs: number; value: number }[] = [{ timeMs: 1_000, value: 1 }, { timeMs: 2_000, value: 2 }];
    const { facade, ctrl } = make(barReaderOf([]), commandSpy(), indicatorReaderOf(points));
    ctrl.addIndicator({ instanceId: "vwap-1", type: "VWAP", params: {} });
    const ind = facade.created.find((c) => c.kind === "line")!.series;

    ctrl.sync(); // full setData, 2 points
    expect(ind.calls.filter((c) => c === "setData")).toHaveLength(1);

    // Same length, but IndicatorStore.apply() upserted the last point in place (the
    // in-progress bar's live value) — timeMs unchanged, value changed.
    points[1] = { timeMs: 2_000, value: 2.5 };
    ctrl.sync();

    expect(ind.calls.filter((c) => c === "update")).toHaveLength(1); // revision pushed via update()
    expect(ind.calls.filter((c) => c === "setData")).toHaveLength(1); // not a redundant full setData
  });

  it("keeps an unchanged VWAP point on screen without loading the series again", () => {
    const indicators = new IndicatorStore();
    const key = "vwap-1";
    const point = { timeMs: 2_000, value: 2 };
    indicators.apply({ kind: "snapshot", topic: "md.indicator", key, payload: [{ timeMs: 1_000, value: 1 }, point] });
    const { facade, ctrl } = make(barReaderOf([]), commandSpy(), indicators);
    ctrl.addIndicator({ instanceId: key, type: "VWAP", params: {} });
    ctrl.sync();
    indicators.apply({ kind: "delta", topic: "md.indicator", key, payload: { ...point } });
    ctrl.sync();
    expect(facade.created.find((entry) => entry.kind === "line")!.series.calls).toEqual(["setData"]);
  });

  it("shows a historical correction and newer VWAP value in both chart readers", () => {
    const indicators = new IndicatorStore();
    const key = "vwap-1";
    const addPoint = (timeMs: number, value: number) =>
      indicators.apply({ kind: "delta", topic: "md.indicator", key, payload: { timeMs, value } });
    addPoint(1_000, 1);
    addPoint(2_000, 2);
    const charts = [1, 2].map(() => make(barReaderOf([]), commandSpy(), indicators));
    for (const { ctrl } of charts) {
      ctrl.addIndicator({ instanceId: key, type: "VWAP", params: {} });
      ctrl.sync();
    }
    addPoint(1_000, 3);
    addPoint(2_000, 4);
    for (const { ctrl, facade } of charts) {
      ctrl.sync();
      expect(facade.created.find((entry) => entry.kind === "line")!.series.setDataCalls.at(-1)).toEqual([
        { time: 1, value: 3 }, { time: 2, value: 4 },
      ]);
    }
  });

  it("growth that also revises the previously-last point (two deltas in one missed window) re-flushes both", () => {
    const points: { timeMs: number; value: number }[] = [{ timeMs: 1_000, value: 1 }];
    const { facade, ctrl } = make(barReaderOf([]), commandSpy(), indicatorReaderOf(points));
    ctrl.addIndicator({ instanceId: "vwap-1", type: "VWAP", params: {} });
    const ind = facade.created.find((c) => c.kind === "line")!.series;

    ctrl.sync(); // first application — full setData, applied = 1
    expect(ind.calls.filter((c) => c === "setData")).toHaveLength(1);

    // Two deltas land on IndicatorStore before the next rAF-coalesced sync:
    // 1) an upsert revises the first (in-progress-bar) point in place, then
    // 2) an append adds a new point for the next in-progress bar.
    points[0] = { timeMs: 1_000, value: 1.5 };
    points.push({ timeMs: 2_000, value: 2 });

    ctrl.sync();

    const updateValues = ind.updates as { time: number; value: number }[];
    expect(updateValues).toContainEqual({ time: 1, value: 1.5 }); // revised first point must reach the series
    expect(updateValues).toContainEqual({ time: 2, value: 2 });   // new second point must also reach the series
  });

  it("sync recomputes and sets session bands", () => {
    const bars = [bar("2026-07-06T13:30:00Z", 10)];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync();
    expect(facade.bands).toBeGreaterThan(0);
  });

  it("suppresses session bands on Daily but keeps them on intraday timeframes", () => {
    const bars = [bar("2026-07-06T13:30:00Z", 10), bar("2026-07-06T13:31:00Z", 11)];

    const facadeD = fakeFacade();
    const ctrlD = new ChartController(facadeD, LIGHT, { symbol: "US.AAPL", timeframe: "D" },
      { bars: barReaderOf(bars), indicators: emptyIndicators, commands: commandSpy() });
    ctrlD.mount();
    ctrlD.sync();
    expect(facadeD.lastBands).toEqual([]);

    const { facade: facade1m, ctrl: ctrl1m } = make(barReaderOf(bars));
    ctrl1m.sync();
    expect(facade1m.lastBands.length).toBeGreaterThan(0);
  });

  it("shades pre-market even when the session boundary isn't an exact bar time (60m regression)", () => {
    // 60m buckets anchor at 09:30 ET, so pre-market buckets fall at 03:30/04:30/… —
    // 04:00 (the wall-clock PRE boundary) is never an exact 60m bar time. Resolving
    // band edges against that wall-clock boundary (the old sessionBands(from,to))
    // made LWC's timeToCoordinate return null for a time no bar has, silently
    // dropping the whole band — this is the "60m shows no pre-market shading" bug.
    // Bands must instead resolve on the bars' own bucket times.
    const bars = [
      bar("2026-07-06T08:30:00Z", 10), // 04:30 ET — a pre-market 60m bucket
      bar("2026-07-06T13:30:00Z", 11), // 09:30 ET — the RTH-open 60m bucket
    ];
    const facade = fakeFacade();
    const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "60m" },
      { bars: barReaderOf(bars), indicators: emptyIndicators, commands: commandSpy() });
    ctrl.mount();
    ctrl.sync();
    const bands = facade.lastBands as Band[];
    const pre = bands.find((b) => b.session === "pre");
    expect(pre).toBeDefined();
    // The band's start is the bar's own time (an exact bar → timeToCoordinate never
    // returns null), not the 04:00 ET wall-clock boundary the bar doesn't sit on.
    expect(pre!.startMs).toBe(Date.parse("2026-07-06T08:30:00Z"));
    expect(pre!.endMs).toBe(Date.parse("2026-07-06T13:30:00Z"));
    const rth = bands.find((b) => b.session === "rth");
    expect(rth).toBeDefined();
    expect(rth!.startMs).toBe(Date.parse("2026-07-06T13:30:00Z"));
  });

  it("sync on a cold (empty) series does not throw or setData", () => {
    const { facade, ctrl } = make(barReaderOf([]));
    expect(() => ctrl.sync()).not.toThrow();
    expect(facade.created[0].series.calls).not.toContain("setData");
  });

  it("multiple new buckets between two syncs are all pushed via update, not just the last", () => {
    const bars = [bar("2026-07-06T13:30:00Z", 10)];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync(); // backfill
    const candle = facade.created[0].series;
    const updatesBefore = candle.calls.filter((c) => c === "update").length;
    bars.push(bar("2026-07-06T13:31:00Z", 11));
    bars.push(bar("2026-07-06T13:32:00Z", 12));
    bars.push(bar("2026-07-06T13:33:00Z", 13, true));
    ctrl.sync(); // three new buckets appeared since the last sync
    const updatesAfter = candle.calls.filter((c) => c === "update").length;
    // 4, not 3: the loop re-flushes the previously-last bar (index 0, unchanged here)
    // alongside the 3 genuinely new bars, in case that bar itself changed during the
    // same missed window — see the "finalizes the previously-last bar" test below.
    expect(updatesAfter - updatesBefore).toBe(4);
  });

  it("growth that also finalizes the previously-last bar re-flushes that bar too", () => {
    const bars = [bar("2026-07-06T13:30:00Z", 10, true)]; // in-progress
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync(); // backfill
    const candle = facade.created[0].series;
    // Simulate a missed window: the previously-last bar finalizes AND a new bar appears.
    bars[0] = bar("2026-07-06T13:30:00Z", 10.5, false); // finalized, different close
    bars.push(bar("2026-07-06T13:31:00Z", 11, true));   // new bar
    const updatesBefore = candle.calls.filter((c) => c === "update").length;
    ctrl.sync();
    const updatesAfter = candle.calls.filter((c) => c === "update").length;
    expect(updatesAfter - updatesBefore).toBe(2); // both the finalized bar AND the new bar are pushed
  });

  it("falls back to a full setData rebuild when deep-history backfill prepends older 1m bars", () => {
    // Regression for the "fresh engine run: incomplete 1m bars" report. On a cold
    // engine, the shallow live cache-seed lands first (setAllBars, backfilled=true),
    // then the async deep-history backfill's BarSnapshot REPLACES the BarStore series
    // with a much longer one that grew at the FRONT (older bars prepended), not the
    // tail. The old code kept replaying update() from `lastAppliedCount - 1`, which
    // after a front-growth is a different, older bar than LWC already has — this must
    // instead fall back to a full rebuild so the prepended history actually renders.
    const bars = [bar("2026-07-06T13:30:00Z", 10), bar("2026-07-06T13:31:00Z", 11)];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync(); // shallow cache-seed backfill
    const candle = facade.created[0].series;
    const setDataBefore = candle.calls.filter((c) => c === "setData").length;
    const updatesBefore = candle.calls.filter((c) => c === "update").length;

    // Deep-history snapshot lands: two OLDER bars prepended ahead of the shallow window.
    bars.unshift(bar("2026-07-06T13:28:00Z", 8), bar("2026-07-06T13:29:00Z", 9));
    ctrl.sync();

    expect(candle.calls.filter((c) => c === "setData").length).toBe(setDataBefore + 1);
    expect(candle.calls.filter((c) => c === "update").length).toBe(updatesBefore); // no update() replay
    expect(candle.setDataCalls.at(-1)).toHaveLength(4 + LEFT_PAD_BARS);
  });

  it("falls back to a full setData rebuild when the official daily series replaces a single derived bar", () => {
    // The "no daily bars" half of the same report: before the deep backfill's
    // SeedDaily lands, the engine may hand the chart a single derived in-progress
    // daily bar. When the official multi-day series arrives it replaces that one bar
    // with a longer series whose earliest day sits before it — a front-growth, same
    // failure mode as the 1m case above, just on the Daily timeframe.
    const derived = [bar("2026-07-06T00:00:00Z", 10)];
    const reader = barReaderByTf({ D: derived });
    const facade = fakeFacade();
    const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "D" },
      { bars: reader, indicators: emptyIndicators, commands: commandSpy() });
    ctrl.mount();
    ctrl.sync(); // derived in-progress daily bar only
    const candle = facade.created[0].series;
    const setDataBefore = candle.calls.filter((c) => c === "setData").length;

    // Official daily backfill lands: earlier days prepended ahead of the derived bar.
    const official = [bar("2026-07-04T00:00:00Z", 8), bar("2026-07-05T00:00:00Z", 9), bar("2026-07-06T00:00:00Z", 10)];
    reader.series = () => official;
    ctrl.sync();

    expect(candle.calls.filter((c) => c === "setData").length).toBe(setDataBefore + 1);
    expect(candle.setDataCalls.at(-1)).toHaveLength(3 + LEFT_PAD_BARS);
  });

  it("falls back to a full setData rebuild instead of an out-of-order update() when the series isn't sorted", () => {
    // Regression for the 10s-chart freeze: series.update() requires a non-decreasing
    // time; feeding it a bucket earlier than one already applied used to throw and,
    // under the old Scheduler, permanently kill this chart's paint surface.
    const bars = [bar("2026-07-06T13:30:00Z", 10)];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync(); // backfill via setData
    const candle = facade.created[0].series;
    const setDataBefore = candle.calls.filter((c) => c === "setData").length;
    // Grew from 1 to 3 bars, but the tail isn't sorted (13:31 comes after 13:32).
    bars.push(bar("2026-07-06T13:32:00Z", 12));
    bars.push(bar("2026-07-06T13:31:00Z", 11));
    ctrl.sync();
    expect(candle.calls.filter((c) => c === "setData").length).toBe(setDataBefore + 1); // full rebuild
    expect(candle.setDataCalls.at(-1)).toHaveLength(3 + LEFT_PAD_BARS); // + leading whitespace pad
  });
});
describe("ChartController main series + facade capabilities", () => {
  it("tracks the current post-market 1m close on Daily without changing the official bar", () => {
    const daily = { ...bar("2026-09-30T04:00:00Z", 1.1), timeframe: "D" };
    const minute: Bar[] = [bar("2026-09-29T20:00:00Z", 1.5)];
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "D" },
      { bars: barReaderByTf({ D: [daily], "1m": minute }), indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    c.sync(Date.parse("2026-09-30T19:59:30Z"));
    expect(facade.created[0].series.priceLines).toHaveLength(0);
    c.sync(Date.parse("2026-09-30T20:00:10Z"));
    expect(facade.created[0].series.priceLines).toHaveLength(0); // yesterday's close is stale

    minute.push(bar("2026-09-30T20:00:00Z", 1.23, true));
    c.sync(Date.parse("2026-09-30T20:00:30Z"));
    const main = facade.created[0].series;
    expect(main.priceLines[0].options).toMatchObject({ price: 1.23, title: "Post", axisLabelVisible: true });
    expect(main.setDataCalls.at(-1)).toMatchObject([{ close: 1.1 }]);

    minute[1] = bar("2026-09-30T20:00:00Z", 1.25, true);
    c.sync(Date.parse("2026-09-30T20:00:40Z"));
    expect(main.priceLines[0].options.price).toBe(1.25);
    const autoscale = (facade.created[0].options as { autoscaleInfoProvider: (base: () => { priceRange: { minValue: number; maxValue: number } }) => { priceRange: { minValue: number; maxValue: number } } }).autoscaleInfoProvider;
    const base = () => ({ priceRange: { minValue: 1, maxValue: 1.2 } });
    expect(autoscale(base).priceRange.maxValue).toBe(1.25);
    facade.visibleLogicalRange = { from: -2, to: -1 };
    expect(autoscale(base).priceRange.maxValue).toBe(1.2); // historical viewport keeps its scale
    c.setPalette(DARK);
    expect(main.priceLines[0].options.color).toBe(DARK.accent);
    c.sync(Date.parse("2026-10-01T00:00:00Z"));
    expect(main.priceLines[0].removed).toBe(true);
  });

  it("mount creates the main series via setMainSeries (kind 'candle')", () => {
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    expect(facade.mainKind).toBe("candle");
    expect(facade.created[0].kind).toBe("candle");
  });

  it("exposes screenshot, crosshair subscription, and pane heights", () => {
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    expect(facade.paneHeights()).toEqual([400, 120]);
    const dispose = facade.subscribeCrosshairMove(() => {});
    expect(facade.crosshairCb).toBeTypeOf("function");
    dispose();
    expect(facade.crosshairCb).toBeNull();
  });
});
describe("ChartController.setChartType", () => {
  const bars = [bar("2026-07-08T13:30:00Z", 10), bar("2026-07-08T13:31:00Z", 11)];

  it("recreates the main series with the new kind", () => {
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf(bars), indicators: emptyIndicators, commands: commandSpy() });
    c.mount(); c.sync();
    c.setChartType("line");
    expect(facade.mainKind).toBe("line");
  });

  it("feeds line/area main series {time,value}, and candle/bar main series OHLC", () => {
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf(bars), indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    c.setChartType("line"); c.sync();
    const lineMain = facade.created[facade.created.length - 1].series;
    const lineData = lineMain.setDataCalls[lineMain.setDataCalls.length - 1] as Array<Record<string, unknown>>;
    const lineReal = lineData.filter((d) => "value" in d);
    expect(lineReal[0]).toHaveProperty("value", 10);
    expect(lineReal[0]).not.toHaveProperty("open");

    c.setChartType("candle"); c.sync();
    const candleMain = facade.created[facade.created.length - 1].series;
    const candleData = candleMain.setDataCalls[candleMain.setDataCalls.length - 1] as Array<Record<string, unknown>>;
    const candleReal = candleData.filter((d) => "close" in d);
    expect(candleReal[0]).toMatchObject({ open: 10, high: 10, low: 10, close: 10 });
  });

  it("is a no-op when the type is unchanged", () => {
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf(bars), indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    const before = facade.created.length;
    c.setChartType("candle");
    expect(facade.created.length).toBe(before);
  });
});

describe("ChartController native price precision", () => {
  it("switches the main series and a retained price overlay between stock and perpetual formats", () => {
    const facade = fakeFacade();
    const controller = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: commandSpy() });
    controller.mount();
    controller.addIndicator({ instanceId: "ema", type: "EMA", params: { period: 9 } });
    const [main, overlay] = facade.created;
    expect(overlay.options).toMatchObject({ priceFormat: { type: "custom", minMove: 0.01 } });
    controller.setSymbol("PERP.MEXC.BTC_USDT");
    expect(main.series.optionCalls).toContainEqual({ priceFormat: { type: "price", precision: 3, minMove: 0.001 } });
    expect(overlay.series.optionCalls).toContainEqual({ priceFormat: { type: "price", precision: 2, minMove: 0.01 } });
    controller.setSymbol("US.AAPL");
    expect(overlay.series.optionCalls.at(-1)).toMatchObject({ priceFormat: { type: "custom", minMove: 0.01 } });
  });

  it("formats mixed stock prices from each value, including nominal dollar ticks", () => {
    const facade = fakeFacade();
    const controller = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: commandSpy() });
    controller.mount();
    const { priceFormat } = facade.created[0].options as {
      priceFormat: { formatter(price: number): string; tickmarksFormatter(prices: number[]): string[] };
    };
    expect([0, 0.95, 0.99996, 1, 1.2567].map(priceFormat.formatter))
      .toEqual(["0.000", "0.9500", "1.0000", "1.000", "1.257"]);
    expect(priceFormat.tickmarksFormatter([1.0004, 1 - Number.EPSILON, 0.9999]))
      .toEqual(["", "1.000", "0.9999"]);
  });

  it("mounts and keeps a cold chart at three decimals", () => {
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    const main = facade.created[0].series;
    expect(facade.created[0].options).toMatchObject({
      priceFormat: { type: "custom", minMove: 0.001 },
    });
    c.sync();
    expect(main.optionCalls).toEqual([]);
  });

  it("follows raw closes, caches unchanged precision, and treats one dollar as three decimals", () => {
    const reader = mutableBarReader([bar("2026-07-08T13:30:00Z", 0.5)]);
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: reader, indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    c.sync();
    const main = facade.created[0].series;
    expect(main.optionCalls.at(-1)).toMatchObject({
      priceFormat: { type: "custom", minMove: 0.0001 },
    });
    const fourDecimalCalls = main.optionCalls.length;

    reader.set([bar("2026-07-08T13:30:00Z", 0.75)]);
    c.sync();
    expect(main.optionCalls).toHaveLength(fourDecimalCalls);

    reader.set([bar("2026-07-08T13:30:00Z", 1)]);
    c.sync();
    expect(main.optionCalls.at(-1)).toMatchObject({
      priceFormat: { type: "custom", minMove: 0.001 },
    });
    const threeDecimalCalls = main.optionCalls.length;

    reader.set([bar("2026-07-08T13:30:00Z", 2)]);
    c.sync();
    expect(main.optionCalls).toHaveLength(threeDecimalCalls);
  });

  it("uses the newest valid raw close when a trailing raw bar is invalid", () => {
    const reader = barReaderOf([
      bar("2026-07-08T13:30:00Z", 0.5),
      bar("2026-07-08T13:31:00Z", Number.NaN),
    ]);
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: reader, indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    c.sync();
    expect(facade.created[0].series.optionCalls.at(-1)).toMatchObject({
      priceFormat: { type: "custom", minMove: 0.0001 },
    });
  });

  it("resets on symbol reload and carries the active format to a recreated series", () => {
    const reader = mutableBarReader([bar("2026-07-08T13:30:00Z", 0.5)]);
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: reader, indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    c.sync();
    const oldMain = facade.created[0].series;

    c.setSymbol("US.NVDA");
    expect(oldMain.optionCalls.at(-1)).toMatchObject({
      priceFormat: { type: "custom", minMove: 0.001 },
    });

    reader.set([bar("2026-07-08T13:30:00Z", 0.5)]);
    c.sync();
    c.setChartType("line");
    expect(facade.created.at(-1)?.options).toMatchObject({
      priceFormat: { type: "custom", minMove: 0.0001 },
    });
  });
});

describe("ChartController indicator hidden + style", () => {
  it("creates a hidden indicator series with visible:false", () => {
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    c.addIndicator({ instanceId: "e1", type: "EMA", params: { period: 9 }, hidden: true });
    const emaSeries = facade.created.find((x) => (x.options as { color?: string }).color === LIGHT.indEma);
    expect((emaSeries!.options as { visible?: boolean }).visible).toBe(false);
  });

  it("toggling hidden applies visible in place without re-subscribing", () => {
    const facade = fakeFacade();
    const cmd = commandSpy();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: cmd });
    c.mount();
    c.addIndicator({ instanceId: "e1", type: "EMA", params: { period: 9 } });
    const subsBefore = cmd.names.filter((n) => n === "SubscribeIndicator").length;
    c.updateIndicator({ instanceId: "e1", type: "EMA", params: { period: 9 }, hidden: true });
    const subsAfter = cmd.names.filter((n) => n === "SubscribeIndicator").length;
    expect(subsAfter).toBe(subsBefore); // no re-subscribe on a hidden toggle
    const emaSeries = facade.created.find((x) => (x.options as { color?: string }).color === LIGHT.indEma)!.series;
    expect(emaSeries.optionCalls.some((o) => (o as { visible?: boolean }).visible === false)).toBe(true);
  });

  it("every indicator series is created with lastValueVisible:false (no price-axis highlight)", () => {
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    c.addIndicator({ instanceId: "e1", type: "EMA", params: { period: 9 } });
    c.addIndicator({ instanceId: "m1", type: "MACD", params: withDefaultParams("MACD") });
    // Every series but the candle (created via setMainSeries, kind "candle") is either
    // the Volume Indicator or an engine indicator — both suppress the axis label.
    const nonCandle = facade.created.filter((x) => x.kind !== "candle");
    expect(nonCandle.length).toBeGreaterThan(0);
    for (const s of nonCandle) {
      expect((s.options as { lastValueVisible?: boolean }).lastValueVisible).toBe(false);
    }
  });

  it("MACD's histogram slot can be hidden independently via styles.hist.hidden, at creation", () => {
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    c.addIndicator({ instanceId: "m1", type: "MACD", params: withDefaultParams("MACD"), styles: { hist: { hidden: true } } });
    const hist = facade.created.find((x) => (x.options as { color?: string }).color === LIGHT.indMacdHist)!;
    const macdLine = facade.created.find((x) => (x.options as { color?: string }).color === LIGHT.indMacdLine)!;
    expect((hist.options as { visible?: boolean }).visible).toBe(false);
    expect((macdLine.options as { visible?: boolean }).visible).toBe(true);
  });

  it("MACD's histogram slot can be hidden independently via styles.hist.hidden, applied in place on update", () => {
    const facade = fakeFacade();
    const cmd = commandSpy();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: cmd });
    c.mount();
    const params = withDefaultParams("MACD");
    c.addIndicator({ instanceId: "m1", type: "MACD", params });
    const subsBefore = cmd.names.filter((n) => n === "SubscribeIndicator").length;
    c.updateIndicator({ instanceId: "m1", type: "MACD", params, styles: { hist: { hidden: true } } });
    expect(cmd.names.filter((n) => n === "SubscribeIndicator").length).toBe(subsBefore); // style-only, no re-subscribe
    const hist = facade.created.find((x) => (x.options as { color?: string }).color === LIGHT.indMacdHist)!.series;
    const macdLine = facade.created.find((x) => (x.options as { color?: string }).color === LIGHT.indMacdLine)!.series;
    expect(hist.optionCalls.some((o) => (o as { visible?: boolean }).visible === false)).toBe(true);
    expect(macdLine.optionCalls.every((o) => (o as { visible?: boolean }).visible !== false)).toBe(true);
  });
});

describe("ChartController.setPaneCollapsed", () => {
  it("collapses a pane to the small stretch floor, and expand restores the prior factor", () => {
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    facade.stretchFactors.set(1, 2.5); // pane already resized by the user before collapsing
    c.setPaneCollapsed(1, true);
    expect(facade.stretchFactors.get(1)).toBeLessThan(0.5);
    c.setPaneCollapsed(1, false);
    expect(facade.stretchFactors.get(1)).toBe(2.5);
  });

  it("expanding a pane that was never collapsed falls back to the LWC default factor of 1", () => {
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    c.setPaneCollapsed(1, false);
    expect(facade.stretchFactors.get(1)).toBe(1);
  });

  it("collapsing a pane hides every series in it (only the legend stays visible); expanding restores visibility", () => {
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    c.addIndicator({ instanceId: "m1", type: "MACD", params: withDefaultParams("MACD") });
    const macdSeries = facade.created.filter((x) => x.pane === 1).map((x) => x.series);
    expect(macdSeries.length).toBe(3); // macd, signal, hist

    c.setPaneCollapsed(1, true);
    for (const s of macdSeries) expect(s.optionCalls.at(-1)).toMatchObject({ visible: false });

    c.setPaneCollapsed(1, false);
    for (const s of macdSeries) expect(s.optionCalls.at(-1)).toMatchObject({ visible: true });
  });

  it("collapsing a pane does not affect series in other panes", () => {
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    c.addIndicator({ instanceId: "e1", type: "EMA", params: { period: 9 } }); // main pane (0)
    const emaSeries = facade.created.find((x) => x.pane === 0 && x.kind === "line")!.series;
    c.setPaneCollapsed(1, true);
    expect(emaSeries.optionCalls.some((o) => (o as { visible?: boolean }).visible === false)).toBe(false);
  });

  it("expanding a collapsed pane respects a per-slot hidden style — a hidden histogram stays hidden", () => {
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    c.addIndicator({ instanceId: "m1", type: "MACD", params: withDefaultParams("MACD"), styles: { hist: { hidden: true } } });
    const hist = facade.created.find((x) => (x.options as { color?: string }).color === LIGHT.indMacdHist)!.series;
    const macdLine = facade.created.find((x) => (x.options as { color?: string }).color === LIGHT.indMacdLine)!.series;

    c.setPaneCollapsed(1, true);
    c.setPaneCollapsed(1, false);

    expect(hist.optionCalls.at(-1)).toMatchObject({ visible: false }); // stays hidden — per-slot hidden survives collapse/expand
    expect(macdLine.optionCalls.at(-1)).toMatchObject({ visible: true });
  });

  it("a param edit made while collapsed re-creates the series still hidden (collapsed state survives re-subscribe)", () => {
    // Mirrors real usage: IndicatorSettingsDialog.onApply spreads the current
    // instance (which carries `collapsed`, kept in sync by ChartPanel's React
    // state) and only overrides params/styles — so the edited instance handed to
    // updateIndicator always carries the live collapsed flag.
    const facade = fakeFacade();
    const c = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([]), indicators: emptyIndicators, commands: commandSpy() });
    c.mount();
    c.addIndicator({ instanceId: "m1", type: "MACD", params: withDefaultParams("MACD") });
    c.setPaneCollapsed(1, true);
    c.updateIndicator({ instanceId: "m1", type: "MACD", params: { fast: 10, slow: 20, signal: 5 }, collapsed: true }); // param change → re-add
    const newMacdSeries = facade.created.filter((x) => x.pane === 1 && (x.options as { color?: string }).color === LIGHT.indMacdLine);
    expect(newMacdSeries.length).toBeGreaterThan(0);
    expect((newMacdSeries.at(-1)!.options as { visible?: boolean }).visible).toBe(false);
  });
});

describe("ChartController chart settings", () => {
  const bars = [bar("2026-07-08T13:30:00Z", 10)];
  const mk = (facade: ReturnType<typeof fakeFacade>) =>
    new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf(bars), indicators: emptyIndicators, commands: commandSpy() });

  it("setShowSessions(false) clears session bands on the next sync", () => {
    const facade = fakeFacade(); const c = mk(facade); c.mount();
    c.setShowSessions(false); c.sync();
    expect(facade.lastBands).toEqual([]);
  });

  it("hiding Volume hides the series and releases its price-scale band", () => {
    const facade = fakeFacade(); const c = mk(facade); c.mount();
    addVolume(c);
    c.updateIndicator({ instanceId: "c1:VOLUME", type: "VOLUME", params: {}, hidden: true });
    const vol = facade.created.find((x) => x.kind === "histogram")!.series;
    expect(vol.optionCalls.some((o) => (o as { visible?: boolean }).visible === false)).toBe(true);
    expect(facade.lastOptions).toMatchObject({ rightPriceScale: { scaleMargins: { bottom: 0 } } });
  });

  it("a palette switch after hiding volume does not silently re-show it", () => {
    const facade = fakeFacade(); const c = mk(facade); c.mount();
    addVolume(c);
    c.updateIndicator({ instanceId: "c1:VOLUME", type: "VOLUME", params: {}, hidden: true });
    const vol = facade.created.find((x) => x.kind === "histogram")!.series;
    c.setPalette(DARK);
    const lastOptions = vol.optionCalls.at(-1) as { visible?: boolean };
    expect(lastOptions.visible).toBe(false);
  });

  it("setGrid(false) applies invisible grid options", () => {
    const facade = fakeFacade(); const c = mk(facade); c.mount();
    c.setGrid(false);
    expect(JSON.stringify(facade.lastOptions)).toContain('"visible":false');
  });

  it("setWatermark toggles the facade watermark to the bare symbol / null", () => {
    const facade = fakeFacade(); const c = mk(facade); c.mount();
    c.setWatermark(true);
    expect(facade.watermark).toBe("AAPL");
    c.setWatermark(false);
    expect(facade.watermark).toBeNull();
  });

  it("adds local Volume from DisplayBar data without engine or store traffic", () => {
    const facade = fakeFacade();
    const cmd = commandSpy();
    let storeReads = 0;
    const indicators: IndicatorController = {
      series: () => { storeReads++; return []; },
      reset: () => { throw new Error("local Volume must not reset the indicator store"); },
      getRev: () => 0,
    };
    const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "1m" },
      { bars: barReaderOf([bar("2026-07-08T13:30:00Z", 11)]), indicators, commands: cmd });
    ctrl.mount();
    ctrl.addIndicator(defaultVolumeIndicator("c1"));
    ctrl.sync();
    expect(cmd.names).toEqual([]);
    expect(storeReads).toBe(0);
    expect(facade.created.filter((x) => x.kind === "histogram")).toHaveLength(1);
  });

  it("uses monochrome Volume colors until Defaults restores directional live colors", () => {
    const bars = [{ ...bar("2026-07-08T13:30:00Z", 11), o: 10 }];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync();
    const volume = facade.created[1].series;
    ctrl.updateIndicator({ instanceId: "c1:VOLUME", type: "VOLUME", params: {}, styles: { hist: { color: "#F23645" } } });
    expect(volume.setDataCalls.at(-1)).toEqual([{ time: Date.parse(bars[0].bucketStart) / 1000, value: 100, color: "#F23645" }]);

    bars.push({ ...bar("2026-07-08T13:31:00Z", 10), o: 11 });
    ctrl.sync();
    expect(volume.updates.at(-1)).toMatchObject({ color: "#F23645" });

    ctrl.updateIndicator({ instanceId: "c1:VOLUME", type: "VOLUME", params: {}, styles: {} });
    expect(volume.setDataCalls.at(-1)?.map((point) => (point as { color?: string }).color)).toEqual([LIGHT.volUp, LIGHT.volDown]);
    ctrl.setPalette(DARK);
    expect(volume.setDataCalls.at(-1)?.map((point) => (point as { color?: string }).color)).toEqual([DARK.volUp, DARK.volDown]);
  });

  it("overlaps volume without resetting the view and restores saved color/layout when disabled", () => {
    const bars = [bar("2026-07-08T13:30:00Z", 11)];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync();
    ctrl.updateIndicator({ ...defaultVolumeIndicator("c1"), styles: { hist: { color: "#F23645" } } });
    const volume = facade.created[1].series;
    const resets = facade.priceResets;
    const scrolls = facade.scrolls;
    ctrl.setVolumeOverlap(true);
    expect(facade.lastOptions).toMatchObject({ rightPriceScale: { scaleMargins: { bottom: 0.08 } } });
    expect(facade.scaleMargins.at(-1)).toEqual({ id: "", margins: { top: 0.75, bottom: 0 } });
    expect(volume.setDataCalls.at(-1)?.[0]).toMatchObject({ color: "rgba(242, 54, 69, 0.5)" });
    expect(facade.priceResets).toBe(resets);
    expect(facade.scrolls).toBe(scrolls);
    bars.push(bar("2026-07-08T13:31:00Z", 12));
    ctrl.sync();
    expect(volume.updates.at(-1)).toMatchObject({ color: "rgba(242, 54, 69, 0.5)" });
    ctrl.setVolumeOverlap(false);
    expect(facade.lastOptions).toMatchObject({ rightPriceScale: { scaleMargins: { bottom: 0.25 } } });
    expect(volume.setDataCalls.at(-1)?.[0]).toMatchObject({ color: "#F23645" });
  });

  it.each([
    ["#123456", "rgba(18, 52, 86, 0.5)"],
    ["rgb(12, 34, 56)", "rgba(12, 34, 56, 0.5)"],
    ["rgba(12, 34, 56, 0.2)", "rgba(12, 34, 56, 0.2)"],
    ["transparent", "rgba(0, 0, 0, 0)"],
    ["red", "rgba(255, 0, 0, 0.5)"],
  ])("caps supported CSS volume color %s without changing its saved style", (color, rendered) => {
    const { facade, ctrl } = make(barReaderOf([bar("2026-07-08T13:30:00Z", 11)]));
    ctrl.sync();
    const inst = { ...defaultVolumeIndicator("c1"), styles: { hist: { color } } };
    ctrl.setVolumeOverlap(true);
    ctrl.updateIndicator(inst);
    expect(facade.created[1].series.setDataCalls.at(-1)?.[0]).toMatchObject({ color: rendered });
    expect(inst.styles.hist.color).toBe(color);
  });

  it.each(["candle", "bar", "line", "area"] as const)("keeps overlap through %s and Volume lifecycle changes", (type) => {
    const { facade, ctrl } = make(barReaderOf([bar("2026-07-08T13:30:00Z", 11)]));
    ctrl.setVolumeOverlap(true);
    ctrl.setChartType(type);
    ctrl.setPalette(DARK);
    ctrl.updateIndicator({ ...defaultVolumeIndicator("c1"), hidden: true });
    ctrl.updateIndicator(defaultVolumeIndicator("c1"));
    expect(facade.lastOptions).toMatchObject({ rightPriceScale: { scaleMargins: { bottom: 0.08 } } });
    ctrl.removeIndicator("c1:VOLUME");
    ctrl.addIndicator(defaultVolumeIndicator("c1"));
    ctrl.setTimeframe("D");
    ctrl.setSymbol("US.MSFT");
    expect(facade.lastOptions).toMatchObject({ rightPriceScale: { scaleMargins: { bottom: 0.08 } } });
    ctrl.setVolumeOverlap(false);
    expect(facade.lastOptions).toMatchObject({ rightPriceScale: { scaleMargins: { bottom: 0.25 } } });
  });

  it("reclaims the Volume band when hidden or removed and restores defaults on re-add", () => {
    const { facade, ctrl, cmd } = make(barReaderOf([bar("2026-07-08T13:30:00Z", 11)]));
    const volume = facade.created[1].series;
    ctrl.updateIndicator({ instanceId: "c1:VOLUME", type: "VOLUME", params: {}, styles: { hist: { hidden: true } } });
    expect(volume.optionCalls.at(-1)).toMatchObject({ visible: false });
    expect(facade.lastOptions).toMatchObject({ rightPriceScale: { scaleMargins: { bottom: 0 } } });

    ctrl.updateIndicator(defaultVolumeIndicator("c1"));
    expect(volume.optionCalls.at(-1)).toMatchObject({ visible: true });
    expect(facade.lastOptions).toMatchObject({ rightPriceScale: { scaleMargins: { bottom: 0.25 } } });

    ctrl.removeIndicator("c1:VOLUME");
    expect(cmd.names).not.toContain("UnsubscribeIndicator");
    ctrl.addIndicator(defaultVolumeIndicator("c1"));
    ctrl.sync();
    expect(facade.created.filter((x) => x.kind === "histogram")).toHaveLength(2);
    expect((facade.created.at(-1)!.series.setDataCalls.at(-1) as { color?: string }[])[0].color).toBe(LIGHT.volUp);
  });
});

// Finding 1 (follow-up review): refreshBarCaches used to build/extend bandsCache
// unconditionally on every reset/appended sync, even when applySessions was about
// to immediately discard it (Daily/Weekly/Monthly timeframe, or session shading
// manually off) — pure wasted buildDaySegment (Intl.DateTimeFormat) work, once per
// bar on a reset. The fix gates that work on the SAME condition applySessions
// checks, but must not let bandsCache go stale/empty if the user later re-enables
// shading (or switches back to an intraday timeframe) without an intervening
// symbol/timeframe reset.
describe("ChartController bandsCache perf gating (Finding 1)", () => {
  it("does not build any day segments on a Daily-timeframe reset — applySessions will discard the bands anyway", () => {
    const bars = [bar("2026-07-04T00:00:00Z", 8), bar("2026-07-05T00:00:00Z", 9), bar("2026-07-06T00:00:00Z", 10)];
    const facade = fakeFacade();
    const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "D" },
      { bars: barReaderOf(bars), indicators: emptyIndicators, commands: commandSpy() });
    ctrl.mount();
    ctrl.sync();
    expect(ctrl.lastSyncDaySegmentBuilds()).toBe(0);
    expect(facade.lastBands).toEqual([]);
  });

  it("does not build any day segments on an intraday reset when session shading is manually off", () => {
    const bars = [bar("2026-07-06T13:30:00Z", 10), bar("2026-07-06T13:31:00Z", 11)];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.setShowSessions(false);
    ctrl.sync();
    expect(ctrl.lastSyncDaySegmentBuilds()).toBe(0);
    expect(facade.lastBands).toEqual([]);
  });

  it("re-enabling session shading with no intervening reset rebuilds bandsCache from the FULL current bars, not stale/empty (toggle-back-on regression)", () => {
    const bars = [
      bar("2026-07-06T08:30:00Z", 10), // pre-market
      bar("2026-07-06T13:30:00Z", 11), // RTH open
    ];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync(); // reset, sessions on by default -> bandsCache built for these 2 bars
    expect(facade.lastBands).toEqual(bandsFromBars(bars));

    ctrl.setShowSessions(false);
    ctrl.sync(); // "none" (no bar change) — applySessions clears to []; bandsCache maintenance now paused
    expect(facade.lastBands).toEqual([]);

    // Bars keep streaming in WHILE session shading is off — bandsCache must not be
    // asked to track them (that's the whole point of the gate), so it can't reflect
    // this state on its own.
    bars.push(bar("2026-07-06T20:00:00Z", 12));    // appended, post-market
    ctrl.sync();
    bars.push(bar("2026-07-07T08:30:00Z", 13));    // appended again, next day pre-market
    ctrl.sync();

    ctrl.setShowSessions(true);
    ctrl.sync(); // NO bar change on this call — lastBarsOp is "none", not "reset"
    // bandsCache must reflect the FULL current (4-bar) series, not the stale
    // 2-bar snapshot from before shading was turned off.
    expect(facade.lastBands).toEqual(bandsFromBars(bars));
  });

  it("switching from a D/W/M timeframe back to intraday with no bar change also rebuilds bandsCache correctly", () => {
    // setTimeframe always goes through resetForReload (lastBarsOp -> "reset"), so
    // this path is already exercised by the "reset" branch — asserted here as an
    // explicit regression guard against a future refactor that might special-case
    // "reset" away from the same dirty-rebuild path the toggle above relies on.
    const bars = [bar("2026-07-06T13:30:00Z", 10), bar("2026-07-06T13:31:00Z", 11)];
    const facade = fakeFacade();
    const ctrl = new ChartController(facade, LIGHT, { symbol: "US.AAPL", timeframe: "D" },
      { bars: barReaderOf(bars), indicators: emptyIndicators, commands: commandSpy() });
    ctrl.mount();
    ctrl.sync(); // Daily reset — bands gated off, never built
    expect(facade.lastBands).toEqual([]);

    ctrl.setTimeframe("1m"); // still showSessions=true by default
    ctrl.sync(); // reset for the new (intraday) timeframe
    expect(facade.lastBands).toEqual(bandsFromBars(bars));
  });

  it("a symbol switch made while bandsCache was already fresh (dirty=false) still rebuilds for the new series, not left permanently empty", () => {
    // Guards a specific gap: bandsCacheDirty must be forced true on EVERY reset,
    // not just consulted — otherwise a reset landing while the PREVIOUS series'
    // cache was already fresh (dirty=false) would see refreshBands take neither
    // the full-rebuild branch (dirty check fails) nor the incremental-extend
    // branch (lastBarsOp is "reset", not "appended"), leaving the new symbol's
    // bandsCache stuck at the empty array resetForReload synchronously set.
    const barsA = [bar("2026-07-06T13:30:00Z", 10), bar("2026-07-06T13:31:00Z", 11)];
    const reader = mutableBarReader(barsA);
    const { facade, ctrl } = make(reader);
    ctrl.sync(); // reset — dirty starts true, gets rebuilt and cleared to false
    expect(facade.lastBands).toEqual(bandsFromBars(barsA));

    barsA.push(bar("2026-07-06T13:32:00Z", 12)); // appended while dirty=false
    ctrl.sync();
    expect(facade.lastBands).toEqual(bandsFromBars(barsA));

    const barsB = [bar("2026-07-08T13:30:00Z", 20), bar("2026-07-08T13:31:00Z", 21)];
    reader.set(barsB);
    ctrl.setSymbol("US.NVDA"); // resetForReload — lastBarsOp -> "reset"
    ctrl.sync();
    expect(facade.lastBands).toEqual(bandsFromBars(barsB));
  });
});

// Task 3: applyBars/refreshBarCaches per-call memoization. bandsFromBars is the
// from-scratch reference every equivalence assertion below compares against.
describe("ChartController bar-cache memoization (barsMs/bandsCache)", () => {

  it("barsMs() mirrors bars.map(Date.parse), index-aligned, across reset/append/tailUpdate/none; barsCached() tracks bars.length throughout", () => {
    const bars = [bar("2026-07-06T13:30:00Z", 10), bar("2026-07-06T13:31:00Z", 11)];
    const { ctrl } = make(barReaderOf(bars));
    ctrl.sync(); // reset
    expect(ctrl.barsMs()).toEqual(bars.map((b) => Date.parse(b.bucketStart)));
    expect(ctrl.barsCached()).toBe(bars.length);

    bars.push(bar("2026-07-06T13:32:00Z", 12)); // appended
    ctrl.sync();
    expect(ctrl.barsMs()).toEqual(bars.map((b) => Date.parse(b.bucketStart)));
    expect(ctrl.barsCached()).toBe(bars.length);

    bars[bars.length - 1] = bar("2026-07-06T13:32:00Z", 12.5, true); // tailUpdated, same bucketStart
    ctrl.sync();
    expect(ctrl.barsMs()).toEqual(bars.map((b) => Date.parse(b.bucketStart)));
    expect(ctrl.barsCached()).toBe(bars.length);

    ctrl.sync(); // none — nothing changed at all
    expect(ctrl.barsMs()).toEqual(bars.map((b) => Date.parse(b.bucketStart)));
    expect(ctrl.barsCached()).toBe(bars.length);
  });

  it("front-growth backfill replace (deep-history prepend) fully rebuilds barsMs/bandsCache, not just the LWC series", () => {
    const bars = [bar("2026-07-06T13:30:00Z", 10), bar("2026-07-06T13:31:00Z", 11)];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync(); // shallow cache-seed backfill

    bars.unshift(bar("2026-07-06T13:28:00Z", 8), bar("2026-07-06T13:29:00Z", 9)); // older bars prepended
    ctrl.sync(); // RESET path #2 (anchor mismatch)

    expect(ctrl.barsMs()).toEqual(bars.map((b) => Date.parse(b.bucketStart)));
    expect(facade.lastBands).toEqual(bandsFromBars(bars));
  });

  it("unsorted-tail defensive fallback (RESET path #3) also fully rebuilds barsMs/bandsCache", () => {
    const bars = [bar("2026-07-06T13:30:00Z", 10)];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync(); // backfill

    bars.push(bar("2026-07-06T13:32:00Z", 12));
    bars.push(bar("2026-07-06T13:31:00Z", 11)); // tail out of order
    ctrl.sync();

    expect(ctrl.barsMs()).toEqual(bars.map((b) => Date.parse(b.bucketStart)));
    expect(facade.lastBands).toEqual(bandsFromBars(bars));
  });

  it("a same-window revise+append (both changes landing before a single sync()) still keeps every cache exact", () => {
    const bars = [bar("2026-07-06T13:30:00Z", 10, true)]; // in-progress
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync(); // backfill

    // Mirrors the existing "growth that also finalizes the previously-last bar"
    // candle-series test — both mutations land before the NEXT sync(), not one
    // sync() per mutation.
    bars[0] = bar("2026-07-06T13:30:00Z", 10.5, false);
    bars.push(bar("2026-07-06T13:31:00Z", 11, true));
    ctrl.sync();

    expect(ctrl.barsMs()).toEqual(bars.map((b) => Date.parse(b.bucketStart)));
    expect(facade.lastBands).toEqual(bandsFromBars(bars));
  });

  it("a redundant sync() with no changes at all (\"none\" path) leaves every cache byte-identical", () => {
    const bars = [bar("2026-07-06T13:30:00Z", 10), bar("2026-07-06T13:31:00Z", 11, true)];
    const { facade, ctrl } = make(barReaderOf(bars));
    ctrl.sync();
    const msBefore = ctrl.barsMs();
    const bandsBefore = facade.lastBands;
    ctrl.sync(); // "none" — bars unchanged
    expect(ctrl.barsMs()).toEqual(msBefore);
    expect(facade.lastBands).toEqual(bandsBefore);
  });

  it("bandsCache stays exact across the 2026-03-08 spring-forward transition (Friday post -> weekend -> Monday RTH)", () => {
    // Task 4's sessions.ts note: dayEndMs can be imprecise by up to +-1h on the
    // transition Sunday itself, proven harmless there because classify() returns
    // "closed" for weekend unconditionally. This test proves the CONSUMPTION of
    // that API (this controller's daySeg-rebuild-trigger + incremental bandsCache)
    // doesn't introduce a new bug on top of it, by streaming bars one at a time
    // across the boundary and comparing against the from-scratch reference.
    const planned = [
      bar("2026-03-06T21:00:00Z", 10), // Fri 16:00 EST
      bar("2026-03-06T23:30:00Z", 11), // Fri 18:30 EST
      bar("2026-03-08T05:00:00Z", 12), // Sun 00:00 EST — weekend
      bar("2026-03-08T10:00:00Z", 13), // Sun 06:00 EDT, after the 2am->3am jump — weekend
      bar("2026-03-08T20:00:00Z", 14), // Sun 16:00 EDT — weekend
      bar("2026-03-09T12:00:00Z", 15), // Mon 08:00 EDT
      bar("2026-03-09T13:30:00Z", 16), // Mon 09:30 EDT
      bar("2026-03-09T20:00:00Z", 17), // Mon 16:00 EDT
    ];
    const applied: Bar[] = [];
    const { facade, ctrl } = make(barReaderOf(applied));
    for (const b of planned) { applied.push(b); ctrl.sync(); }

    expect(facade.lastBands).toEqual(bandsFromBars(applied));
    expect(ctrl.barsMs()).toEqual(applied.map((b) => Date.parse(b.bucketStart)));
  });

  it("bandsCache stays exact across the 2026-11-01 fall-back transition (Friday post -> weekend -> Monday RTH)", () => {
    const planned = [
      bar("2026-10-30T20:00:00Z", 10), // Fri 16:00 EDT
      bar("2026-10-30T23:30:00Z", 11), // Fri 19:30 EDT
      bar("2026-11-01T04:00:00Z", 12), // Sun 00:00 EDT — weekend
      bar("2026-11-01T06:00:00Z", 13), // Sun 01:00 EST, the repeated hour — weekend
      bar("2026-11-01T20:00:00Z", 14), // Sun 15:00 EST — weekend
      bar("2026-11-02T12:00:00Z", 15), // Mon 07:00 EST
      bar("2026-11-02T14:30:00Z", 16), // Mon 09:30 EST
    ];
    const applied: Bar[] = [];
    const { facade, ctrl } = make(barReaderOf(applied));
    for (const b of planned) { applied.push(b); ctrl.sync(); }

    expect(facade.lastBands).toEqual(bandsFromBars(applied));
    expect(ctrl.barsMs()).toEqual(applied.map((b) => Date.parse(b.bucketStart)));
  });

  it("streaming vs from-scratch: bandsCache/barsMsCache match a from-scratch recompute across a long varied reset/append/tailUpdate/none sequence", () => {
    // Two consecutive weekdays, 5-minute bars from 04:00 to just before 20:00 ET
    // (pre/rth/post all represented, several transitions per day), streamed a few
    // bars at a time with interleaved in-progress-bar revisions and no-op syncs —
    // as close to the real rAF-coalesced streaming pattern as a unit test gets.
    const STEP_MIN = 5;
    const SPAN_MIN = 16 * 60; // 04:00-20:00 ET
    const genDay = (dayStartUtcMs: number, base: number): Bar[] => {
      const out: Bar[] = [];
      for (let i = 0; i < SPAN_MIN / STEP_MIN; i++) {
        const t = new Date(dayStartUtcMs + i * STEP_MIN * 60_000).toISOString();
        out.push(bar(t, base + i * 0.01));
      }
      return out;
    };
    const day1 = Date.parse("2026-07-06T08:00:00Z"); // Mon 04:00 EDT
    const day2 = Date.parse("2026-07-07T08:00:00Z"); // Tue 04:00 EDT
    const full = [...genDay(day1, 10), ...genDay(day2, 50)];

    const applied: Bar[] = [];
    const { facade, ctrl } = make(barReaderOf(applied));

    let i = 0, step = 0;
    while (i < full.length) {
      if (applied.length > 0 && step % 4 === 1) {
        // Revise the current last bar in place (own sync()) before growing again —
        // an in-progress tick landing in its own rAF tick.
        const lastIdx = applied.length - 1;
        applied[lastIdx] = bar(applied[lastIdx].bucketStart, applied[lastIdx].c + 0.001, true);
        ctrl.sync(); // tailUpdated
      }
      if (step % 5 === 3) ctrl.sync(); // "none" — a redundant coalesced tick, nothing changed
      const chunk = 1 + (step % 3); // vary 1..3 new bars per growth step
      for (let k = 0; k < chunk && i < full.length; k++, i++) applied.push(full[i]);
      ctrl.sync(); // "reset" (first call only) or "appended"
      step++;
    }

    expect(ctrl.barsMs()).toEqual(applied.map((b) => Date.parse(b.bucketStart)));
    expect(facade.lastBands).toEqual(bandsFromBars(applied));

  });
});

describe("ChartController.lastSyncDaySegmentBuilds (Task 6 diagnostic probe)", () => {
  // Proves the counter genuinely reflects "did this sync() do the expensive Intl
  // work" rather than a constant: >= 1 on the reset that does the first-ever
  // backfill (necessarily builds a day segment from nothing), 0 on same-day
  // tailUpdated/none syncs (the cached segment already covers every bar), and
  // >= 1 again once an appended bar's bucketStart falls outside the cached
  // segment's [dayStartMs, dayEndMs) window.
  it("is >= 1 on the reset sync, 0 on a same-day tailUpdated/none sync, and >= 1 again once an appended sync crosses into a new calendar day", () => {
    const bars = [bar("2026-07-06T13:30:00Z", 10, true)]; // Mon 09:30 EDT, in-progress
    const { ctrl } = make(barReaderOf(bars));

    ctrl.sync(); // reset — first-ever backfill, no cached segment exists yet
    expect(ctrl.lastSyncDaySegmentBuilds()).toBeGreaterThanOrEqual(1);

    bars[0] = bar("2026-07-06T13:30:00Z", 10.5, true); // tailUpdated — same bucketStart, revised close
    ctrl.sync();
    expect(ctrl.lastSyncDaySegmentBuilds()).toBe(0);

    ctrl.sync(); // none — nothing changed at all
    expect(ctrl.lastSyncDaySegmentBuilds()).toBe(0);

    bars.push(bar("2026-07-07T13:30:00Z", 11, true)); // appended, next calendar day (Tue 09:30 EDT)
    ctrl.sync();
    expect(ctrl.lastSyncDaySegmentBuilds()).toBeGreaterThanOrEqual(1);
  });

  it("stays 0 on an appended sync whose new bar falls within the already-cached day segment (cache hit, not just a fresh-reset artifact)", () => {
    const bars = [bar("2026-07-06T13:30:00Z", 10, true)];
    const { ctrl } = make(barReaderOf(bars));
    ctrl.sync(); // reset
    expect(ctrl.lastSyncDaySegmentBuilds()).toBeGreaterThanOrEqual(1);

    bars.push(bar("2026-07-06T13:31:00Z", 11, true)); // same calendar day
    ctrl.sync(); // appended
    expect(ctrl.lastSyncDaySegmentBuilds()).toBe(0);
  });
});

describe("ChartController.visibleExtrema", () => {
  const extremaBar = (bucketStart: string, o: number, h: number, l: number, c: number,
    extras: { synthetic?: true; dataGap?: true } = {}): Bar => ({
    symbol: "US.AAPL", timeframe: "1m", bucketStart, o, h, l, c, v: 100, inProgress: false, ...extras,
  });

  it("selects candle highs/lows, includes clipped edge bars, and keeps the rightmost tie", () => {
    const bars = [
      extremaBar("2026-07-06T13:30:00Z", 10, 20, 8, 12),
      extremaBar("2026-07-06T13:31:00Z", 11, 30, 7, 13),
      extremaBar("2026-07-06T13:32:00Z", 12, 30, 6, 14),
    ];
    const { facade, ctrl } = make(barReaderOf(bars));
    facade.visibleLogicalRange = { from: 0.25, to: 2.25 };
    ctrl.sync();

    expect(ctrl.visibleExtrema()).toEqual({
      high: { logical: 2, price: 30 },
      low: { logical: 2, price: 6 },
    });
  });

  it("uses wick highs/lows for bar charts and includes displayed extended-hours bars", () => {
    const bars = [
      extremaBar("2026-07-06T09:00:00Z", 10, 40, 4, 15),
      extremaBar("2026-07-06T13:30:00Z", 10, 20, 8, 12),
    ];
    const { facade, ctrl } = make(barReaderOf(bars));
    facade.visibleLogicalRange = { from: 0, to: 1 };
    ctrl.setChartType("bar");
    ctrl.sync();

    expect(ctrl.visibleExtrema()).toEqual({
      high: { logical: 0, price: 40 },
      low: { logical: 0, price: 4 },
    });
  });

  it("uses close values for line and area charts and ignores data gaps and No-Trade Bars", () => {
    const bars = [
      extremaBar("2026-07-06T13:30:00Z", 10, 50, 1, 12),
      extremaBar("2026-07-06T13:31:00Z", 10, 99, 0, 99, { synthetic: true }),
      extremaBar("2026-07-06T13:32:00Z", 10, 98, 2, 98, { dataGap: true }),
      extremaBar("2026-07-06T13:33:00Z", 10, 40, 4, 15),
    ];
    for (const chartType of ["line", "area"] as const) {
      const { facade, ctrl } = make(barReaderOf(bars));
      facade.visibleLogicalRange = { from: 0, to: 3 };
      ctrl.setChartType(chartType);
      ctrl.sync();

      expect(ctrl.visibleExtrema()).toEqual({
        high: { logical: 3, price: 15 },
        low: { logical: 0, price: 12 },
      });
    }
  });

  it("returns no anchors when the visible range has no eligible price point", () => {
    const bars = [
      extremaBar("2026-07-06T13:30:00Z", 10, 10, 10, 10, { synthetic: true }),
      extremaBar("2026-07-06T13:31:00Z", 10, 10, 10, 10, { dataGap: true }),
    ];
    const { facade, ctrl } = make(barReaderOf(bars));
    facade.visibleLogicalRange = { from: 0, to: 1 };
    ctrl.sync();

    expect(ctrl.visibleExtrema()).toEqual({ high: null, low: null });
  });
});
it("profiles whole intersecting buckets without future padding or stretching across a gap", () => {
  const bars: Bar[] = ["2026-07-06T13:30:00Z", "2026-07-06T13:35:00Z"].map((bucketStart) => ({ symbol: "US.AAPL", timeframe: "1m", bucketStart, o: 10, h: 11, l: 9, c: 10, v: 100, inProgress: false }));
  const { facade, ctrl, cmd } = make(barReaderOf(bars));
  ctrl.sync();
  facade.visibleLogicalRange = { from: 0, to: 0 };
  expect(ctrl.visibleProfileRange()).toEqual({ fromMs: Date.parse("2026-07-06T13:30:00Z"), toMs: Date.parse("2026-07-06T13:31:00Z") });
  facade.visibleLogicalRange = { from: 0.25, to: 1.25 };
  expect(ctrl.visibleProfileRange()).toEqual({ fromMs: Date.parse("2026-07-06T13:30:00Z"), toMs: Date.parse("2026-07-06T13:36:00Z") });
  facade.visibleLogicalRange = { from: 2, to: 10 };
  expect(ctrl.visibleProfileRange()).toBeNull();
  ctrl.addIndicator({ instanceId: "vp", type: "VOLUME_PROFILE", params: { rows: 100, valueArea: 70 } });
  ctrl.setTimeframe("5m");
  ctrl.removeIndicator("vp");
  expect(cmd.calls.filter((call) => call.name.includes("Indicator"))).toEqual([]);
  ctrl.dispose();
});
