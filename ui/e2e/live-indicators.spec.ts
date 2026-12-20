import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { WORKSPACE_LAYOUT_VERSION } from "../src/chrome/workspace";
import type { Workspace } from "../src/chrome/workspace";
import type { Bar, ClientMessage, QueryChartWindowArgs, ServerMessage, SysEvent } from "../src/wire/contract";

test("Monitoring windows with identical saved IDs keep their own VWAP", async ({ page, context }) => {
  const panelId = "m-chart-red";
  const instanceId = `${panelId}:VWAP-0`;
  const openChart = async (target: Page, workspace: string, symbol: string) => {
    const points: number[] = [];
    let wireId = "";
    await target.routeWebSocket("**/ws", (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((raw) => {
        const message = JSON.parse(raw.toString()) as ClientMessage;
        if (message.kind === "command" && message.name === "GetConfig" && (message.args as { key: string }).key === `workspace.${workspace}`) {
          socket.send(JSON.stringify({ kind: "ack", corrId: message.corrId, status: "accepted", value: {
            name: workspace, layoutVersion: WORKSPACE_LAYOUT_VERSION, layout: null,
            panels: [{ id: panelId, panelId: "chart", group: null, settings: {
              symbol, timeframe: "1m", indicators: [{ instanceId, type: "VWAP", params: {} }],
            } }],
          } }));
        } else {
          if (message.kind === "command" && message.name === "SubscribeIndicator") {
            wireId = (message.args as { instanceId: string }).instanceId;
          }
          server.send(raw);
        }
      });
      server.onMessage((raw) => {
        const message = JSON.parse(raw.toString()) as ServerMessage;
        if (message.kind === "delta" && message.topic === "md.indicator" && message.key === wireId) {
          points.push((message.payload as { value: number }).value);
        }
        if ((message.kind === "snapshot" || message.kind === "delta") && message.topic === "sys.session") {
          // Keep demo onboarding from replacing the saved chart; the engine still supplies demo data.
          socket.send(JSON.stringify({ ...message, payload: { ...message.payload as object, mode: "live" } }));
        } else socket.send(raw);
      });
    });
    await target.goto(`/?workspace=${workspace}`);
    const onboarding = target.getByRole("button", { name: "I'll do it later", exact: true });
    if (await onboarding.isVisible()) await onboarding.click();
    await target.mouse.move(0, 0);
    return { points, legend: target.getByTestId(`legend-ind-${instanceId}-0`) };
  };

  // Seed 1 has DRGO near $5 and GLDN near $370, so a misrouted value is unambiguous.
  const first = await openChart(page, "e2e-monitoring-low", "US.DRGO");
  await expect.poll(async () => Number(await first.legend.textContent())).toBeGreaterThan(0);
  const firstBefore = first.points.length;
  const secondPage = await context.newPage();
  const second = await openChart(secondPage, "e2e-monitoring-high", "US.GLDN");
  await expect.poll(async () => Number(await second.legend.textContent())).toBeGreaterThan(100);
  await expect.poll(() => second.points.length).toBeGreaterThan(0);
  await expect.poll(() => first.points.length).toBeGreaterThan(firstBefore);
  expect(first.points.every((value) => value > 0 && value < 40)).toBe(true);
  expect(second.points.every((value) => value > 100)).toBe(true);
  await expect.poll(async () => Number(await first.legend.textContent())).toBeLessThan(40);
});

test("VWAP and EMA 9 catch up and resume streaming after a socket reconnect", async ({ page }) => {
  const workspace = "e2e-live-indicators";
  const symbol = "US.NVDA";
  const timeframe = "1m";
  const start = Date.parse("2026-09-30T14:30:00Z");
  const indicators = [
    { instanceId: "indicator-chart:VWAP-0", type: "VWAP", params: {} },
    { instanceId: "indicator-chart:EMA-1", type: "EMA", params: { period: 9 } },
  ];
  const values = [[100, 105], [101, 107], [102, 109]];
  const bar = (index: number): Bar => ({ symbol, timeframe, bucketStart: new Date(start + index * 60_000).toISOString(),
    o: 105, h: 110, l: 104, c: 106 + index, v: 100, inProgress: true });
  let connection = 0;
  let seq = 0;
  let lastBar = 0;
  let streamBar: ((index: number) => void) | undefined;
  let browserSocket: WebSocketRoute | undefined;
  const send = (socket: WebSocketRoute, message: ServerMessage) => socket.send(JSON.stringify(message));
  await page.clock.setFixedTime(new Date(start + 130_000));
  await page.routeWebSocket("**/ws", (socket) => {
    const server = socket.connectToServer();
    const subscribed = new Map<string, number>();
    const isReconnect = ++connection > 1;
    browserSocket = socket;
    const event = (kind: string, detail: string) => {
      const payload: SysEvent = { seq: ++seq, ts: new Date(start).toISOString(), kind, detail };
      send(socket, { kind: "delta", topic: "sys.events", payload });
    };
    streamBar = (index) => {
      lastBar = index;
      const payload = bar(index);
      send(socket, { kind: "delta", topic: "md.bars", key: `${symbol}:${timeframe}`, payload });
      for (const [instanceId, slot] of subscribed) {
        send(socket, { kind: "delta", topic: "md.indicator", key: instanceId,
          payload: { timeMs: Date.parse(payload.bucketStart), value: values[index][slot] } });
      }
    };
    socket.onMessage((raw) => {
      const message = JSON.parse(raw.toString()) as ClientMessage;
      if (message.kind === "command" && message.name === "GetConfig" && (message.args as { key: string }).key === `workspace.${workspace}`) {
        send(socket, { kind: "ack", corrId: message.corrId, status: "accepted", value: {
          name: workspace, layoutVersion: WORKSPACE_LAYOUT_VERSION, layout: null,
          panels: [{ id: "indicator-chart", panelId: "chart", group: null, settings: { symbol, timeframe, indicators } }],
        } });
      } else if (message.kind === "command" && message.name === "EnsureSymbol" && (message.args as { symbol: string }).symbol === symbol) {
        send(socket, { kind: "ack", corrId: message.corrId, status: "accepted" });
        if (isReconnect) {
          lastBar = 1;
          send(socket, { kind: "delta", topic: "md.bars", key: `${symbol}:${timeframe}`, payload: bar(lastBar) });
        }
        event("chart-ready", symbol);
      } else if (message.kind === "command" && message.name === "SubscribeIndicator") {
        const { instanceId, type } = message.args as { instanceId: string; type: string };
        subscribed.set(instanceId, indicators.findIndex(indicator => indicator.type === type));
        send(socket, { kind: "ack", corrId: message.corrId, status: "accepted" });
        event("indicator-ready", instanceId);
      } else if (message.kind === "command" && message.name === "UnsubscribeIndicator") {
        subscribed.delete((message.args as { instanceId: string }).instanceId);
        send(socket, { kind: "ack", corrId: message.corrId, status: "accepted" });
      } else if (message.kind === "query" && message.name === "QueryChartWindow") {
        const args = message.args as QueryChartWindowArgs;
        const fromMs = args.tailBars > 0 ? start : args.fromMs;
        const toMs = args.tailBars > 0 ? start + lastBar * 60_000 + 1 : args.toMs;
        const indices = Array.from({ length: lastBar + 1 }, (_, i) => i)
          .filter((i) => start + i * 60_000 >= fromMs && start + i * 60_000 < toMs);
        const series = (args.indicatorSeriesKeys ?? []).map((seriesKey) => ({ seriesKey,
          points: subscribed.has(seriesKey) ? indices.map((i) => ({ timeMs: start + i * 60_000,
            value: values[i][subscribed.get(seriesKey)!] })) : [],
        }));
        send(socket, { kind: "result", corrId: message.corrId, payload: { symbol, timeframe, fromMs, toMs,
          bars: args.skipBars ? [] : indices.map(bar), indicators: series, historyRevision: connection } });
      } else server.send(raw);
    });
    server.onMessage((raw) => {
      const message = JSON.parse(raw.toString()) as ServerMessage;
      if ((message.kind === "delta" || message.kind === "snapshot") && (message.topic === "md.bars" || message.topic === "md.indicator")) return;
      if ((message.kind === "snapshot" || message.kind === "delta") && message.topic === "sys.session") {
        send(socket, { ...message, payload: { ...message.payload as object, mode: "live" } });
      } else socket.send(raw);
    });
  });

  await page.goto(`/?workspace=${workspace}`);
  await expect(page.getByTestId("boot-status-banner")).toHaveCount(0, { timeout: 15_000 });
  const onboarding = page.getByRole("button", { name: "I'll do it later", exact: true });
  if (await onboarding.isVisible()) await onboarding.click();
  await page.mouse.move(0, 0);
  const vwap = page.getByTestId(`legend-ind-${indicators[0].instanceId}-0`);
  const ema = page.getByTestId(`legend-ind-${indicators[1].instanceId}-0`);
  await expect(vwap).toHaveText("100.00");
  await expect(ema).toHaveText("105.00");

  await browserSocket!.close({ code: 1000, reason: "test connection interrupted" });
  await expect(page.getByTestId("legend-c")).toHaveText("107.00");
  await expect(vwap).toHaveText("101.00");
  await expect(ema).toHaveText("107.00");

  streamBar!(2);
  await expect(page.getByTestId("legend-c")).toHaveText("108.00");
  await expect(vwap).toHaveText("102.00");
  await expect(ema).toHaveText("109.00");
});

test("timeframe and symbol changes restore matching historical plots after candles", async ({ page }) => {
  const start = Date.parse("2026-09-30T14:30:00Z");
  const workspace = "e2e-indicator-timeframes";
  const chartId = "indicator-chart";
  const indicators = [
    { instanceId: `${chartId}:VWAP-0`, type: "VWAP", params: {}, styles: { line: { color: "#fa15e0", width: 4 } } },
    { instanceId: `${chartId}:EMA-1`, type: "EMA", params: { period: 9 } },
    { instanceId: `${chartId}:MACD-2`, type: "MACD", params: {}, collapsed: true },
    { instanceId: `${chartId}:SMA-3`, type: "SMA", params: { period: 20 }, hidden: true },
  ];
  let saved: Workspace = {
    name: workspace, layoutVersion: WORKSPACE_LAYOUT_VERSION, layout: null,
    panels: [
      { id: chartId, panelId: "chart", group: null, settings: { symbol: "US.SNDK", timeframe: "1m", indicators } },
      { id: "second-chart", panelId: "chart", group: null, settings: { symbol: "US.AAPL", timeframe: "1m", indicators: [indicators[0]] } },
    ],
  };
  type Study = { instanceId: string; type: string; timeframe: string; symbol: string };
  const studies = new Map<string, Study>();
  let readyStudies: (() => void)[] = [];
  let holdReady = false;
  let pushLatest: (() => void) | undefined;
  let seq = 0;
  const price = (symbol: string, timeframe: string) => ({ "US.AAPL": 130, "US.NVDA": 160 }[symbol] ?? (timeframe === "5m" ? 120 : 100));
  const barsFor = (symbol: string, timeframe: string) => Array.from({ length: 36 }, (_, i): Bar => {
    const close = price(symbol, timeframe) + (i - 35) * 0.05;
    const bucketStart = new Date(start - (35 - i) * (timeframe === "5m" ? 300_000 : 60_000)).toISOString();
    return { symbol, timeframe, bucketStart, o: close - 0.3, h: close + 2, l: close - 2, c: close, v: 750, inProgress: i === 35 };
  });
  const studyValue = (type: string, slot: string, close: number) => type === "MACD"
    ? ({ macd: 0.7, signal: 0.5, hist: 0.2 }[slot] ?? 0) * (close / 100)
    : close - (type === "VWAP" ? 0.8 : 0.4);

  await page.setViewportSize({ width: 1680, height: 900 });
  await page.clock.setFixedTime(new Date(start + 30_000));
  await page.addInitScript(() => localStorage.setItem("etape.venueSetupHidden", "1"));
  await page.routeWebSocket("**/ws", socket => {
    studies.clear();
    const server = socket.connectToServer();
    const send = (message: ServerMessage) => socket.send(JSON.stringify(message));
    const event = (kind: string, detail: string) => send({ kind: "delta", topic: "sys.events",
      payload: { seq: ++seq, kind, detail, ts: new Date(start).toISOString() } });
    pushLatest = () => {
      const bar = { ...barsFor("US.NVDA", "1m").at(-1)!, c: 161 };
      send({ kind: "delta", topic: "md.bars", key: "US.NVDA:1m", payload: bar });
      for (const study of studies.values()) {
        if (study.symbol !== bar.symbol || study.type !== "VWAP") continue;
        send({ kind: "delta", topic: "md.indicator", key: study.instanceId, payload: { timeMs: start, value: 160.2 } });
      }
    };
    socket.onMessage(raw => {
      const message = JSON.parse(raw.toString()) as ClientMessage;
      if (message.kind === "query" && message.name === "QueryChartWindow") {
        const args = message.args as QueryChartWindowArgs;
        const bars = barsFor(args.symbol, args.timeframe);
        const fromMs = args.skipBars ? args.fromMs : Date.parse(bars[0].bucketStart);
        const toMs = args.skipBars ? args.toMs : start + 1;
        send({ kind: "result", corrId: message.corrId, payload: {
          symbol: args.symbol, timeframe: args.timeframe, fromMs, toMs, historyRevision: 1,
          bars: args.skipBars ? [] : bars,
          indicators: (args.indicatorSeriesKeys ?? []).map(seriesKey => {
            const [id, slot] = seriesKey.split("#");
            const study = studies.get(id);
            return { seriesKey, points: study ? bars.filter(bar => Date.parse(bar.bucketStart) >= fromMs && Date.parse(bar.bucketStart) < toMs)
              .map(bar => ({ timeMs: Date.parse(bar.bucketStart), value: studyValue(study.type, slot, bar.c) })) : [] };
          }),
        } });
        return;
      }
      if (message.kind !== "command") { server.send(raw); return; }
      const args = message.args as { key?: string; value?: Workspace; symbol?: string; instanceId?: string };
      const ack = (value?: Workspace) => send({ kind: "ack", status: "accepted", corrId: message.corrId, value });
      if (args.key === `workspace.${workspace}` && message.name === "GetConfig") ack(saved);
      else if (args.key === `workspace.${workspace}` && message.name === "SetConfig") { saved = args.value!; ack(saved); }
      else if (message.name === "EnsureSymbol") {
        if (args.symbol === "US.NVDA") event("chart-ready", args.symbol);
        ack();
        if (args.symbol !== "US.NVDA") event("chart-ready", args.symbol!);
      } else if (message.name === "SubscribeIndicator") {
        const study = message.args as Study;
        studies.set(study.instanceId, study);
        ack();
        if (holdReady) readyStudies.push(() => event("indicator-ready", study.instanceId));
        else event("indicator-ready", study.instanceId);
      } else if (message.name === "UnsubscribeIndicator") {
        studies.delete(args.instanceId!);
        ack();
      } else server.send(raw);
    });
    server.onMessage(raw => {
      const message = JSON.parse(raw.toString()) as ServerMessage;
      if ((message.kind === "delta" || message.kind === "snapshot") && (message.topic === "md.bars" || message.topic === "md.indicator")) return;
      if ((message.kind === "delta" || message.kind === "snapshot") && message.topic === "sys.session") {
        send({ ...message, payload: { ...message.payload as object, mode: "live" } });
      } else socket.send(raw);
    });
  });

  await page.goto(`/?workspace=${workspace}`);
  await page.mouse.move(0, 0);
  const close = page.getByTestId("legend-c").first();
  const vwaps = page.getByTestId(`legend-ind-${indicators[0].instanceId}-0`);
  const vwap = vwaps.first();
  const ema = page.getByTestId(`legend-ind-${indicators[1].instanceId}-0`);
  const macd = (slot: number) => page.getByTestId(`legend-ind-${indicators[2].instanceId}-${slot}`);
  const timeframe = (value: string) => page.getByRole("button", { name: `timeframe ${value}`, exact: true }).first();
  const releaseReady = () => {
    holdReady = false;
    for (const send of readyStudies) send();
    readyStudies = [];
  };
  await expect(vwap).toHaveText("99.20");
  await expect(vwaps.nth(1)).toHaveText("129.20");
  await expect(page.getByRole("button", { name: "expand pane 1" })).toBeVisible();
  holdReady = true;
  await timeframe("5m").click();
  await page.mouse.move(0, 0);
  await expect(close).toHaveText("120.00");
  await expect(page.getByTestId("legend-vol").first()).toHaveText("750");
  await expect(vwap).toHaveText("—");
  await expect(ema).toHaveText("—");
  await expect.poll(() => readyStudies.length).toBe(4);
  releaseReady();
  await expect(vwap).toHaveText("119.20");
  await expect(ema).toHaveText("119.60");
  await expect(macd(0)).toHaveText("0.84");
  await expect(macd(1)).toHaveText("0.60");
  await expect(macd(2)).toHaveText("0.24");
  const host = page.getByTestId("chart-host").first();
  const plot = (await host.locator("canvas").first().boundingBox())!;
  let previousClose = 120;
  for (const offset of [45, 80]) {
    await page.mouse.move(plot.x + plot.width - offset, plot.y + plot.height / 2);
    let hoveredClose = previousClose;
    await expect.poll(async () => {
      const values = await host.evaluate((el, id) => ({
        close: Number(el.querySelector('[data-testid="legend-c"]')?.textContent),
        vwap: el.querySelector(`[data-testid="legend-ind-${id}-0"]`)?.textContent,
      }), indicators[0].instanceId);
      hoveredClose = values.close;
      return values.close < previousClose && values.vwap === (values.close - 0.8).toFixed(2);
    }).toBe(true);
    previousClose = hoveredClose;
  }
  // A custom color marks the actual historical overlay on the chart canvas.
  await expect.poll(() => host.locator("canvas").evaluateAll(canvases => canvases.some(canvas => {
    const el = canvas as HTMLCanvasElement;
    const pixels = el.getContext("2d")!.getImageData(0, 0, el.width, el.height).data;
    let matches = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] === 250 && pixels[i + 1] === 21 && pixels[i + 2] === 224 && ++matches > 25) return true;
    }
    return false;
  }))).toBe(true);
  await timeframe("1m").click();
  await page.mouse.move(0, 0);
  await expect(vwap).toHaveText("99.20");

  holdReady = true;
  const symbol = page.getByTestId("panel-symbol").first();
  await symbol.click();
  await page.keyboard.type("nvda");
  await page.keyboard.press("Enter");
  await page.mouse.move(0, 0);
  await expect(close).toHaveText("160.00");
  await expect(vwap).toHaveText("—");
  await expect.poll(() => readyStudies.length).toBe(4);
  releaseReady();
  await expect(vwap).toHaveText("159.20");
  pushLatest!();
  await expect(close).toHaveText("161.00");
  await expect(vwap).toHaveText("160.20");
  await expect.poll(() => saved.panels.find(panel => panel.id === chartId)?.settings.symbol).toBe("US.NVDA");
  await page.reload();
  await expect(vwap).toHaveText("159.20");
  await expect(page.getByRole("button", { name: "expand pane 1" })).toBeVisible();
  await expect(page.getByTestId(`legend-ind-${indicators[3].instanceId}-0`)).toHaveText("");
  await expect(page.getByTestId("panel-symbol").nth(1)).toHaveText("AAPL");
  await expect(vwaps.nth(1)).toHaveText("129.20");
});
