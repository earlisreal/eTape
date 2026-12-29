import { test, expect } from "@playwright/test";
import type { ClientMessage, QueryChartWindowArgs, QueryChartWindowResult, ServerMessage } from "../src/wire/contract";
import { WORKSPACE_LAYOUT_VERSION } from "../src/chrome/workspace";
import { timeframeToMs } from "../src/render/chart/drawings/geometry";
import type { Timeframe } from "../src/render/chart/barBucket";

test("legacy Volume Profile layouts keep chart Volume and send no profile queries", async ({ page }) => {
  const workspace = "e2e-volume-profile";
  const now = Date.parse("2026-10-09T14:30:05Z");
  let queries = 0;
  let sequence = 0;
  const chartRequests: Pick<QueryChartWindowArgs, "symbol" | "timeframe">[] = [];
  await page.clock.setFixedTime(now);
  await page.routeWebSocket("**/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const message = JSON.parse(raw.toString()) as ClientMessage;
      if (message.kind === "command" && message.name === "GetConfig" && (message.args as { key: string }).key === `workspace.${workspace}`) {
        socket.send(JSON.stringify({ kind: "ack", corrId: message.corrId, status: "accepted", value: {
          name: workspace, layoutVersion: WORKSPACE_LAYOUT_VERSION, layout: null,
          panels: [{ id: "profile-chart", panelId: "chart", group: null, settings: { symbol: "US.TEST", timeframe: "1m", chartIndicatorModelVersion: 1, indicators: [{ instanceId: "profile-chart:VOLUME", type: "VOLUME", params: {} }, { instanceId: "profile-chart:VOLUME_PROFILE", type: "VOLUME_PROFILE", params: { rows: 100, valueArea: 70 }, placement: "left" }] } }],
        } }));
      } else if (message.kind === "command" && message.name === "EnsureSymbol") {
        socket.send(JSON.stringify({ kind: "ack", corrId: message.corrId, status: "accepted" }));
        socket.send(JSON.stringify({ kind: "delta", topic: "sys.events",
          payload: { seq: ++sequence, ts: new Date(now).toISOString(), kind: "chart-ready", detail: (message.args as { symbol: string }).symbol } }));
      } else if (message.kind === "query" && message.name === "QueryChartWindow") {
        const { symbol, timeframe } = message.args as QueryChartWindowArgs;
        chartRequests.push({ symbol, timeframe });
        const span = timeframeToMs(timeframe as Timeframe);
        const bucket = Math.floor(now / span) * span;
        const payload: QueryChartWindowResult = { symbol, timeframe, fromMs: bucket - 40 * span, toMs: bucket + span, indicators: [], historyRevision: 1,
          bars: Array.from({ length: 40 }, (_, i) => ({ symbol, timeframe, bucketStart: new Date(bucket - (39 - i) * span).toISOString(), o: 10, h: 14, l: 9, c: 12, v: 75, turnover: 900, inProgress: i === 39 })) };
        socket.send(JSON.stringify({ kind: "result", corrId: message.corrId, payload }));
      } else if (message.kind === "query" && message.name === "QueryVolumeProfile") {
        queries++;
      } else server.send(raw);
    });
    server.onMessage((raw) => {
      const message = JSON.parse(raw.toString()) as ServerMessage;
      if ((message.kind === "snapshot" || message.kind === "delta") && message.topic === "md.bars") return;
      if (message.kind === "snapshot" && message.topic === "sys.session") socket.send(JSON.stringify({ ...message, payload: { ...message.payload as object, mode: "live" } }));
      else socket.send(raw);
    });
  });
  await page.goto(`/?workspace=${workspace}`);
  await expect(page.getByTestId("boot-status-banner")).toHaveCount(0, { timeout: 15000 });
  const onboarding = page.getByRole("button", { name: "I'll do it later", exact: true });
  if (await onboarding.isVisible()) await onboarding.click();
  const host = page.getByTestId("chart-host").first();
  const frame = host.locator("xpath=ancestor::*[@role='region'][1]");
  await expect(frame.getByTestId("legend-vol")).toHaveText("75");
  await expect(frame.getByTestId("legend-turnover")).toHaveText("900");
  await expect(frame.getByTestId("legend-row-profile-chart:VOLUME_PROFILE")).toHaveCount(0);
  await frame.getByRole("button", { name: "indicators", exact: true }).click();
  await expect(page.getByText("EMA", { exact: true })).toBeVisible();
  await expect(page.getByText("Volume Profile", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");

  const box = (await host.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -200);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 3, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await frame.getByRole("button", { name: "timeframe 5m", exact: true }).click();
  await expect.poll(() => chartRequests.some(({ timeframe }) => timeframe === "5m")).toBe(true);
  await expect(frame.getByTestId("legend-vol")).toHaveText("75");
  await expect(frame.getByTestId("legend-turnover")).toHaveText("900");
  await page.getByTestId("panel-tab-profile-chart").getByTestId("panel-symbol").click();
  await page.keyboard.type("AAPL");
  await page.keyboard.press("Enter");
  await expect.poll(() => chartRequests.some(({ symbol }) => symbol === "US.AAPL")).toBe(true);
  expect(queries).toBe(0);
});
