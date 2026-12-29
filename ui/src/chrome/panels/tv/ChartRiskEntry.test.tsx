// @vitest-environment jsdom
import { beforeEach, it, expect, vi } from "vitest";
import { act, render, fireEvent, cleanup, waitFor, screen } from "@testing-library/react";
import { makeStores } from "../../../data/registry";
import { LinkGroups } from "../../linkGroups";
import type { ChartApiFacade } from "../../../render/chart/ChartApiFacade";
import { getTvChrome } from "../../../render/chart/tvTheme";
import { initiateChartRiskEntry, type RiskEntryTemplate } from "../../exec/actionTemplate";
import type { GlobalChartRisk } from "../../exec/globalChartRisk";
import { ChartRiskEntry } from "./ChartRiskEntry";
import { ThemeProvider } from "../../ThemeProvider";
import { ToastProvider } from "../../Toast";
import type { AckMsg, Order, StopLimitRoutePreview } from "../../../wire/contract";
import type { PerpetualOpeningPreview } from "../../../gen/wsmsg";
const template: RiskEntryTemplate = { kind: "risk", id: "r", label: "Risk", mode: "Dollar", value: 100, buyCushion: { value: 0, unit: "$" }, sellCushion: { value: 0, unit: "$" } };
const mexcSymbol = "PERP.MEXC.BTC_USDT";
const autoPreset: RiskEntryTemplate = { ...template, auto: { leverage: 5 }, value: 1 };
function mount(auto = false, preset = template, chartSymbol = preset.perpetual ? mexcSymbol : "AAPL", live = false, group: "green" | null = "green") {
    const stores = makeStores();
    const venue = live ? (chartSymbol === mexcSymbol ? "mexc-live" : "alpaca-live") : "sim";
    const broker = chartSymbol === mexcSymbol ? live ? "mexc" : "mexc-sim" : live ? "alpaca" : "sim";
    stores.exec.apply({ kind: "snapshot", topic: "exec.status", payload: { masterArmed: true, global: { maxDayLoss: 0 },
        venues: [{ venue, broker, env: live ? "live" : "paper", heldStopLimitAcknowledged: live, connected: true, positionDataReady: true }] } });
    stores.exec.apply({ kind: "snapshot", topic: "exec.account", payload: { venue, buyingPower: 100000, availableCash: 100000, tsMs: Date.now() } });
    const linkGroups = new LinkGroups({ post: () => { }, onMessage: () => () => { }, close: () => { } }, () => { });
    linkGroups.focus("green", chartSymbol);
    linkGroups.focusVenue("green", venue);
    const host = document.createElement("div");
    document.body.append(host);
    host.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 500, bottom: 400, width: 500, height: 400, toJSON: () => ({}) });
    const facadeRef = { current: { setOrderCrosshair: vi.fn(), priceScaleWidth: () => 60, paneHeights: () => [400], timeToCoordinate: () => null, coordinateToPrice: (y: number) => 12 - y / 100, priceToCoordinate: (p: number) => (12 - p) * 100 } as unknown as ChartApiFacade };
    const sendCommand = vi.fn(async (name: string, args: unknown): Promise<AckMsg> => { void name; void args; return { kind: "ack", corrId: "1", status: "accepted", orderId: "E1" }; });
    const sendQuery = vi.fn(async (name?: string): Promise<StopLimitRoutePreview | PerpetualOpeningPreview> => {
        if (name === "QueryPerpetualOpening") return { long: { leverage: 5, maxContracts: 1000 }, short: { leverage: 5, maxContracts: 1000 } };
        return { route: "ENGINE_HELD", effectiveSession: "EXTENDED", phase: "RTH", deadlineMs: Date.now() + 100000, hasTrustedEligiblePrint: true, lastEligiblePrice: 9, lastEligibleTsMs: Date.now() };
    });
    const layoutRef = { current: () => {} };
    const hostRef = { current: host };
    const config = { activeVenue: venue, templates: [preset], chartRiskAutoSend: auto };
    const element = (symbol = chartSymbol, globalRisk?: GlobalChartRisk) => <ChartRiskEntry chrome={getTvChrome("light")} panelId="chart" active group={group} symbol={symbol} contextKey="1m" hostRef={hostRef} facadeRef={facadeRef} stores={stores} linkGroups={linkGroups} config={config} configLoaded globalRisk={globalRisk} activeTool="select" chooserOpenRef={{ current: false }} layoutRef={layoutRef} sendCommand={sendCommand} sendQuery={sendQuery}/>;
    const result = render(element(), { container: host, wrapper: ({ children }) => <ThemeProvider><ToastProvider>{children}</ToastProvider></ThemeProvider> });
    sendCommand.mockClear();
    return { ...result, host, sendCommand, sendQuery, facadeRef, layoutRef, stores,
      setGlobalRisk: (risk: GlobalChartRisk) => result.rerender(element(chartSymbol, risk)), changeSymbol: (symbol: string) => {
        linkGroups.focus("green", symbol);
        result.rerender(element(symbol));
    } };
}

it("keeps the captured Global Risk for an open chart entry and uses the new mode on the next entry", async () => {
    const preset: RiskEntryTemplate = { ...template, useGlobalStockRisk: true };
    const { host, sendCommand, setGlobalRisk } = mount(false, preset);
    const point = { pointerId: 1, button: 0, clientX: 100, clientY: 100 };
    const release = { ...point, clientX: 150, clientY: 300 };
    setGlobalRisk({ mode: "Dollar", values: { Dollar: 3 } });
    initiateChartRiskEntry(preset);
    fireEvent.pointerDown(host, point);
    fireEvent.pointerMove(window, release);
    fireEvent.pointerUp(window, release);
    expect(host.querySelector("[data-risk-readout]")?.textContent).toBe("Long · 1 share · Est. risk $2.00");

    setGlobalRisk({ mode: "BuyingPowerPct", values: { Dollar: 3, BuyingPowerPct: 0.06 } });
    expect(host.querySelector("[data-risk-readout]")?.textContent).toBe("Long · 1 share · Est. risk $2.00");
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry",
        expect.objectContaining({ mode: "Dollar", value: 3, maxQty: 1 })));
    await waitFor(() => expect(host.dataset.riskEntryActive).toBeUndefined());

    initiateChartRiskEntry(preset);
    fireEvent.pointerDown(host, point);
    fireEvent.pointerMove(window, release);
    fireEvent.pointerUp(window, release);
    expect(host.querySelector("[data-risk-readout]")?.textContent).toBe("Long · 30 shares · Est. risk $60.00");
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry",
        expect.objectContaining({ mode: "BuyingPowerPct", value: 0.06, maxQty: 30 })));
});
function seedMexcContract(stores: ReturnType<typeof makeStores>) {
    stores.quote.apply({ kind: "snapshot", topic: "md.quote", payload: { symbol: mexcSymbol, mark: 10, bid: 9.9, ask: 10.1, contract: {
        base: "BTC", settlement: "USDT", priceTick: "0.1", multiplier: "0.1", quantityStep: 1,
        minimum: 1, maximum: 1000, minLeverage: 1, maxLeverage: 10, takerFee: "0.001", tradingEnabled: true,
        riskTiers: [{ maxContracts: 1000, maxLeverage: 10, maintenance: 0.005, liquidationFee: 0.001 }],
    } } });
}
it.each([["sim", "BUY"], ["sim", "SHORT"], ["mexc-live", "BUY"], ["mexc-live", "SHORT"]] as const)(
  "%s submits a %s perpetual chart preset with contracts and leverage", async (venue, side) => {
    const preset: RiskEntryTemplate = { ...template, perpetual: { side, leverage: 5 }, value: 1 };
    const { host, sendCommand, sendQuery, stores } = mount(false, preset, mexcSymbol, venue === "mexc-live");
    seedMexcContract(stores);
    if (venue === "mexc-live") await waitFor(() => expect(sendQuery).toHaveBeenCalledTimes(1));
    initiateChartRiskEntry(preset);
    fireEvent.pointerDown(host, { pointerId: 1, button: 0, clientX: 100, clientY: 200 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 100, clientY: side === "BUY" ? 220 : 180 });
    fireEvent.pointerUp(window, { pointerId: 1 });
    expect(host.querySelector("[data-risk-readout]")?.textContent).toContain("contracts");
    if (venue === "mexc-live") {
        expect(host.querySelector("[data-risk-status]")?.textContent).toContain("mexc-live LIVE · eTape-held fair-price stop");
        await waitFor(() => expect(host.querySelector("[data-risk-readout]")?.textContent).toContain("45 contracts"));
    }
    fireEvent.keyDown(window, { key: "Enter" });
    expect(sendCommand).toHaveBeenCalledWith("SubmitPerpetualRiskEntry", expect.objectContaining({
        venue, symbol: mexcSymbol, side, trigger: 10, stop: side === "BUY" ? 9.8 : 10.2, leverage: 5, maxQty: 45,
    }));
    expect(sendQuery).toHaveBeenCalledTimes(venue === "mexc-live" ? 1 : 0);
});

it.each(["BUY", "SHORT"] as const)("uses the MEXC isolated terms for a live %s", async side => {
    const preset: RiskEntryTemplate = { ...template, auto: { leverageCap: 8 }, value: 1 };
    const { host, stores, sendCommand, sendQuery } = mount(false, preset, mexcSymbol, true);
    seedMexcContract(stores);
    sendQuery.mockResolvedValue({ long: { leverage: 5, maxContracts: 7 }, short: { leverage: 4, maxContracts: 9 } });
    initiateChartRiskEntry(preset);
    fireEvent.pointerDown(host, { pointerId: 1, button: 0, clientX: 100, clientY: 200 });
    const release = { pointerId: 1, clientX: 130, clientY: side === "BUY" ? 220 : 180 };
    fireEvent.pointerMove(window, release);
    fireEvent.pointerUp(window, release);
    const [qty, leverage] = side === "BUY" ? [7, 5] : [9, 4];
    await waitFor(() => expect(host.querySelector("[data-risk-readout]")?.textContent).toContain(`${qty} contracts`));
    expect(host.querySelector("[data-risk-readout]")?.textContent).toContain(`${leverage}× Auto`);
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitPerpetualRiskEntry",
        expect.objectContaining({ side, leverage, maxQty: qty, autoLeverage: true })));
});

it("blocks live Auto entry when MEXC leverage exceeds the preset cap", async () => {
    const preset: RiskEntryTemplate = { ...template, auto: { leverageCap: 3 }, value: 1 };
    const { host, stores, sendCommand } = mount(true, preset, mexcSymbol, true);
    seedMexcContract(stores);
    initiateChartRiskEntry(preset);
    fireEvent.pointerDown(host, { pointerId: 1, button: 0, clientX: 100, clientY: 200 });
    const release = { pointerId: 1, clientX: 130, clientY: 220 };
    fireEvent.pointerMove(window, release);
    fireEvent.pointerUp(window, release);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toContain("5×, above this preset’s 3× Auto cap"));
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitPerpetualRiskEntry", expect.anything());
});
it.each([[10, 4, 45, "11.25"], [3, 3, 35, "11.67"]])(
    "previews and submits Auto leverage with a %i× cap", async (leverageCap, leverage, maxQty, margin) => {
        const preset: RiskEntryTemplate = { ...template, auto: { leverageCap }, value: 1 };
        const { host, stores, sendCommand } = mount(false, preset, mexcSymbol);
        seedMexcContract(stores);
        stores.exec.apply({ kind: "snapshot", topic: "exec.account", payload: { venue: "sim", availableCash: 12, tsMs: Date.now() } });
        initiateChartRiskEntry(preset);
        fireEvent.pointerDown(host, { pointerId: 1, button: 0, clientX: 100, clientY: 200 });
        fireEvent.pointerMove(window, { pointerId: 1, clientX: 130, clientY: 220 });
        fireEvent.pointerUp(window, { pointerId: 1, clientX: 130, clientY: 220 });
        expect(host.querySelector("[data-risk-readout]")?.textContent).toContain(`${maxQty} contracts`);
        expect(host.querySelector("[data-risk-readout]")?.textContent).toContain(`${leverage}× Auto\nEst. initial margin ${margin} USDT`);
        fireEvent.keyDown(window, { key: "Enter" });
        await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitPerpetualRiskEntry", expect.objectContaining({
            symbol: mexcSymbol, side: "BUY", trigger: 10, stop: 9.8, autoLeverage: true, leverage, maxQty,
        })));
    },
);
let frames: Map<number, FrameRequestCallback>;
function flushFrames() {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(cb => cb(0));
}

it("previews both sides on the perpetual chart and locks the short side after the second click", async () => {
    const { host, stores, sendCommand } = mount(false, autoPreset, mexcSymbol);
    seedMexcContract(stores);
    initiateChartRiskEntry(autoPreset);
    fireEvent.pointerDown(host, { pointerId: 1, button: 0, clientX: 100, clientY: 200 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 200 });
    const readout = host.querySelector("[data-risk-readout]");
    fireEvent.pointerMove(window, { clientX: 100, clientY: 220 });
    flushFrames();
    expect(readout?.textContent).toContain("Long · 45 contracts");
    fireEvent.pointerMove(window, { clientX: 100, clientY: 180 });
    flushFrames();
    expect(readout?.textContent).toContain("Short · 45 contracts");
    fireEvent.pointerDown(host, { pointerId: 2, button: 0, clientX: 100, clientY: 180 });
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 100, clientY: 180 });
    const cover = screen.getByRole("button", { name: /COVER trigger/ });
    for (let i = 0; i < 3; i++) fireEvent.keyDown(cover, { key: "ArrowDown" });
    expect(readout?.textContent).toContain("Short");
    expect(host.querySelector("[data-risk-status]")?.textContent).toContain("Choose a stop above the short entry.");
    fireEvent.keyDown(window, { key: "Enter" });
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitPerpetualRiskEntry", expect.anything());
    for (let i = 0; i < 3; i++) fireEvent.keyDown(cover, { key: "ArrowUp" });
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitPerpetualRiskEntry", expect.objectContaining({
        symbol: mexcSymbol, side: "SHORT", trigger: 10, stop: 10.2, leverage: 5, maxQty: 45,
    })));
});

it("auto-sends only after an in-chart release at a different contract tick", async () => {
    const { host, stores, sendCommand } = mount(true, autoPreset, mexcSymbol);
    seedMexcContract(stores);
    for (const release of [{ clientX: 140, clientY: 202 }, { clientX: 490, clientY: 220 }]) {
        initiateChartRiskEntry(autoPreset);
        fireEvent.pointerDown(host, { pointerId: 1, button: 0, clientX: 100, clientY: 200 });
        fireEvent.pointerMove(window, { pointerId: 1, clientX: 140, clientY: 180 });
        fireEvent.pointerUp(window, { pointerId: 1, ...release });
        fireEvent.keyDown(window, { key: "Enter" });
        expect(sendCommand).not.toHaveBeenCalledWith("SubmitPerpetualRiskEntry", expect.anything());
    }
    fireEvent.keyDown(window, { key: "Escape" });
    initiateChartRiskEntry(autoPreset);
    fireEvent.pointerDown(host, { pointerId: 1, button: 0, clientX: 100, clientY: 200 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 140, clientY: 220 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 140, clientY: 220 });
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitPerpetualRiskEntry", expect.objectContaining({
        symbol: mexcSymbol, side: "BUY", trigger: 10, stop: 9.8, leverage: 5, maxQty: 45,
    })));
});

it.each([false, true])("auto-sends the stock short with live venue %s", async live => {
    const { host, sendCommand } = mount(true, autoPreset, "AAPL", live);
    initiateChartRiskEntry(autoPreset);
    fireEvent.pointerDown(host, { pointerId: 1, button: 0, clientX: 100, clientY: 200 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 100, clientY: 180 });
    flushFrames();
    expect(host.querySelector("[data-risk-readout]")?.textContent).toBe("Short · 5 shares · Est. risk $1.00");
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 180 });
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry", expect.objectContaining({
        symbol: "AAPL", venue: live ? "alpaca-live" : "sim", side: "SHORT", buyStop: 10, sellStop: 10.2, maxQty: 5,
    })));
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitPerpetualRiskEntry", expect.anything());
});

it("blocks an Auto entry on an unsupported perpetual chart", () => {
    const { sendQuery } = mount(false, autoPreset, "PERP.BINANCE.BTCUSDT");
    act(() => { initiateChartRiskEntry(autoPreset); });
    expect(screen.getByRole("alert").textContent).toContain("Select a MEXC or BingX Chart Risk Entry venue");
    expect(screen.getByTestId("chart-risk-entry").style.display).toBe("none");
    expect(sendQuery).not.toHaveBeenCalled();
});
function placeRiskPair(host: HTMLElement, gesture: "drag" | "click" = "drag") {
    fireEvent.pointerDown(host, { pointerId: 1, button: 0, clientX: 100, clientY: 200 });
    if (gesture === "click") {
        fireEvent.pointerUp(window, { pointerId: 1 });
        fireEvent.pointerDown(host, { pointerId: 2, button: 0, clientX: 100, clientY: 220 });
        fireEvent.pointerUp(window, { pointerId: 2 });
    } else {
        fireEvent.pointerMove(window, { pointerId: 1, clientX: 100, clientY: 220 });
        fireEvent.pointerUp(window, { pointerId: 1 });
    }
}

function protectedPosition(stores: ReturnType<typeof makeStores>, price = 9.5, side: "BUY" | "SHORT" = "BUY") {
    const entry: Order = { venue: "sim", id: "original", symbol: "AAPL", side, type: "STOP_LIMIT", tif: "DAY", session: "EXTENDED",
        qty: 100, executedQty: 100, leavesQty: 0, avgFillPrice: 10, limitPrice: 10, stopPrice: 10, status: "FILLED", rejectReason: "", replacesId: "", createdMs: 1, updatedMs: 1,
        held: { phase: "WORKING", childClientId: "original", deadlineMs: Date.now() + 100000 },
        riskEntry: { stopId: "shared", budget: 50, mode: "Dollar", buyCushion: { value: 0, unit: "$" }, sellCushion: { value: .05, unit: "$" } } };
    const stop: Order = { venue: "sim", id: "shared", symbol: "AAPL", side: side === "BUY" ? "SELL" : "COVER", type: "STOP_LIMIT", tif: "DAY", session: "EXTENDED",
        qty: 100, executedQty: 0, leavesQty: 100, avgFillPrice: 0, limitPrice: price + (side === "BUY" ? -.05 : .05), stopPrice: price, status: "SUBMITTED", rejectReason: "", replacesId: "", createdMs: 2, updatedMs: 2,
        held: { phase: "ARMED", deadlineMs: Date.now() + 100000 }, riskEntryId: entry.id };
    stores.exec.apply({ kind: "snapshot", topic: "exec.positions", payload: [{ venue: "sim", symbol: "AAPL", qty: side === "BUY" ? 100 : -100, avgPrice: 10 }] });
    stores.exec.apply({ kind: "snapshot", topic: "exec.orders", payload: [entry, stop] });
    return { entry, stop };
}

it.each([["drag", 9.5], ["click", 9.8]] as const)("adds with the %s gesture, inherited protection and a combined-position preview", async (gesture, sharedStop) => {
    const preset: RiskEntryTemplate = { ...template, sellCushion: { value: 1, unit: "$" }, protection: { mode: "PRICE", value: .3,
        sessions: { pre: true, rth: true, post: true }, pricing: "CUSHION", cushion: { value: 1, unit: "$" }, offset: { value: 0, unit: "$" }, buffer: { value: 0, unit: "$" } } };
    const { host, stores, sendCommand } = mount(false, preset);
    protectedPosition(stores, sharedStop);
    initiateChartRiskEntry(preset);
    placeRiskPair(host, gesture);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe(""));
    const summary = "Long +400 shares · Est. risk $100.00\n500 total if filled";
    expect(host.querySelector("[data-risk-readout]")?.textContent).toBe(sharedStop === 9.8
        ? summary : summary + " · Stop 9.500 → 9.800 on first fill");
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry", expect.objectContaining({ sharedEntryId: "original", buyStop: 10, sellStop: 9.8, maxQty: 400, sellCushion: { value: .05, unit: "$" } })));
    const submitted = sendCommand.mock.calls.find(([name]) => name === "SubmitRiskEntry")?.[1];
    expect(submitted).not.toHaveProperty("protection");
});

it("rejects lowering the shared stop, including a stop raised while drafting", async () => {
    const { host, stores, sendCommand } = mount();
    const { stop } = protectedPosition(stores);
    initiateChartRiskEntry(template);
    placeRiskPair(host);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe(""));
    stores.exec.apply({ kind: "delta", topic: "exec.orders", payload: { ...stop, stopPrice: 9.9, limitPrice: 9.85 } });
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toContain("keep or raise"));
    expect(host.querySelector("[data-risk-readout]")?.textContent).not.toContain("on first fill");
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("keep or raise"));
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry", expect.anything());
});

it("blocks a second pending add even while its cancellation is unresolved", async () => {
    const { host, stores, sendCommand } = mount();
    const { entry } = protectedPosition(stores);
    stores.exec.apply({ kind: "delta", topic: "exec.orders", payload: { ...entry, id: "pending", status: "PARTIALLY_FILLED", qty: 50, executedQty: 10, leavesQty: 40,
        held: { phase: "CANCEL_REQUESTED", cancelRequested: true, deadlineMs: Date.now() + 100000 }, riskEntry: { ...entry.riskEntry!, sharedEntryId: entry.id } } });
    initiateChartRiskEntry(template);
    placeRiskPair(host);
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("one pending"));
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry", expect.anything());
});

it("does not retarget a draft to a replacement protection owner", async () => {
    const { host, stores, sendCommand } = mount();
    const { entry, stop } = protectedPosition(stores);
    initiateChartRiskEntry(template);
    placeRiskPair(host);
    stores.exec.apply({ kind: "snapshot", topic: "exec.orders", payload: [{ ...entry, id: "replacement" }, { ...stop, riskEntryId: "replacement" }] });
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Shared protection changed"));
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry", expect.anything());
});

it("submits trailing protection while retaining both chart prices and reviewed sizing",async()=>{
  const preset:RiskEntryTemplate={...template,protection:{mode:"PRICE",value:.3,sessions:{pre:true,rth:true,post:true},pricing:"CUSHION",cushion:template.sellCushion,offset:{value:0,unit:"$"},buffer:{value:0,unit:"$"}}};
  const {host,sendCommand}=mount(true,preset);
  initiateChartRiskEntry(preset);
  await waitFor(()=>expect(host.querySelector("[data-risk-status]")).not.toBeNull());
  placeRiskPair(host);
  await waitFor(()=>expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry",expect.objectContaining({buyStop:10,sellStop:9.8,maxQty:500,protection:expect.objectContaining({mode:"PRICE",value:.3})})));
});
beforeEach(() => {
    cleanup();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    frames = new Map();
    let frameId = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(++frameId, cb); return frameId; });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
it("arms the last displayed forming-candle setup with one click", async () => {
    const preset: RiskEntryTemplate = { ...template, value: 44, candle: { side: "BUY" } };
    const { host, facadeRef, layoutRef, sendCommand } = mount(false, preset);
    let high = 10.19;
    facadeRef.current.candleAt = (x: number) => x === 100 ? { time: 1, high, low: 10 } : null;
    initiateChartRiskEntry(preset);
    const point = { pointerId: 1, button: 0, clientX: 100, clientY: 200 };
    fireEvent.pointerMove(host, point);
    flushFrames();
    await waitFor(() => expect(host.querySelector("[data-risk-detail]")?.textContent).toContain("Entry 10.200"));
    high = 10.20;
    layoutRef.current();
    expect(host.querySelector("[data-risk-detail]")?.textContent).toContain("200 shares");
    expect(host.querySelector("[data-risk-detail]")?.textContent).toContain("Entry 10.210");
    high = 10.25;
    fireEvent.pointerDown(host, point);
    fireEvent.pointerUp(host, point);
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry", expect.objectContaining({
        buyStop: 10.21, sellStop: 9.99, maxQty: 200,
    })));
});
it("uses independent short offsets across one dollar and arms only the reviewed candle", async () => {
    const preset: RiskEntryTemplate = { ...template, value: 20, candle: { side: "SHORT", entryTicks: 2, protectionTicks: 2 } };
    const { host, facadeRef, sendCommand, sendQuery } = mount(false, preset);
    sendQuery.mockResolvedValue({ ...await sendQuery(), lastEligiblePrice: 0.9998, lastEligibleTsMs: Date.now() } as StopLimitRoutePreview);
    facadeRef.current.candleAt = x => x === 100 ? { time: 1, high: 1.002, low: 1 } : null;
    initiateChartRiskEntry(preset);
    const point = { pointerId: 1, button: 0, clientX: 100, clientY: 200 };
    fireEvent.pointerMove(host, point);
    flushFrames();
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toContain("SHORT WILL TRIGGER NOW"));
    expect(host.querySelector("[data-risk-detail]")?.textContent).toBe("SHORT · Stop 1.020 · 990 shares · Est. loss $20.00 · Entry 0.9998");
    const blank = { ...point, clientX: 110 };
    fireEvent.pointerDown(host, blank);
    fireEvent.pointerUp(host, blank);
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry", expect.anything());
    fireEvent.pointerDown(host, point);
    fireEvent.pointerUp(host, point);
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry", expect.objectContaining({
        side: "SHORT", buyStop: 0.9998, sellStop: 1.02, maxQty: 990,
    })));
});
it("cancels a candle setup when right-clicking during a left press", async () => {
    const preset: RiskEntryTemplate = { ...template, candle: { side: "BUY" } };
    const { host, facadeRef, sendCommand } = mount(false, preset);
    facadeRef.current.candleAt = () => ({ time: 1, high: 10.2, low: 10 });
    initiateChartRiskEntry(preset);
    const point = { pointerId: 1, button: 0, clientX: 100, clientY: 200 };
    fireEvent.pointerMove(host, point);
    flushFrames();
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe(""));
    fireEvent.pointerDown(host, { ...point, buttons: 1 });
    fireEvent.pointerMove(host, { ...point, button: 2, buttons: 3 });
    fireEvent.pointerUp(host, point);
    expect(screen.getByTestId("chart-risk-entry").style.display).toBe("none");
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry", expect.anything());
});
it("requires a U.S. stock chart for a candle preset", () => {
    const preset: RiskEntryTemplate = { ...template, candle: { side: "BUY" } };
    const { sendQuery } = mount(false, preset, "HK.00700");
    act(() => { initiateChartRiskEntry(preset); });
    expect(screen.getByRole("alert").textContent).toContain("Candle presets require a U.S. stock chart");
    expect(sendQuery).not.toHaveBeenCalled();
});
it("asks for a Link Group on a pinned candle chart", () => {
    const preset: RiskEntryTemplate = { ...template, candle: { side: "BUY" } };
    const { sendQuery } = mount(false, preset, "AAPL", false, null);
    act(() => { initiateChartRiskEntry(preset); });
    expect(screen.getByRole("alert").textContent).toContain("Choose a Link Group and stock Execution Venue");
    expect(sendQuery).not.toHaveBeenCalled();
});
it.each([["BUY", 9.5, 10.01, 9.99], ["SHORT", 10.5, 9.99, 10.01]] as const)(
    "adds to a protected %s from a flat candle using the shared stop's cushion", async (side, previousStop, entry, stop) => {
        const preset: RiskEntryTemplate = { ...template, candle: { side }, sellCushion: { value: 1, unit: "$" } };
        const { host, stores, facadeRef, sendCommand } = mount(false, preset);
        protectedPosition(stores, previousStop, side);
        facadeRef.current.candleAt = () => ({ time: 1, high: 10, low: 10 });
        initiateChartRiskEntry(preset);
        const point = { pointerId: 1, button: 0, clientX: 100, clientY: 200 };
        fireEvent.pointerMove(host, point);
        flushFrames();
        await waitFor(() => {
            const detail = host.querySelector("[data-risk-detail]")?.textContent;
            expect(detail).toContain(`Stop ${stop.toFixed(2)}`);
            expect(detail).toContain(`Entry ${entry.toFixed(2)}`);
        });
        await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).not.toContain("Checking engine trigger source"));
        fireEvent.pointerDown(host, point);
        fireEvent.pointerUp(host, point);
        await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry", expect.objectContaining({
            sharedEntryId: "original", buyStop: entry, sellStop: stop, maxQty: 1428,
            sellCushion: { value: .05, unit: "$" }, ...(side === "SHORT" ? { side } : {}),
        })));
    },
);
it.each(["BUY", "SHORT"] as const)("shows the fixed Immediate %s side before selecting a stop", direction => {
    const preset: RiskEntryTemplate = { ...template, immediate: { direction, selection: "price", cancelAfterMs: 2000 } };
    const { host } = mount(false, preset);
    initiateChartRiskEntry(preset);
    expect(host.querySelector("[data-risk-detail]")?.textContent).toBe(direction);
    expect(host.querySelector("[data-risk-status]")?.textContent).toContain("Waiting for fresh bid, ask and eligible trade.");
});
it.each(["manual", "drag", "click"] as const)("toasts a closed-session failure once per %s attempt and keeps prices", async mode => {
    const { host, sendCommand, sendQuery, layoutRef } = mount(mode !== "manual");
    const reason = "risk entry is unavailable outside PRE/RTH/POST";
    sendQuery.mockResolvedValue({ ...await sendQuery(), reason });
    sendQuery.mockClear();
    initiateChartRiskEntry(template);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toContain(reason));
    expect(screen.queryByRole("alert")).toBeNull();
    placeRiskPair(host, mode === "click" ? "click" : "drag");
    if (mode === "manual") {
        expect(screen.queryByRole("alert")).toBeNull();
        fireEvent.keyDown(window, { key: "Enter" });
    }
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(1));
    expect(screen.getByRole("alert").textContent).toBe(`AAPL (sim) Chart Risk Entry not sent: ${reason}`);
    expect(host.querySelector("[data-risk-price='buy']")?.textContent).toBe("10.000");
    expect(host.querySelector("[data-risk-price='sell']")?.textContent).toBe("9.800");
    layoutRef.current(); flushFrames();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry", expect.anything());
    sendQuery.mockResolvedValue({ ...await sendQuery(), reason: "" });
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("chart-risk-entry").style.display).toBe("none"));
    expect(screen.getAllByRole("alert")).toHaveLength(2);
});
it.each(["query", "blocked", "fallback", "ambiguous", "throw"])("reports %s submission feedback without retrying unknown orders", async outcome => {
    const { host, sendCommand, sendQuery } = mount(true);
    initiateChartRiskEntry(template);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe(""));
    if (outcome === "query") sendQuery.mockRejectedValueOnce(new Error("offline"));
    else if (outcome === "throw") sendCommand.mockRejectedValueOnce(new Error("disconnected"));
    else sendCommand.mockResolvedValueOnce({ kind: "ack", corrId: "1", status: "blocked", reason: outcome === "blocked" ? "Insufficient funds" : "", ambiguous: outcome === "ambiguous" });
    placeRiskPair(host);
    const expected = outcome === "query" ? "not sent: Engine preview unavailable." : outcome === "blocked" ? "rejected: Insufficient funds"
        : outcome === "fallback" ? "rejected: Pair rejected." : `status unknown. Verify Orders; do not resubmit.${outcome === "throw" ? " disconnected" : ""}`;
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(`AAPL (sim) Chart Risk Entry ${expected}`));
    if (outcome === "ambiguous" || outcome === "throw") {
        fireEvent.keyDown(window, { key: "Enter" });
        expect(sendCommand.mock.calls.filter(([name]) => name === "SubmitRiskEntry")).toHaveLength(1);
        expect(screen.getAllByRole("alert")).toHaveLength(1);
    }
});
it.each(["blocked", "ambiguous", "throw", "query"])("reports a late %s result without changing a replacement draft", async outcome => {
    const { host, sendCommand, sendQuery, changeSymbol } = mount(true);
    initiateChartRiskEntry(template);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe(""));
    let finish!: () => void;
    if (outcome === "query") {
        sendQuery.mockReturnValueOnce(new Promise((_resolve, reject) => { finish = () => reject(new Error("offline")); }));
    } else {
        sendCommand.mockReturnValueOnce(new Promise((resolve, reject) => { finish = () => {
            if (outcome === "throw") reject(new Error("offline"));
            else resolve({ kind: "ack", corrId: "1", status: "blocked", reason: "Venue rejected", ambiguous: outcome === "ambiguous" });
        }; }));
    }
    placeRiskPair(host);
    await waitFor(() => expect(finish).toBeDefined());
    changeSymbol("MSFT");
    initiateChartRiskEntry(template);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe(""));
    finish();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("AAPL (sim) Chart Risk Entry"));
    expect(host.querySelector("[data-risk-detail]")?.textContent).toContain("Click BUY");
    expect(host.querySelector("[data-risk-status]")?.textContent).toBe("");
    expect(sendCommand.mock.calls.filter(([name]) => name === "SubmitRiskEntry")).toHaveLength(outcome === "query" ? 0 : 1);
});
it("keeps a nearby colored preview at the actual price instead of shifting around a selected pill", async () => {
    const {host} = mount();
    initiateChartRiskEntry(template);
    fireEvent.pointerDown(host, {pointerId:1,button:0,clientX:100,clientY:200});
    fireEvent.pointerUp(window, {pointerId:1});
    fireEvent.pointerMove(host, {pointerId:1,clientX:100,clientY:209});
    flushFrames();
    expect(host.querySelector<HTMLElement>("[data-risk-preview-price]")?.style.top).toBe("209px");
    await waitFor(() => expect(host.querySelector("[data-order-pill-visual='buy']")?.textContent).toBe("10.000×"));
});
it("shows a plain preview price, retains selected pills, and edits the first BUY without completing or sending", async () => {
    const {host,sendCommand,facadeRef} = mount(true);
    fireEvent.pointerMove(host,{pointerId:1,clientX:100,clientY:200});
    initiateChartRiskEntry(template);
    expect(facadeRef.current.setOrderCrosshair).toHaveBeenLastCalledWith(getTvChrome("light").up,expect.any(MouseEvent));
    expect(host.querySelector("[data-risk-preview-price]")?.textContent).toBe("10.000");
    expect(host.querySelector<HTMLElement>("[data-risk-chip='buy']")?.style.display).toBe("none");
    fireEvent.pointerDown(host,{pointerId:1,button:0,clientX:100,clientY:200});
    fireEvent.pointerUp(window,{pointerId:1});
    fireEvent.pointerMove(host,{pointerId:1,clientX:100,clientY:220});
    flushFrames();
    expect(facadeRef.current.setOrderCrosshair).toHaveBeenLastCalledWith(getTvChrome("light").down,expect.any(MouseEvent));
    expect(host.querySelector<HTMLElement>("[data-risk-sell]")?.style.display).toBe("block");
    expect(parseFloat(host.querySelector<HTMLElement>("[data-risk-sell]")!.style.top)).toBeCloseTo(220);
    expect(host.querySelector("[data-risk-preview-price]")?.textContent).toBe("9.800");
    expect(host.querySelector("[data-risk-preview-price] button")).toBeNull();
    expect(host.querySelector<HTMLElement>("[data-risk-chip='buy']")?.style.display).toBe("flex");
    expect(host.querySelector<HTMLElement>("[data-risk-chip='sell']")?.style.display).toBe("none");
    fireEvent.pointerDown(host,{pointerId:2,button:0,clientX:100,clientY:200});
    fireEvent.pointerMove(window,{pointerId:2,clientX:100,clientY:190});
    fireEvent.pointerUp(window,{pointerId:2});
    expect(host.querySelector("[data-risk-price='buy']")?.textContent).toBe("10.100");
    expect(host.querySelector<HTMLElement>("[data-risk-chip='sell']")?.style.display).toBe("none");
    expect(facadeRef.current.setOrderCrosshair).toHaveBeenLastCalledWith(null);
    fireEvent.keyDown(window,{key:"Enter"});
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry",expect.anything());
    fireEvent.keyDown(window,{key:"Escape"});
    expect(facadeRef.current.setOrderCrosshair).toHaveBeenLastCalledWith(null);
});
it("promotes only the edited draft pill and clears its graphics on context change and disposal", async () => {
    const {host,changeSymbol,unmount} = mount();
    initiateChartRiskEntry(template);
    placeRiskPair(host);
    await waitFor(() => expect(host.querySelectorAll("[data-order-pill-visual]")).toHaveLength(2));
    const buy = host.querySelector("[data-risk-price='buy']")!;
    fireEvent.pointerDown(buy,{pointerId:2,button:0,clientX:480,clientY:200});
    fireEvent.pointerMove(window,{pointerId:2,clientX:480,clientY:190});
    flushFrames();
    expect(buy.textContent).toBe("10.100");
    expect(host.querySelector("[data-order-pill-visual='buy']")?.textContent).toBe("10.100×");
    expect(host.querySelector<HTMLElement>("[data-order-pill-visual='buy']")?.style.zIndex).toBe("11");
    expect(host.querySelector<HTMLElement>("[data-order-pill-visual='sell']")?.style.zIndex).toBe("1");
    fireEvent.pointerUp(window,{pointerId:2});
    expect(host.querySelector<HTMLElement>("[data-order-pill-visual='buy']")?.style.zIndex).toBe("1");
    changeSymbol("MSFT");
    expect([...host.querySelectorAll<HTMLElement>("[data-order-pill-visual]")].every(el => el.style.display === "none")).toBe(true);
    unmount();
    expect(host.querySelector("[data-order-pill-layer]")).toBeNull();
});
it("moves the SELL line and plain price during a captured initial drag, then restores placed controls on release", () => {
    const {host,facadeRef,sendCommand} = mount();
    initiateChartRiskEntry(template);
    fireEvent.pointerDown(host,{pointerId:1,button:0,clientX:100,clientY:200});
    for (const [y,price] of [[220,"9.800"],[230,"9.700"]] as const) {
        fireEvent.pointerMove(window,{pointerId:1,clientX:200,clientY:y}); flushFrames();
        expect(parseFloat(host.querySelector<HTMLElement>("[data-risk-sell]")!.style.top)).toBeCloseTo(y);
        expect(host.querySelector("[data-risk-preview-price]")?.textContent).toBe(price);
        expect(host.querySelector<HTMLElement>("[data-risk-chip='sell']")?.style.display).toBe("none");
        expect(facadeRef.current.setOrderCrosshair).toHaveBeenLastCalledWith(getTvChrome("light").down,expect.objectContaining({clientY:y}));
    }
    fireEvent.pointerMove(window,{pointerId:1,clientX:450,clientY:230}); flushFrames();
    expect(host.querySelector<HTMLElement>("[data-risk-preview-price]")?.style.display).toBe("none");
    expect(host.querySelector<HTMLElement>("[data-risk-sell]")?.style.display).toBe("none");
    expect(host.querySelector<HTMLElement>("[data-risk-chip='buy']")?.style.display).toBe("flex");
    fireEvent.pointerMove(window,{pointerId:1,clientX:200,clientY:230}); flushFrames();
    fireEvent.pointerUp(window,{pointerId:1});
    expect(host.querySelector<HTMLElement>("[data-risk-preview-price]")?.style.display).toBe("none");
    expect(host.querySelector<HTMLElement>("[data-risk-chip='sell']")?.style.display).toBe("flex");
    expect(facadeRef.current.setOrderCrosshair).toHaveBeenLastCalledWith(null);
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry",expect.anything());
});
it("previews two clicks and sends one risk-sized pair on Enter", async () => {
    const { host, sendCommand } = mount();
    expect(initiateChartRiskEntry(template)).toBe(true);
    fireEvent.pointerDown(host, { pointerId: 1, button: 0, clientX: 100, clientY: 200 });
    fireEvent.pointerUp(window, { pointerId: 1, button: 0, clientX: 100, clientY: 200 });
    fireEvent.pointerDown(host, { pointerId: 2, button: 0, clientX: 100, clientY: 220 });
    fireEvent.pointerUp(window, { pointerId: 2, button: 0, clientX: 100, clientY: 220 });
    const buy = host.querySelector<HTMLButtonElement>("[data-risk-price='buy']")!;
    await waitFor(() => expect(buy.title).toContain("500 planned shares"));
    expect(buy.textContent).toBe("10.000");
    expect(host.querySelector("[data-risk-price='sell']")?.textContent).toBe("9.800");
    expect(buy.title).toContain("Enter send · Esc cancel");
    expect(buy.title).not.toContain("$100.00");
    expect(host.querySelector("[data-risk-detail]")?.textContent).toBe("");
    expect(screen.getByTestId("chart-risk-entry").textContent).not.toContain("notional");
    expect(host.querySelector("[data-risk-readout]")?.textContent).toBe("Long · 500 shares · Est. risk $100.00");
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry", expect.anything());
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry", expect.objectContaining({ buyStop: 10, sellStop: 9.8, maxQty: 500, value: 100, mode: "Dollar" })));
    fireEvent.keyDown(window, { key: "Enter" });
    expect(sendCommand.mock.calls.filter(([name]) => name === "SubmitRiskEntry")).toHaveLength(1);
});
it("keeps sub-dollar precision and semantic sides on selected draft pills", async () => {
    const {host,facadeRef} = mount();
    facadeRef.current.coordinateToPrice = (y: number) => 1.05 - y / 1000;
    facadeRef.current.priceToCoordinate = (price: number) => (1.05 - price) * 1000;
    initiateChartRiskEntry(template);
    placeRiskPair(host);
    for (const [side,price] of [["buy","0.8500"],["sell","0.8300"]] as const) {
        const button = host.querySelector<HTMLButtonElement>(`[data-risk-price='${side}']`)!;
        expect(button.textContent).toBe(price);
        expect(button.getAttribute("aria-label")).toContain(side === "buy" ? "Buy" : "Sell");
        expect(button.title).toContain(`${side.toUpperCase()} STOP-LIMIT`);
        await waitFor(() => expect(host.querySelector(`[data-order-pill-visual='${side}']`)?.textContent).toBe(`${price}×`));
    }
});
it("updates the provisional arrow and sizing on successive mouse frames, hides outside the pane, and relayouts without a mouse move", () => {
    const {host,sendCommand,facadeRef,layoutRef} = mount();
    initiateChartRiskEntry(template);
    fireEvent.pointerDown(host,{pointerId:1,button:0,clientX:100,clientY:200});
    fireEvent.pointerUp(window,{pointerId:1});
    const arrow = host.querySelector<SVGSVGElement>("[data-risk-arrow]")!;
    const readout = host.querySelector<HTMLElement>("[data-risk-readout]")!;
    for (const [x,y,text] of [[200,220,"Long · 500 shares · Est. risk $100.00"], [300,230,"Long · 333 shares · Est. risk $99.90"]] as const) {
        fireEvent.pointerMove(host,{pointerId:1,clientX:x,clientY:y});
        flushFrames();
        expect(readout.textContent).toBe(text);
        const path = arrow.querySelector("path")!.getAttribute("d")!.split(" ");
        expect(Number(path[1])).toBe((100+x)/2);
        expect(Number(path[2])).toBeCloseTo(200);
        expect(Number(path[4])).toBeCloseTo(y);
    }
    fireEvent.pointerMove(window,{pointerId:1,clientX:450,clientY:230});
    flushFrames();
    expect(arrow.style.display).toBe("none");
    expect(readout.style.display).toBe("none");
    fireEvent.pointerMove(host,{pointerId:1,clientX:300,clientY:230});
    flushFrames();
    expect(arrow.style.display).toBe("block");
    facadeRef.current.priceToCoordinate = p => (12-p)*100 + 10;
    layoutRef.current();
    const path = arrow.querySelector("path")!.getAttribute("d")!.split(" ");
    expect(Number(path[1])).toBe(200);
    expect(Number(path[2])).toBeCloseTo(210);
    expect(Number(path[4])).toBeCloseTo(240);
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry", expect.anything());
    fireEvent.keyDown(window,{key:"Escape"});
    expect(screen.getByTestId("chart-risk-entry").style.display).toBe("none");
});
it("uses cushions and funding caps, preserves the completed quantity cap, and sends the displayed quantity", async () => {
    const preset: RiskEntryTemplate = {...template, mode:"CashPct",value:10,buyCushion:{value:0.1,unit:"$"},sellCushion:{value:1,unit:"%"}};
    const {host,stores,sendCommand,layoutRef} = mount(false,preset);
    const account = (cash: number, tsMs = Date.now()) => stores.exec.apply({kind:"snapshot",topic:"exec.account",payload:{venue:"sim",availableCash:cash,buyingPower:cash,tsMs}});
    account(1000);
    initiateChartRiskEntry(preset);
    fireEvent.pointerDown(host,{pointerId:1,button:0,clientX:100,clientY:200});
    fireEvent.pointerUp(window,{pointerId:1});
    fireEvent.pointerMove(host,{pointerId:1,clientX:200,clientY:220});
    flushFrames();
    const readout = host.querySelector<HTMLElement>("[data-risk-readout]")!;
    expect(readout.textContent).toBe("Long · 99 shares · Est. risk $39.60");
    fireEvent.pointerDown(host,{pointerId:2,button:0,clientX:200,clientY:220});
    fireEvent.pointerUp(window,{pointerId:2});
    account(2000); flushFrames();
    expect(readout.textContent).toBe("Long · 99 shares · Est. risk $39.60");
    account(500); flushFrames();
    expect(readout.textContent).toBe("Long · 49 shares · Est. risk $19.60");
    account(2000,Date.now()-31000); layoutRef.current();
    expect(readout.textContent).toBe("");
    expect(host.querySelector("[data-risk-status]")?.textContent).toContain("Fresh account data required");
    account(2000); flushFrames();
    fireEvent.keyDown(window,{key:"Enter"});
    await waitFor(()=>expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry",expect.objectContaining({maxQty:99})));
});
it("previews and submits regular-hours market triggers from the preset", async () => {
    const preset: RiskEntryTemplate = { ...template, marketOnTriggerRth: true, buyCushion: {unit:"$", value:0, bookLevel:10} };
    const {host, sendCommand} = mount(false, preset);
    initiateChartRiskEntry(preset);
    fireEvent.pointerDown(host, {pointerId:1, button:0, clientX:100, clientY:200});
    fireEvent.pointerUp(window, {pointerId:1});
    fireEvent.pointerDown(host, {pointerId:2, button:0, clientX:200, clientY:220});
    fireEvent.pointerUp(window, {pointerId:2});
    flushFrames();
    expect(host.querySelector("[data-risk-readout]")?.textContent).toBe("Long · 500 shares · Est. risk $100.00 · RTH market");
    const entry = screen.getByRole("button", { name: /Buy trigger/ });
    expect(entry.getAttribute("aria-description")).toContain("Book level 10 outside regular hours");
    expect(entry.title).toContain("Slippage can exceed the estimate");
    expect(screen.getByRole("button", { name: /Sell trigger/ }).title).toContain("Stop-limit outside regular hours");
    fireEvent.keyDown(window, {key:"Enter"});
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry", expect.objectContaining({
        marketOnTriggerRth: true, buyStop: 10, sellStop: 9.8,
    })));
});
it("previews rounded stop-distance cushions and sends the recipe with reviewed dollar limits", async () => {
    const preset: RiskEntryTemplate = {...template, entryStopDistancePct:5, protectionStopDistancePct:0};
    const {host, sendCommand} = mount(false, preset);
    initiateChartRiskEntry(preset);
    fireEvent.pointerDown(host,{pointerId:1,button:0,clientX:100,clientY:200});
    fireEvent.pointerUp(window,{pointerId:1});
    fireEvent.pointerMove(host,{pointerId:1,clientX:200,clientY:220});
    flushFrames();
    expect(host.querySelector("[data-risk-readout]")?.textContent).toBe("Long · 476 shares · Est. risk $99.96");
    fireEvent.pointerDown(host,{pointerId:2,button:0,clientX:200,clientY:220});
    fireEvent.pointerUp(window,{pointerId:2});
    expect(screen.getByRole("button", { name: /Buy trigger/ }).title).toContain("Limit 10.010");
    fireEvent.keyDown(window,{key:"Enter"});
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry",expect.objectContaining({
        entryStopDistancePct:5, protectionStopDistancePct:0, maxQty:476,
        buyCushion:{unit:"$",value:expect.closeTo(0.01)}, sellCushion:{unit:"$",value:0},
    })));
});
it("shows the reviewed fractional share quantity", async () => {
    const preset: RiskEntryTemplate = { ...template, value: 3 };
    const { host, sendQuery } = mount(false, preset);
    sendQuery.mockResolvedValue({ ...await sendQuery() as StopLimitRoutePreview, fractionalRisk: true });
    initiateChartRiskEntry(preset);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe(""));
    fireEvent.pointerDown(host, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 150, clientY: 300 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 150, clientY: 300 });
    expect(host.querySelector("[data-risk-readout]")?.textContent).toBe("Long · 1.5 shares · Est. risk $3.00");
});
it("shows blocked sizing while selecting an invalid SELL or a zero-share setup", () => {
    const {host,stores} = mount();
    initiateChartRiskEntry(template);
    fireEvent.pointerDown(host,{pointerId:1,button:0,clientX:100,clientY:200});
    fireEvent.pointerUp(window,{pointerId:1});
    fireEvent.pointerMove(host,{pointerId:1,clientX:200,clientY:190}); flushFrames();
    expect(host.querySelector("[data-risk-readout]")?.textContent).toBe("");
    expect(host.querySelector("[data-risk-status]")?.textContent).toContain("Sell trigger must be below buy trigger");
    stores.exec.apply({kind:"snapshot",topic:"exec.account",payload:{venue:"sim",availableCash:1,buyingPower:1,tsMs:Date.now()}});
    fireEvent.pointerMove(host,{pointerId:1,clientX:200,clientY:220}); flushFrames();
    expect(host.querySelector("[data-risk-status]")?.textContent).toContain("zero shares");
});
it("auto-sends one drag on release and cancels another setup on Escape", async () => {
    const { host, sendCommand } = mount(true);
    initiateChartRiskEntry(template);
    await waitFor(() => expect(screen.getByTestId("chart-risk-entry").textContent).not.toContain("Checking engine"));
    fireEvent.pointerDown(host, { pointerId: 1, button: 0, clientX: 100, clientY: 200 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 100, clientY: 220 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 220 });
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry", expect.objectContaining({ maxQty: 500 })));
    sendCommand.mockClear();
    initiateChartRiskEntry(template);
    fireEvent.pointerDown(host, { pointerId: 2, button: 0, clientX: 100, clientY: 200 });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByTestId("chart-risk-entry").style.display).toBe("none");
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 100, clientY: 220 });
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 100, clientY: 220 });
    expect(sendCommand).not.toHaveBeenCalled();
});
it.each(["drag", "click"] as const)("refreshes an expired initial preview before auto-sending a %s setup", async gesture => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const { host, sendCommand, sendQuery } = mount(true);
    initiateChartRiskEntry(template);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe(""));
    clock.mockReturnValue(Date.now() + 2001);
    placeRiskPair(host, gesture);
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry", expect.objectContaining({ buyStop: 10, sellStop: 9.8, maxQty: 500 })));
    expect(sendQuery).toHaveBeenCalledTimes(2);
    expect(sendCommand.mock.calls.filter(([name]) => name === "SubmitRiskEntry")).toHaveLength(1);
    expect(screen.getByTestId("chart-risk-entry").style.display).toBe("none");
});
it.each(["expired", "untrusted"])("submits an %s market preview on Enter without a freshness blocker", async state => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const { host, sendCommand, sendQuery, layoutRef } = mount();
    const preview = sendQuery.getMockImplementation()!;
    if (state === "untrusted") sendQuery.mockImplementationOnce(async () => ({ ...await preview(), hasTrustedEligiblePrint: false }));
    initiateChartRiskEntry(template);
    const initial = await sendQuery.mock.results[0].value;
    clock.mockReturnValue(Date.now() + 2001);
    layoutRef.current();
    expect(host.querySelector("[data-risk-status]")?.textContent).toBe("");
    placeRiskPair(host);
    expect(host.querySelector("[data-risk-status]")?.textContent).toBe("");
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry", expect.anything());
    sendQuery.mockResolvedValueOnce(initial);
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry", expect.anything()));
    expect(screen.getByTestId("chart-risk-entry").style.display).toBe("none");
});
it("blocks a failed submission refresh even when the initial preview is fresh, and allows an explicit retry", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const { host, sendCommand, sendQuery } = mount(true);
    initiateChartRiskEntry(template);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe(""));
    sendQuery.mockRejectedValueOnce(new Error("offline"));
    placeRiskPair(host);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe("Engine preview unavailable."));
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry", expect.anything());
    expect(host.querySelector<HTMLButtonElement>("[data-risk-price='buy']")?.disabled).toBe(false);
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry", expect.anything()));
    expect(sendQuery).toHaveBeenCalledTimes(3);
    expect(sendCommand.mock.calls.filter(([name]) => name === "SubmitRiskEntry")).toHaveLength(1);
});
it.each(["missing", "untrusted", "stale"])("auto-sends once with %s refreshed market data", async state => {
    vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const { host, sendCommand, sendQuery, stores } = mount(true);
    initiateChartRiskEntry(template);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe(""));
    const initial = await sendQuery.mock.results[0].value;
    sendQuery.mockResolvedValueOnce({ ...initial, hasTrustedEligiblePrint: state === "stale", lastEligibleTsMs: state === "missing" ? 0 : state === "stale" ? Date.now() - 2001 : Date.now() });
    placeRiskPair(host);
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry", expect.objectContaining({ buyStop: 10, sellStop: 9.8, maxQty: 500 })));
    stores.exec.apply({ kind: "snapshot", topic: "exec.account", payload: { venue: "sim", buyingPower: 100000, availableCash: 100000, tsMs: Date.now() } });
    flushFrames();
    expect(sendQuery).toHaveBeenCalledTimes(2);
    expect(sendCommand.mock.calls.filter(([name]) => name === "SubmitRiskEntry")).toHaveLength(1);
    expect(screen.getByTestId("chart-risk-entry").style.display).toBe("none");
});
it.each(["buy", "sell"] as const)("auto-sends a completed %s correction only after a moved release", async endpoint => {
    const { host, stores, sendCommand, sendQuery } = mount(true);
    initiateChartRiskEntry(template);
    stores.exec.apply({ kind: "snapshot", topic: "exec.status", payload: { masterArmed: false, venues: [{ venue: "sim", broker: "sim", connected: true, positionDataReady: true }] } });
    placeRiskPair(host);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe("Trading is locked. Arm the engine first."));
    stores.exec.apply({ kind: "snapshot", topic: "exec.status", payload: { masterArmed: true, venues: [{ venue: "sim", broker: "sim", connected: true, positionDataReady: true }] } });
    flushFrames();
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry", expect.anything());
    const pill = host.querySelector(`[data-risk-price='${endpoint}']`)!;
    const startY = endpoint === "buy" ? 200 : 220, endY = endpoint === "buy" ? 190 : 225;
    fireEvent.pointerDown(pill, { pointerId: 2, button: 0, clientX: 480, clientY: startY });
    fireEvent.pointerUp(window, { pointerId: 2 });
    expect(sendQuery).toHaveBeenCalledTimes(2);
    fireEvent.pointerDown(pill, { pointerId: 3, button: 0, clientX: 480, clientY: startY });
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 490, clientY: startY });
    fireEvent.pointerUp(window, { pointerId: 3 });
    expect(sendQuery).toHaveBeenCalledTimes(2);
    fireEvent.pointerDown(pill, { pointerId: 4, button: 0, clientX: 480, clientY: startY });
    fireEvent.pointerMove(window, { pointerId: 4, clientX: 480, clientY: endY });
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry", expect.anything());
    fireEvent.pointerUp(window, { pointerId: 4 });
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry", expect.objectContaining(endpoint === "buy" ? { buyStop: 10.1, sellStop: 9.8, maxQty: 333 } : { buyStop: 10, sellStop: 9.75, maxQty: 400 })));
    expect(sendCommand.mock.calls.filter(([name]) => name === "SubmitRiskEntry")).toHaveLength(1);
});
it("auto-sends after correcting a completed zero-quantity pair to valid prices", async () => {
    const { host, sendCommand } = mount(true);
    initiateChartRiskEntry(template);
    fireEvent.pointerDown(host, { pointerId: 1, button: 0, clientX: 100, clientY: 200 });
    fireEvent.pointerUp(window, { pointerId: 1 });
    fireEvent.pointerDown(host, { pointerId: 2, button: 0, clientX: 100, clientY: 190 });
    fireEvent.pointerUp(window, { pointerId: 2 });
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe("Sell trigger must be below buy trigger."));
    const pill = host.querySelector("[data-risk-price='sell']")!;
    fireEvent.pointerDown(pill, { pointerId: 3, button: 0, clientX: 480, clientY: 190 });
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 480, clientY: 220 });
    fireEvent.pointerUp(window, { pointerId: 3 });
    await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry", expect.objectContaining({ buyStop: 10, sellStop: 9.8, maxQty: 500 })));
});
it.each(["untrusted", "stale"])("does not claim immediate activation from an %s cached trade", async state => {
    const { host, sendQuery, layoutRef } = mount();
    sendQuery.mockResolvedValueOnce({ route: "ENGINE_HELD", effectiveSession: "EXTENDED", phase: "RTH", deadlineMs: Date.now() + 100000,
        hasTrustedEligiblePrint: state !== "untrusted", lastEligiblePrice: 10.1, lastEligibleTsMs: state === "stale" ? Date.now() - 2001 : Date.now() });
    initiateChartRiskEntry(template);
    await sendQuery.mock.results[0].value;
    placeRiskPair(host);
    layoutRef.current();
    expect(host.querySelector("[data-risk-status]")?.textContent).not.toContain("BUY WILL TRIGGER NOW");
});
it("clears an earlier preview error after a successful refresh", async () => {
    const { host, sendCommand, sendQuery, stores } = mount(true);
    sendQuery.mockRejectedValueOnce(new Error("offline"));
    initiateChartRiskEntry(template);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe("Engine preview unavailable."));
    stores.exec.apply({ kind: "snapshot", topic: "exec.status", payload: { masterArmed: false, venues: [{ venue: "sim", broker: "sim", connected: true, positionDataReady: true }] } });
    placeRiskPair(host);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe("Trading is locked. Arm the engine first."));
    expect(sendQuery).toHaveBeenCalledTimes(2);
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry", expect.anything());
});
it.each(["send", "escape", "blur", "symbol"])("keeps one pending refresh owned by its draft: %s", async outcome => {
    vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const { host, sendCommand, sendQuery, changeSymbol } = mount(true);
    initiateChartRiskEntry(template);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe(""));
    const initial = await sendQuery.mock.results[0].value;
    let resolve!: (preview: typeof initial) => void;
    const pending = new Promise<typeof initial>(done => { resolve = done; });
    sendQuery.mockReturnValueOnce(pending);
    placeRiskPair(host);
    fireEvent.keyDown(window, { key: "Enter" });
    expect(sendQuery).toHaveBeenCalledTimes(2);
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry", expect.anything());
    if (outcome === "escape") fireEvent.keyDown(window, { key: "Escape" });
    if (outcome === "blur") fireEvent.blur(window);
    if (outcome === "symbol") changeSymbol("MSFT");
    resolve(initial);
    await pending;
    if (outcome === "send") {
        await waitFor(() => expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry", expect.anything()));
        expect(sendCommand.mock.calls.filter(([name]) => name === "SubmitRiskEntry")).toHaveLength(1);
    } else {
        expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry", expect.anything());
    }
    expect(screen.getByTestId("chart-risk-entry").style.display).toBe("none");
});
it.each(["locked", "disconnected", "stale account"])("revalidates %s execution after refreshing", async blocker => {
    vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const { host, sendCommand, sendQuery, stores } = mount(true);
    initiateChartRiskEntry(template);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe(""));
    if (blocker === "stale account") {
        stores.exec.apply({ kind: "snapshot", topic: "exec.account", payload: { venue: "sim", buyingPower: 100000, availableCash: 100000, tsMs: Date.now() - 31000 } });
    } else {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status", payload: { masterArmed: blocker !== "locked", venues: [{ venue: "sim", broker: "sim", connected: blocker !== "disconnected", positionDataReady: true }] } });
    }
    placeRiskPair(host);
    const reason = blocker === "locked" ? "Trading is locked. Arm the engine first." : blocker === "disconnected" ? "Venue or position data unavailable; reconcile first." : "Fresh account data required.";
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe(reason));
    expect(screen.getByRole("alert").textContent).toContain(reason);
    expect(sendQuery).toHaveBeenCalledTimes(2);
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry", expect.anything());
});
it("keeps blockers and uncertain submission outcomes visible", async () => {
    const { host, sendCommand, sendQuery } = mount();
    sendQuery.mockRejectedValueOnce(new Error("offline"));
    initiateChartRiskEntry(template);
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toBe("Engine preview unavailable."));
    expect(screen.queryByRole("button")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });

    sendCommand.mockImplementation(async () => ({ kind: "ack", corrId: "1", status: "accepted", orderId: "E1", ambiguous: true }));
    initiateChartRiskEntry(template);
    fireEvent.pointerDown(host, { pointerId: 1, button: 0, clientX: 100, clientY: 200 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 200 });
    fireEvent.pointerDown(host, { pointerId: 2, button: 0, clientX: 100, clientY: 220 });
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 100, clientY: 220 });
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(host.querySelector("[data-risk-status]")?.textContent).toContain("Submit outcome unknown"));
    expect(host.querySelector<HTMLButtonElement>("[data-risk-price='buy']")?.title).toContain("500 planned shares");
    expect(host.querySelector<HTMLButtonElement>("[data-risk-price='buy']")?.title).not.toContain("Enter send");
    fireEvent.keyDown(window, { key: "Enter" });
    expect(sendCommand.mock.calls.filter(([name]) => name === "SubmitRiskEntry")).toHaveLength(1);
});
it("drags a draft price on the axis and discards the pair from either X", async () => {
    const {host,sendCommand} = mount();
    initiateChartRiskEntry(template);
    fireEvent.pointerDown(host,{pointerId:1,button:0,clientX:100,clientY:200});
    fireEvent.pointerUp(window,{pointerId:1,clientX:100,clientY:200});
    fireEvent.pointerDown(host,{pointerId:2,button:0,clientX:100,clientY:220});
    fireEvent.pointerUp(window,{pointerId:2,clientX:100,clientY:220});
    const buy = host.querySelector<HTMLButtonElement>("[data-risk-price='buy']")!;
    fireEvent.pointerDown(buy,{pointerId:3,button:0,clientX:470,clientY:200});
    fireEvent.pointerMove(window,{pointerId:3,clientX:470,clientY:190});
    flushFrames();
    expect(host.querySelector("[data-risk-preview-price]")?.textContent).toBe("10.100");
    expect(host.querySelector<HTMLElement>("[data-risk-preview-price]")?.style.display).toBe("block");
    expect(host.querySelector<HTMLElement>("[data-risk-chip='buy']")?.style.display).toBe("flex");
    fireEvent.pointerUp(window,{pointerId:3,clientX:470,clientY:190});
    await waitFor(() => expect(buy.title).toContain("333 planned shares"));
    expect(buy.textContent).toBe("10.100");
    expect(host.querySelector("[data-risk-readout]")?.textContent).toBe("Long · 333 shares · Est. risk $99.90");
    fireEvent.keyDown(buy,{key:"ArrowUp"});
    expect(host.querySelector("[data-risk-readout]")?.textContent).toBe("Long · 322 shares · Est. risk $99.82");
    const cancel = screen.getAllByRole("button",{name:"Discard risk setup"})[1];
    fireEvent.keyDown(cancel,{key:"Enter"});
    expect(sendCommand).not.toHaveBeenCalledWith("SubmitRiskEntry",expect.anything());
    fireEvent.click(cancel);
    expect(screen.getByTestId("chart-risk-entry").style.display).toBe("none");
});
it("uses sub-dollar order ticks and outward cushion rounding in the visible estimate and wire command", async () => {
    const preset: RiskEntryTemplate = {...template,buyCushion:{value:0.00003,unit:"$"}};
    const {host,facadeRef,sendCommand} = mount(false,preset);
    facadeRef.current.coordinateToPrice = y => 0.99994 - (y-200)*0.00002;
    facadeRef.current.priceToCoordinate = price => 200 + (0.99994-price)/0.00002;
    initiateChartRiskEntry(preset);
    fireEvent.pointerDown(host,{pointerId:1,button:0,clientX:100,clientY:200});
    fireEvent.pointerUp(window,{pointerId:1});
    fireEvent.pointerMove(host,{pointerId:1,clientX:200,clientY:220}); flushFrames();
    expect(host.querySelector("[data-risk-readout]")?.textContent).toBe("Long · 100,000 shares · Est. risk $50.00");
    expect(host.querySelector("[data-risk-preview-price]")?.textContent).toBe("0.9995");
    fireEvent.pointerDown(host,{pointerId:2,button:0,clientX:200,clientY:220});
    fireEvent.pointerUp(window,{pointerId:2});
    fireEvent.keyDown(window,{key:"Enter"});
    await waitFor(()=>expect(sendCommand).toHaveBeenCalledWith("SubmitRiskEntry",expect.objectContaining({buyStop:expect.closeTo(0.9999,4),sellStop:expect.closeTo(0.9995,4),maxQty:100000})));
});
