import { expect, test } from "@playwright/test";
import type { ClientMessage, ScannerHistoryRow, ScannerRankPayload, ServerMessage } from "../src/wire/contract";
import { WORKSPACE_LAYOUT_VERSION, type Workspace } from "../src/chrome/workspace";

test("Scanner History updates live, clears opened highlights, and can browse a removed Scanner", async ({ page }) => {
  const workspace = "scanner-history-fixture";
  const sourcePanel = "scanner-fixture";
  const otherPanel = "other-scanner-fixture";
  let saved: Workspace = {
    name: workspace, layoutVersion: WORKSPACE_LAYOUT_VERSION, layout: null,
    panels: [sourcePanel, otherPanel].map((id) => ({ id, panelId: "scanner", group: null, settings: {} })),
  };
  const date = "2026-12-04";
  const olderDate = "2026-12-03";
  const hit: ScannerHistoryRow = {
    id: 1, hitMs: Date.parse(`${date}T14:42:18Z`), session: "rth", symbol: "US.XYZ",
    price: 0.386, changePct: 12.5, floatShares: null, sessionVolume: 0, tradesPerMin: 0,
  };
  const olderHit = { ...hit, id: 3, hitMs: Date.parse(`${olderDate}T13:42:18Z`), session: "premarket", changePct: undefined };
  const flatHit = { ...hit, id: 4, symbol: "US.FLAT", hitMs: hit.hitMs - 1_000, changePct: 0 };
  let rows = [hit];
  let send: (message: object) => void = () => { throw new Error("Scanner connection missing"); };
  const publish = (panelId = sourcePanel) => send({ kind: "delta", topic: "scanner.history.changed",
    payload: { workspaceId: workspace, panelId, date },
  });
  const sendRank = (panel: string) => {
    const scannerId = `${workspace}/${panel}`;
    const timestamp = new Date().toISOString();
    const payload: ScannerRankPayload = {
      scannerId, session: "rth", status: "ready", refreshedAt: timestamp, discoveryAt: timestamp, baseline: true,
      rows: [{
        symbol: hit.symbol, shortSellRestricted: false, changePct: 12, last: hit.price, floatShares: null,
        volume: 1000, sessionVolume: 1000, turnover: null, relativeVolume: null, shortInterest: null, shortInterestAsOf: null,
      }],
    };
    send({ kind: "snapshot", topic: "scanner.rank", key: `${scannerId}/rth`, payload });
  };
  const sendHit = (panel: string) => send({ kind: "delta", topic: "scanner.hit",
    payload: { scannerId: `${workspace}/${panel}`, session: "rth", symbol: hit.symbol },
  });
  await page.addInitScript(() => localStorage.setItem("etape.venueSetupHidden", "1"));
  await page.routeWebSocket("**/ws", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((raw) => {
      const message = JSON.parse(raw.toString()) as ServerMessage;
      if ("topic" in message && (message.topic === "scanner.rank" || message.topic === "scanner.hit")) return;
      socket.send(raw);
    });
    socket.onMessage((raw) => {
      const message = JSON.parse(raw.toString()) as ClientMessage;
      const args = "args" in message ? message.args as { key?: string; date?: string; before?: unknown; value?: Workspace } : undefined;
      if (message.kind === "command" && message.name === "GetConfig" && args?.key === `workspace.${workspace}`) {
        socket.send(JSON.stringify({ kind: "ack", corrId: message.corrId, status: "accepted", value: saved }));
      } else if (message.kind === "command" && message.name === "SetConfig" && args?.key === `workspace.${workspace}` && args.value) {
        saved = args.value;
        socket.send(JSON.stringify({ kind: "ack", corrId: message.corrId, status: "accepted" }));
      } else if (message.kind === "query" && message.name === "QueryScannerHistorySources") {
        socket.send(JSON.stringify({ kind: "result", corrId: message.corrId, payload: {
          sources: [{ panelId: sourcePanel, lastDate: date }], firstDate: "2026-11-01", today: date,
        } }));
      } else if (message.kind === "query" && message.name === "QueryScannerHistory") {
        const historyRows = args?.date === date ? (args.before ? [flatHit] : rows) : args?.date === olderDate ? [olderHit] : [];
        const next = args?.date === date && !args.before ? { hitMs: hit.hitMs, id: hit.id } : undefined;
        socket.send(JSON.stringify({ kind: "result", corrId: message.corrId, payload: { rows: historyRows, next } }));
      } else {
        server.send(raw);
      }
    });
    send = (message) => socket.send(JSON.stringify(message));
  });
  await page.goto(`/?workspace=${workspace}`);
  // Finish demo entry before docking History so the demo Watchlist cannot take focus mid-gesture.
  await expect(page.getByRole("tab", { name: "Watchlist", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "+ Add panel" }).click();
  await page.getByRole("button", { name: /Scanner History Browse/ }).click();
  await page.getByLabel("History Scanner").selectOption(sourcePanel);
  const historyTab = page.getByTestId(/^panel-tab-scanner-history-/);
  const sourceTab = page.getByTestId(`panel-tab-${sourcePanel}`);
  const otherTab = page.getByTestId(`panel-tab-${otherPanel}`);
  const liveRow = (panel: string) => page.locator(`[data-following-panel="${panel}"][data-following-symbol="${hit.symbol}"]`);
  const history = page.getByRole("table").filter({ has: page.getByRole("columnheader", { name: /^Time \(ET\)$/i }) });
  const headers = history.getByRole("columnheader");
  await expect(headers).toHaveText(["Time (ET)", "Symbol", "Price", "Change %", "Float", "Session Vol", "TPM"], { ignoreCase: true });
  await expect(headers.nth(3)).toHaveAttribute("title", "Scanner change at the hit");
  await expect(headers.first()).toHaveCSS("text-transform", "uppercase");
  const first = history.getByRole("row").filter({ hasText: "XYZ" });
  await expect(first.getByRole("cell")).toHaveCount(7);
  const firstChange = first.getByRole("cell").nth(3);
  await expect(firstChange).toHaveText("+12.5%");
  await expect(firstChange).toHaveAttribute("data-direction", "up");
  await expect(first.getByRole("cell").first()).toHaveText("09:42");
  await expect(first.getByRole("cell").first()).toHaveAttribute("title", "09:42:18 ET");
  await expect(first).toContainText("0.386");
  await expect(first).toContainText("—");
  await expect(first.getByRole("cell").last()).toHaveText("0");
  const newHit = { ...hit, id: 2, symbol: "US.AMA", hitMs: hit.hitMs + 1_000, changePct: -4.2, tradesPerMin: undefined };
  rows = [newHit, hit];
  publish();
  const newRate = page.getByRole("row").filter({ hasText: "AMA" }).getByRole("cell").last();
  await expect(newRate).toHaveText("—");
  const latest = history.getByRole("row").nth(1);
  await expect(latest.getByRole("cell").first()).toHaveText("09:42");
  await expect(latest.getByRole("cell").nth(1)).toHaveText("AMA");
  await expect(latest.getByRole("cell").nth(3)).toHaveText("−4.2%");
  await expect(latest.getByRole("cell").nth(3)).toHaveAttribute("data-direction", "down");
  rows = [{ ...newHit, tradesPerMin: 24, tradeRateSeconds: 10, tradeRateSampleMs: newHit.hitMs + 10_000 }, hit];
  publish();
  await expect(newRate).toHaveText("~24");
  await expect(newRate).toHaveAttribute("title", /10 seconds.*09:42:29 ET after the hit/);
  await expect(first.getByRole("cell").last()).toHaveText("0");
  for (const panel of [sourcePanel, otherPanel]) {
    sendRank(panel);
    sendHit(panel);
  }
  await sourceTab.click();
  await expect(liveRow(sourcePanel).getByText("+12.0%", { exact: true })).toBeVisible();
  await historyTab.click();
  await expect(firstChange).toHaveText("+12.5%");
  const results = history.locator("..");
  await results.evaluate((element) => { element.style.width = "180px"; });
  await firstChange.scrollIntoViewIfNeeded();
  await expect(firstChange).toBeInViewport();
  await expect.poll(() => results.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await results.evaluate((element) => { element.style.removeProperty("width"); });
  await page.getByRole("button", { name: "Older", exact: true }).click();
  const flatChange = history.getByRole("row").filter({ hasText: "FLAT" }).getByRole("cell").nth(3);
  await expect(flatChange).toHaveText("0.0%");
  await expect(flatChange).not.toHaveAttribute("data-direction", /./);
  await page.getByRole("button", { name: "Newer", exact: true }).click();
  await expect(firstChange).toHaveText("+12.5%");
  await first.click();
  await expect(first).toHaveAttribute("aria-selected", "true");
  await sourceTab.click();
  await expect(liveRow(sourcePanel)).toHaveAttribute("data-unseen", "true");
  await historyTab.click();
  await first.dblclick();
  await sourceTab.click();
  await expect(liveRow(sourcePanel)).toBeVisible();
  await expect(liveRow(sourcePanel)).not.toHaveAttribute("data-unseen", "true");
  await otherTab.click();
  await expect(liveRow(otherPanel)).toHaveAttribute("data-unseen", "true");

  sendHit(sourcePanel);
  await sourceTab.click();
  await expect(liveRow(sourcePanel)).toHaveAttribute("data-unseen", "true");
  await historyTab.click();
  await page.getByLabel("History date (ET)").fill(olderDate);
  await expect(first.getByRole("cell").first()).toHaveText("08:42");
  await expect(firstChange).toHaveText("—");
  await first.press("Enter");
  await sourceTab.click();
  await expect(liveRow(sourcePanel)).toBeVisible();
  await expect(liveRow(sourcePanel)).not.toHaveAttribute("data-unseen", "true");
  await historyTab.click();
  await page.getByLabel("History date (ET)").fill("2026-12-02");
  await expect(page.getByText("No Scanner hits on this date.")).toBeVisible();
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(first).toBeVisible();
  await sourceTab.click();
  await page.locator(".ledger-header").filter({ has: page.getByRole("button", { name: "Scanner settings", exact: true }) })
    .getByRole("button", { name: "close panel" }).click();
  await expect.poll(() => ({
    scannerIds: saved.panels.filter((panel) => panel.panelId === "scanner").map((panel) => panel.id),
    historySource: saved.panels.find((panel) => panel.panelId === "scanner-history")?.settings.scannerHistoryPanelId,
  })).toEqual({ scannerIds: [otherPanel], historySource: sourcePanel });
  await page.reload();
  await historyTab.click();
  await expect(page.getByLabel("History Scanner").locator("option:checked")).toHaveText(/Removed Scanner/);
  await expect(first).toBeVisible();
  const time = headers.getByRole("button", { name: "Time (ET)", exact: true });
  const timeHandle = headers.getByRole("separator", { name: "Resize Time (ET) column" });
  await time.hover();
  await expect(time).toHaveCSS("cursor", "default");
  await expect(timeHandle).toHaveCSS("cursor", "col-resize");
  const timeWidth = async () => Number(await timeHandle.getAttribute("aria-valuenow"));
  const defaultWidth = await timeWidth();
  await timeHandle.press("ArrowRight");
  await expect.poll(timeWidth).toBe(defaultWidth + 10);
  const resizeBox = (await timeHandle.boundingBox())!;
  await page.mouse.move(resizeBox.x + 3, resizeBox.y + resizeBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(resizeBox.x + 23, resizeBox.y + resizeBox.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(timeWidth).toBe(defaultWidth + 30);

  await time.press("Alt+ArrowRight");
  await expect(headers.first()).toHaveText("Symbol");
  await expect(time).toBeFocused();
  await expect(first.getByRole("cell").nth(1)).toHaveText("09:42");
  await expect.poll(timeWidth).toBe(defaultWidth + 30);
  await time.press("Alt+ArrowLeft");
  await expect(headers.first()).toHaveText("Time (ET)");

  await results.evaluate((element) => {
    Object.assign(element.style, { width: "180px", height: "43px", flex: "none" });
    element.scrollLeft = 0;
    element.scrollTop = 18;
  });
  await expect.poll(() => results.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const scrollBox = (await results.boundingBox())!;
  const scrollWidth = await results.evaluate((element) => element.clientWidth);
  const timeBox = (await time.boundingBox())!;
  const y = timeBox.y + timeBox.height / 2;
  const startDrag = async () => {
    await page.mouse.move(timeBox.x + 25, y);
    await page.mouse.down();
    await page.mouse.move(scrollBox.x + scrollWidth - 5, y, { steps: 8 });
  };
  const waitForRightEdge = async () => {
    await expect.poll(() => results.evaluate((element) => element.scrollWidth - element.clientWidth - element.scrollLeft)).toBeLessThan(2);
  };
  await startDrag();
  await waitForRightEdge();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(headers.first()).toHaveText("Time (ET)");
  await results.evaluate((element) => { element.scrollLeft = 0; });
  await startDrag();
  rows = [newHit, { ...hit, price: 0.4152 }];
  publish();
  await expect(first).toContainText("0.4152");
  await waitForRightEdge();
  await page.mouse.up();
  await expect(headers.last()).toHaveText("Time (ET)");
  await expect(first.getByRole("cell").last()).toHaveText("09:42");
  await results.evaluate((element) => {
    for (const name of ["width", "height", "flex"]) element.style.removeProperty(name);
  });
  const timeHeaderBox = (await headers.last().boundingBox())!;
  const timeCellBox = (await first.getByRole("cell").last().boundingBox())!;
  expect(timeCellBox.x).toBeCloseTo(timeHeaderBox.x, 0);
  expect(timeCellBox.width).toBeCloseTo(timeHeaderBox.width, 0);
  await expect.poll(timeWidth).toBe(defaultWidth + 30);
  await expect.poll(() => {
    const settings = saved.panels.find((panel) => panel.panelId === "scanner-history")?.settings;
    return (settings?.columnLayouts as { scannerHistory?: { order?: string[] } } | undefined)?.scannerHistory?.order?.at(-1);
  }).toBe("time");
  await page.reload();
  await historyTab.click();
  await expect(headers.last()).toHaveText("Time (ET)");
  await expect.poll(timeWidth).toBe(defaultWidth + 30);
  const originalHistoryTab = page.getByTestId((await historyTab.getAttribute("data-testid"))!);
  await page.getByLabel("History Scanner").selectOption(otherPanel);
  await expect(first).toBeVisible();
  rows = [{ ...newHit, id: 5, symbol: "US.ADD", hitMs: newHit.hitMs + 1000 }, ...rows];
  publish(otherPanel);
  const refreshed = history.getByRole("row").nth(1);
  await expect(refreshed.getByRole("cell").first()).toHaveText("ADD");
  await expect(refreshed.getByRole("cell").last()).toHaveAttribute("title", "09:42:20 ET");
  await page.getByRole("button", { name: "Older", exact: true }).click();
  await expect(history.getByRole("cell", { name: "FLAT", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Newer", exact: true }).click();
  await expect(refreshed.getByRole("cell").first()).toHaveText("ADD");
  await page.getByLabel("History date (ET)").fill(olderDate);
  await expect(first.getByRole("cell").last()).toHaveText("08:42");
  await page.getByLabel("History Scanner").selectOption(sourcePanel);
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await page.getByRole("button", { name: "+ Add panel" }).click();
  await page.getByRole("button", { name: /Scanner History Browse/ }).click();
  await expect(historyTab).toHaveCount(2);
  await expect(headers.first()).toHaveText("Time (ET)");
  await originalHistoryTab.click();
  await expect(headers.last()).toHaveText("Time (ET)");
  await page.getByRole("button", { name: "Scanner History settings" }).click();
  await page.getByRole("button", { name: "Reset columns", exact: true }).click();
  await expect(headers.first()).toHaveText("Time (ET)");
  await expect.poll(timeWidth).toBe(defaultWidth);
  await expect.poll(() => (saved.panels.find((panel) => panel.panelId === "scanner-history")?.settings.columnLayouts as { scannerHistory?: object } | undefined)?.scannerHistory).toEqual({});
  await page.reload();
  await originalHistoryTab.click();
  await expect(headers.first()).toHaveText("Time (ET)");
  await expect.poll(timeWidth).toBe(defaultWidth);
});
