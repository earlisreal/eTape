import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";
import { WebSocketServer } from "ws";

const { values: args } = parseArgs({ options: {
  dist: { type: "string", default: "dist" },
  seconds: { type: "string", default: "60" },
  repeats: { type: "string", default: "3" },
  scenario: { type: "string", multiple: true },
  headed: { type: "boolean" },
  "history-scale": { type: "string", default: "1" },
  "one-second": { type: "boolean" },
  "size-scale": { type: "string", default: "1" },
  hud: { type: "boolean" },
  "startup-only": { type: "boolean" },
} });
const duration = Number(args.seconds) * 1000;
const repeats = Number(args.repeats);
const historyScale = Number(args["history-scale"]);
const sizeScale = Number(args["size-scale"]);
const scenarios = args.scenario ?? ["pre", "steady", "aligned", "open"];
assert(duration >= 1000 && Number.isInteger(repeats) && repeats > 0 && historyScale > 0 && sizeScale > 0);
assert(scenarios.every((name) => ["pre", "steady", "aligned", "open"].includes(name)));

const start = Date.parse("2026-12-18T14:29:58Z");
const iso = (ms) => new Date(ms).toISOString();
const span = { "10s": 10_000, "1m": 60_000, "5m": 300_000, D: 86_400_000 };
const stockDay = { startMs: Date.parse("2026-12-18T09:00:00Z"), openMs: Date.parse("2026-12-18T14:30:00Z"),
  closeMs: Date.parse("2026-12-18T21:00:00Z"), endMs: Date.parse("2026-12-19T01:00:00Z"),
  nextMs: Date.parse("2026-12-21T09:00:00Z") };
if (args["one-second"]) span["1s"] = 1000;
const names = ["main", "watchlist", "scanner"];
const stock = (i) => `US.FIX${String.fromCharCode(65 + i)}`;
const slot = (symbol, tf) => `${symbol}:${tf}`;
const viewport = { width: 1920, height: 969 };

const leaf = (id, size, views = [id]) => ({ type: "leaf", size, data: { id, views, activeView: id } });
const branch = (size, data) => ({ type: "branch", size, data });
function workspace(name) {
  const main = name === "main";
  const watching = name === "watchlist";
  const panels = [];
  function add(id, panelId, settings = {}) {
    panels.push({ id, panelId, settings, group: main ? "blue" : null });
    return id;
  }
  const frames = main ? ["1m", args["one-second"] ? "1s" : "10s", "D", "5m"] : Array(watching ? 7 : 6).fill("1m");
  const charts = frames.map((timeframe, i) => {
    const id = `chart-${i}`;
    const indicator = (type, params = {}, extra = {}) => ({ instanceId: `${id}-${type}`, type, params, ...extra });
    return add(id, "chart", {
      symbol: stock(main ? 0 : i + (watching ? 0 : 7)), timeframe, crosshairSync: main && timeframe !== "D",
      chartIndicatorModelVersion: 2, drawingToolsVisible: false,
      indicators: [
        indicator("VOLUME"), timeframe === "D" ? indicator("EMA", { period: 200 }) : indicator("VWAP"),
        ...(main && timeframe === "1m" ? [indicator("EMA", { period: 9 }), indicator("MACD", {}, { collapsed: true })] : []),
      ],
    });
  });
  let columns;
  if (main) {
    columns = [
      leaf(add("tape", "tape", { minSize: 1 }), 173),
      leaf(add("depth", "ladder", { levels: 60 }), 233),
      branch(1514, [
        branch(533, charts.slice(0, 2).map((id) => leaf(id, 757))),
        branch(436, [...charts.slice(2), add("account", "account")].map((id) => leaf(id, 505))),
      ]),
    ];
  } else {
    const list = watching ? add("watchlist", "watchlist") : add("scanner", "scanner");
    const other = watching ? charts[6] : add("news", "news");
    const tab = watching ? add("scanner", "scanner") : add("history", "scanner-history");
    columns = [
      branch(1514, [branch(484, charts.slice(0, 3).map((id) => leaf(id, 505))),
        branch(485, charts.slice(3, 6).map((id) => leaf(id, 505)))]),
      branch(406, [leaf(list, 484, [list, tab]), leaf(other, 485)]),
    ];
  }
  return {
    name, layoutVersion: 8, groups: { blue: stock(0) }, panels,
    layout: {
      grid: { ...viewport, orientation: "HORIZONTAL", root: { type: "branch", data: columns } },
      panels: Object.fromEntries(panels.map(({ id, panelId }) => [id, { id, contentComponent: id, title: panelId }])),
      activeGroup: charts[0],
    },
    ...(watching ? { scannerSync: { enabled: true, sourceKind: "watchlist", watchlistPage: 0 } } : {}),
  };
}

function buildBar(symbol, timeframe, time, index, price = 140, forming = false, shares = 400) {
  const open = 140 + Math.round(40 * Math.sin(index / 9)) / 100;
  const close = forming ? price : open + 0.02;
  return { symbol, timeframe, bucketStart: iso(time), o: open, c: close, h: Math.max(open, close) + 0.05,
    l: Math.min(open, close) - 0.05, v: shares, inProgress: forming };
}

function barTime(now, tf) {
  if (tf === "D") return Date.parse("2026-12-18T05:00:00Z");
  return Math.floor(now / span[tf]) * span[tf];
}

const timeseries = new Map();
const barCounts = { "1s": 19_799, "10s": 1977, "1m": 2356, "5m": 471, D: 465 };
function history(symbol, tf) {
  const key = slot(symbol, tf);
  if (!timeseries.has(key)) {
    const count = Math.max(1, Math.round(barCounts[tf] * historyScale));
    const last = barTime(start, tf);
    const bars = Array.from({ length: count }, (_, i) => buildBar(symbol, tf, last - (count - 1 - i) * span[tf], i, 140, i === count - 1));
    timeseries.set(key, bars);
  }
  return timeseries.get(key);
}

const contentTypes = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml" };
const dist = path.resolve(args.dist);
const server = createServer((request, response) => {
  const url = new URL(request.url, "http://localhost");
  const file = path.resolve(dist, url.pathname === "/" ? "index.html" : `.${url.pathname}`);
  if (!file.startsWith(dist + path.sep)) { response.writeHead(404).end(); return; }
  const stream = createReadStream(file);
  stream.on("open", () => { response.setHeader("Content-Type", contentTypes[path.extname(file)] ?? "application/octet-stream"); stream.pipe(response); });
  stream.on("error", () => response.writeHead(404).end());
});
const wss = new WebSocketServer({ server, path: "/ws" });
const connections = new Map();
const watchSymbols = Array.from({ length: 7 }, (_, i) => stock(i));
let marketTime = start;
let opening = false;
// The hub's event sequence survives WebSocket reconnects.
let eventSequence = 0;
const latest = new Map();
function lastBars(symbol, tf) {
  const bars = history(symbol, tf);
  const current = latest.get(slot(symbol, tf));
  if (!current) return bars;
  if (current.bucketStart === bars.at(-1).bucketStart) return bars.slice(0, -1).concat(current);
  return bars.concat(current);
}
wss.on("connection", (socket, request) => {
  const name = new URL(request.url, "http://localhost").searchParams.get("workspace");
  const topics = new Set();
  const studies = new Map();
  let workspaceName = name;
  const send = (msg) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg));
  };
  const delta = (topic, payload, key) => { if (topics.has(topic)) send({ kind: "delta", topic, key, payload }); };
  const ready = (kind, detail) => delta("sys.events", { kind, detail, seq: ++eventSequence, ts: iso(start) });
  const client = { delta, studies, socket };
  if (names.includes(workspaceName)) connections.set(workspaceName, client);
  socket.on("close", () => {
    if (connections.get(workspaceName) === client) connections.delete(workspaceName);
  });
  socket.on("message", (raw) => {
    const { kind, topic, name: command, corrId, args: input = {}, t } = JSON.parse(raw);
    if (kind === "ping") send({ kind: "pong", t });
    if (kind === "subscribe") {
      topics.add(topic);
      const payload = {
        "sys.boot": { phase: "ready" }, "sys.session": { mode: "live" }, "sys.health": { links: [] },
        "exec.status": { masterArmed: false, venues: [], global: {} }, "exec.positions": [], "exec.orders": [],
        "watchlist.rows": { session: "rth", refreshedAt: iso(start), symbols: watchSymbols, rows: [] },
      }[topic];
      if (payload) send({ kind: "snapshot", topic, payload });
    }
    if (kind === "unsubscribe") topics.delete(topic);
    if (kind === "command") {
      let value;
      if (command === "GetConfig" && input.key?.startsWith("workspace.")) {
        workspaceName = input.key.slice("workspace.".length).replace(/^perf-/, "");
        if (names.includes(workspaceName)) {
          value = workspace(workspaceName);
          connections.set(workspaceName, client);
        }
      }
      send({ kind: "ack", corrId, status: "accepted", value });
      if (command === "EnsureSymbol") ready("chart-ready", input.symbol);
      if (command === "SubscribeIndicator") {
        studies.set(input.instanceId, input);
        ready("indicator-ready", input.instanceId);
      }
      if (command === "UnsubscribeIndicator") studies.delete(input.instanceId);
    }
    if (kind === "query") {
      let payload = [];
      if (command === "QueryChartWindow") {
        const { symbol, timeframe, indicatorSeriesKeys = [], tailBars, skipBars } = input;
        const series = lastBars(symbol, timeframe);
        const fromMs = tailBars ? Date.parse(series[Math.max(0, series.length - tailBars)].bucketStart) : input.fromMs;
        const toMs = tailBars ? Date.parse(series.at(-1).bucketStart) + 1 : input.toMs;
        const bars = series.filter((bar) => Date.parse(bar.bucketStart) >= fromMs && Date.parse(bar.bucketStart) < toMs);
        payload = { symbol, timeframe, fromMs, toMs, historyRevision: 1, bars: skipBars ? [] : bars,
          ...(timeframe === "1s" ? { stockDay } : {}),
          indicators: indicatorSeriesKeys.map((seriesKey) => ({ seriesKey, points: bars.map((bar) =>
            ({ timeMs: Date.parse(bar.bucketStart), value: seriesKey.includes("#") ? 0 : bar.c - 0.01 })) })),
        };
      }
      if (command === "QueryStockSecondHistory") payload = { partial: false };
      send({ kind: "result", corrId, payload });
    }
  });
});

// Rates are approximations of July's measured large-cap and mover push counts.
// The opening multiplier and the repeated preview count are stress inputs.
const trade = (symbol, price, size, ts) => ({
  symbol, price, size, ts, direction: "BUY", transactionType: "regular", significance: "none",
  condition: "automaticMatch", rawType: 1, rawTypeSign: 1, deliverySource: "realtime",
  rangeEligible: true, lastEligible: true, volumeEligible: true,
});
function push(frame, scenario) {
  marketTime += 33;
  const ts = iso(marketTime);
  const pre = scenario === "pre";
  const burst = opening && (frame % 900 < 120);
  for (let i = 0; i < 13; i++) {
    const symbol = stock(i);
    const cap = i < 7;
    const phase = (i * 11) % 30;
    const due = (rate, shift = phase) => Math.floor((frame * rate + shift) / 30) > Math.floor(((frame - 1) * rate + shift) / 30);
    const hasTrade = due(pre ? cap ? 0.28 : 2.78 : cap ? 16.84 : 10.26);
    const hasMinute = due(pre ? cap ? 0.26 : 2.12 : cap ? 4.94 : 4.24, scenario === "aligned" && cap ? 0 : phase);
    const size = Math.round(100 * sizeScale);
    const price = 140 + ((frame + i) % 12) / 100;
    const prints = hasTrade ? Array.from({ length: (cap ? 3 : 2) * (burst ? 8 : 1) }, (_, j) =>
      trade(symbol, price, size + j, ts)) : [];
    const changedBars = [];
    for (const tf of Object.keys(span)) {
      if (tf === "1s" && i !== 0) continue;
      const key = slot(symbol, tf);
      const previous = latest.get(key);
      const time = barTime(marketTime, tf);
      if (!(tf.endsWith("s") ? hasTrade : tf === "D" ? hasMinute && i === 0 : hasMinute || hasTrade)) continue;
      if (previous && Date.parse(previous.bucketStart) < time) changedBars.push({ ...previous, inProgress: false });
      const repeated = !tf.endsWith("s") && !hasMinute && previous?.bucketStart === iso(time);
      const current = repeated ? previous : buildBar(symbol, tf, time, frame, price, true, size * (frame + 1));
      if (tf === "1s") current.secondLive = true;
      latest.set(key, current);
      changedBars.push(current);
    }
    const levels = (side) => Array.from({ length: 60 }, (_, k) => ({ price: price + side * (k + 1) / 100, size: 100 * (k + 1) }));
    const book = i === 0 && due(pre ? 0.87 : 6.74) ? { symbol, ts, bids: levels(-1), asks: levels(1) } : null;
    for (const client of connections.values()) {
      for (const bar of changedBars) client.delta("md.bars", bar, slot(symbol, bar.timeframe));
      for (const study of client.studies.values()) {
        if (study.symbol !== symbol) continue;
        for (const bar of changedBars) {
          if (bar.timeframe !== study.timeframe) continue;
          for (const suffix of study.type === "MACD" ? ["#macd", "#signal", "#hist"] : [""]) {
            const point = { timeMs: Date.parse(bar.bucketStart), value: suffix ? bar.c - 140 : bar.c - 0.01 };
            const previews = suffix || study.timeframe === "1m" ? (burst ? 8 : 2) : 1;
            for (let k = 0; k < previews; k++) client.delta("md.indicator", point, study.instanceId + suffix);
          }
        }
      }
      if (prints.length) client.delta("md.tape", prints);
      if (book) client.delta("md.book", book);
      if (due(pre ? 0.3 : 7.95)) client.delta("md.quote", { symbol, ts, last: price, bid: price - 0.01, ask: price + 0.01 });
    }
  }
}

function observeFrames() {
  window.samples = { gaps: [], dispatch: [], next: [], hits: 0 };
  let last;
  let input;
  const frame = () => {
    const now = performance.now();
    if (last !== undefined) window.samples.gaps.push(now - last);
    last = now;
    if (input !== undefined) window.samples.next.push(now - input);
    input = undefined;
    requestAnimationFrame(frame);
  };
  for (const type of ["pointermove", "pointerdown", "pointerup", "wheel"]) window.addEventListener(type, (event) => {
    if (!event.target.closest?.('[data-testid="chart-host"]')) return;
    window.samples.hits++;
    window.samples.dispatch.push(performance.now() - event.timeStamp);
    input ??= event.timeStamp;
  }, { capture: true, passive: true });
  requestAnimationFrame(frame);
}

function summarize(values) {
  values.sort((a, b) => a - b);
  const at = (p) => Number((values[Math.ceil(values.length * p) - 1] ?? 0).toFixed(2));
  return { count: values.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}

function runAt(hz, work) {
  const startTime = performance.now();
  let n = 0;
  let timer;
  function step() {
    work(++n);
    timer = setTimeout(step, Math.max(1, startTime + n * 1000 / hz - performance.now()));
  }
  step();
  return () => clearTimeout(timer);
}

function publishMarker(price) {
  for (let i = 0; i < 13; i++) {
    const symbol = stock(i);
    for (const tf of Object.keys(span)) {
      const bar = buildBar(symbol, tf, barTime(marketTime, tf), 0, price, true);
      const key = slot(symbol, tf);
      latest.set(key, bar);
      for (const client of connections.values()) client.delta("md.bars", bar, key);
    }
  }
}

async function waitForClosePrice(page, price) {
  await page.waitForFunction((expected) => {
    const items = [...document.querySelectorAll('[data-testid="legend-c"]')];
    return items.length > 0 && items.every((legend) => Number(legend.textContent.replaceAll(",", "")) === expected);
  }, price, { timeout: 5000 });
}

async function compare(browser, url, scenario, run, launchedAt) {
  marketTime = start;
  const wallStarted = Date.now();
  opening = scenario === "open";
  latest.clear();
  const errors = [];
  const contexts = [];
  try {
    const pages = [];
    const restoreMs = {};
    for (const name of names) {
      const context = await browser.newContext({ viewport });
      contexts.push(context);
      await context.route("**/*", (route) => route.request().url().startsWith(url + "/") ? route.continue() : route.abort());
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(`${name}: ${error.message}`));
      await page.addInitScript(() => localStorage.setItem("etape.venueSetupHidden", "1"));
      await page.addInitScript((workspace) => {
        const NativeSocket = WebSocket;
        window.WebSocket = class extends NativeSocket {
          constructor(url, protocols) {
            const endpoint = new URL(url, location.href);
            if (endpoint.host === location.host && endpoint.pathname === "/ws") endpoint.searchParams.set("workspace", workspace);
            super(endpoint, protocols);
          }
        };
      }, name);
      await page.addInitScript(({ start, wallStarted }) => {
        const WallDate = Date;
        const now = () => start + WallDate.now() - wallStarted;
        window.Date = class extends WallDate {
          constructor(...args) { if (args.length) super(...args); else super(now()); }
          static now() { return now(); }
        };
      }, { start, wallStarted });
      await page.addInitScript(observeFrames);
      await page.goto(`${url}/?workspace=perf-${name}${args.hud ? "&perf=1" : ""}`);
      const charts = page.getByTestId("legend-c");
      await charts.first().waitFor();
      assert.equal(await charts.count(), name === "main" ? 4 : name === "watchlist" ? 7 : 6);
      if (args["startup-only"]) {
        const box = await page.getByTestId("chart-host").first().boundingBox();
        assert(box && box.width > 0 && box.height > 0);
        await page.waitForFunction(() => {
          const close = document.querySelector('[data-testid="legend-c"]')?.textContent ?? "";
          return Number(close.replaceAll(",", "")) > 0;
        });
        const close = await charts.first().textContent();
        await page.mouse.move(box.x + box.width * 0.52, box.y + box.height * 0.42);
        await page.waitForFunction((prior) => {
          const value = document.querySelector('[data-testid="legend-c"]')?.textContent ?? "";
          return value !== prior && Number(value.replaceAll(",", "")) > 0;
        }, close);
        restoreMs[name] = Math.round(performance.now() - launchedAt);
        await page.mouse.move(0, 0);
      }
      pages.push({ name, page, cdp: await context.newCDPSession(page), box: await page.getByTestId("chart-host").first().boundingBox() });
    }
    assert.equal(connections.size, 3);
    if (args["startup-only"]) {
      publishMarker(149.99);
      await waitForClosePrice(pages[0].page, 149.99);
      console.log(JSON.stringify({ run: run + 1, restoreMs, firstUpdateMs: Math.round(performance.now() - launchedAt) }));
      assert.deepEqual(errors, []);
      return;
    }
    await sleep(1500);
    for (const { page } of pages) await page.evaluate(() => { window.samples = { gaps: [], dispatch: [], next: [], hits: 0 }; });
    await sleep(750);
    const quiet = await Promise.all(pages.map(({ page }) => page.evaluate(() => window.samples.gaps)));
    // Align the one-second feed with the browser's simulated market clock
    // after startup and warm-up, as the live clock sync does.
    if (args["one-second"]) marketTime = start + Date.now() - wallStarted;
    const stopFeed = runAt(30, (n) => push(n, scenario));
    try {
      await sleep(1200);
      for (const { page } of pages) await page.evaluate(() => { window.samples = { gaps: [], dispatch: [], next: [], hits: 0 }; });
      for (let step = 0; step < pages.length; step++) {
        const { page, cdp, box } = pages[(step + run) % pages.length];
        await page.bringToFront();
        const dispatch = (type, x, y, extra = {}) => cdp.send("Input.dispatchMouseEvent", {
          type, x, y, timestamp: Date.now() / 1000, ...extra,
        });
        const x = Math.round(box.x + box.width * 0.63);
        const y = Math.round(box.y + box.height * 0.48);
        const stopInput = runAt(60, (n) => {
          dispatch("mouseMoved", x + Math.round(Math.sin(n / 25) * box.width * 0.2), y).catch((error) => errors.push(error.message));
        });
        await sleep(duration / 3 * 0.75);
        stopInput();
        await dispatch("mousePressed", x, y, { button: "left", buttons: 1, clickCount: 1 });
        for (let i = 1; i <= 12; i++) {
          await dispatch("mouseMoved", x - 4 * i, y, { buttons: 1 });
          await sleep(16);
        }
        await dispatch("mouseReleased", x - 48, y, { button: "left", buttons: 0, clickCount: 1 });
        await dispatch("mouseWheel", x, y, { deltaX: 0, deltaY: -120 });
        await dispatch("mousePressed", x, y, { button: "left", buttons: 1, clickCount: 1 });
        await dispatch("mouseReleased", x, y, { button: "left", buttons: 0, clickCount: 1 });
        await sleep(duration / 3 * 0.25);
      }
    } finally {
      stopFeed();
    }
    const samples = await Promise.all(pages.map(({ page }) => page.evaluate(() => window.samples)));
    for (const { page } of pages) await page.mouse.move(0, 0);
    const freshStart = performance.now();
    publishMarker(149.99);
    const freshness = await Promise.all(pages.map(async ({ page }) => {
      await waitForClosePrice(page, 149.99);
      return Math.round(performance.now() - freshStart);
    }));
    for (const [i, { name, page }] of pages.entries()) {
      const sample = samples[i];
      assert(sample.hits > 0, `${name} received no input`);
      const baseline = summarize(quiet[i]).p50;
      const gaps = summarize(sample.gaps);
      const late = sample.gaps.filter((ms) => ms > baseline * 1.5).length;
      console.log(JSON.stringify({ scenario, run: run + 1, window: name, quietMs: baseline, gaps,
        overCadence: late, dispatch: summarize(sample.dispatch), next: summarize(sample.next),
        chartCatchUpMs: freshness[i], visible: await page.evaluate(() => !document.hidden), hits: sample.hits, hud: args.hud || false }));
    }
    // Reconnect one of the workspaces after measuring the steady interval.
    // Updating the mock snapshot while it is offline exercises rehydration.
    const target = pages[run % pages.length];
    const previous = connections.get(target.name);
    previous.socket.close(1012, "fixture reconnect");
    publishMarker(149.97);
    await waitForClosePrice(target.page, 149.97);
    assert(connections.get(target.name) !== previous, `${target.name} did not reconnect`);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
}

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  const url = `http://127.0.0.1:${server.address().port}`;
  if (args["startup-only"]) {
    for (let run = 0; run < repeats; run++) {
      const launchedAt = performance.now();
      browser = await chromium.launch({ headless: !args.headed });
      try { await compare(browser, url, "pre", run, launchedAt); }
      finally { await browser.close(); browser = undefined; }
    }
  } else {
    browser = await chromium.launch({ headless: !args.headed });
    for (const scenario of scenarios) for (let run = 0; run < repeats; run++) await compare(browser, url, scenario, run);
  }
} finally {
  await browser?.close();
  wss.close();
  server.close();
}
