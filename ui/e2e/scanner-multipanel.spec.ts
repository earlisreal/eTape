import { test, expect, type Locator, type Page } from "@playwright/test";
import type { ClientMessage, RefreshScannerArgs, ScannerRankPayload, ServerMessage } from "../src/wire/contract";
import { DEFAULT_SCANNER_FILTERS } from "../src/chrome/scannerFilters";
import { WORKSPACE_LAYOUT_VERSION } from "../src/chrome/workspace";

async function addScanner(page: Page): Promise<void> {
  await page.getByRole("button", { name: "+ Add panel" }).click();
  await page.getByRole("button", { name: /Scanner Live gappers/ }).first().click();
}

async function setPanelFilters(
  page: Page,
  tab: Locator,
  mode: "gainers" | "session_volume",
  threshold: string,
): Promise<void> {
  await tab.click();
  await page.getByRole("button", { name: "filters" }).click();
  await page.getByLabel("rank mode").selectOption(mode);
  if (mode === "gainers") await page.getByLabel("min gain %").fill(threshold);
  else await page.getByLabel("min session volume").fill(threshold);
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByTestId("scanner-filter-summary")).toContainText(
    mode === "gainers" ? `change magnitude ≥ ${threshold}%` : `session vol ≥ ${threshold}k`,
  );
}

test("Scanner panels keep their filters independent in the demo engine", async ({ page }) => {
  await page.goto("/?workspace=e2e-independent-scanners");
  await expect(page.getByTestId("latency-readout")).toBeVisible({ timeout: 15_000 });
  await addScanner(page);
  await addScanner(page);

  const scannerTabs = page.locator('[data-testid^="panel-tab-scanner-"]');
  await expect(scannerTabs).toHaveCount(2);
  const first = scannerTabs.nth(0);
  const second = scannerTabs.nth(1);

  await setPanelFilters(page, first, "gainers", "8");
  await setPanelFilters(page, second, "session_volume", "500");

  await first.click();
  await page.getByRole("button", { name: "filters" }).click();
  await expect(page.getByLabel("rank mode")).toHaveValue("gainers");
  await expect(page.getByLabel("min gain %")).toHaveValue("8");
  await page.keyboard.press("Escape");

  await second.click();
  await page.getByRole("button", { name: "filters" }).click();
  await expect(page.getByLabel("rank mode")).toHaveValue("session_volume");
  await expect(page.getByLabel("min session volume")).toHaveValue("500");
});

test("Refresh clears only the selected Scanner and keeps rows through an error", async ({ page }) => {
  const workspace = "e2e-scanner-refresh";
  const panelA = "refresh-a";
  const panelB = "refresh-b";
  const requests: RefreshScannerArgs[] = [];
  let pushRank: (panel: string, symbols: string[], updates?: Partial<ScannerRankPayload>) => void;
  await page.addInitScript(() => localStorage.setItem("etape.venueSetupHidden", "1"));
  await page.routeWebSocket("**/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const message = JSON.parse(raw.toString()) as ClientMessage;
      if (message.kind === "command" && message.name === "GetConfig" &&
        (message.args as { key: string }).key === `workspace.${workspace}`) {
        socket.send(JSON.stringify({ kind: "ack", corrId: message.corrId, status: "accepted", value: {
          name: workspace, layoutVersion: WORKSPACE_LAYOUT_VERSION, layout: null,
          panels: [panelA, panelB].map((id) => ({ id, panelId: "scanner", group: null, settings: {} })),
        } }));
      } else if (message.kind === "command" && message.name === "RefreshScanner") {
        requests.push(message.args as RefreshScannerArgs);
        socket.send(JSON.stringify({ kind: "ack", corrId: message.corrId, status: "accepted" }));
      } else {
        server.send(raw);
      }
    });
    server.onMessage((raw) => {
      const message = JSON.parse(raw.toString()) as ServerMessage;
      if ((message.kind === "snapshot" || message.kind === "delta") && message.topic.startsWith("scanner.")) return;
      socket.send(raw);
    });
    pushRank = (panel, symbols, updates) => {
      const timestamp = new Date().toISOString();
      const payload: ScannerRankPayload = {
        scannerId: `${workspace}/${panel}`, session: "rth", sessionAt: timestamp, refreshedAt: timestamp,
        discoveryAt: timestamp, status: "ready", refreshAvailable: true, filters: DEFAULT_SCANNER_FILTERS,
        rows: symbols.map((symbol) => ({
          symbol: `US.${symbol}`, shortSellRestricted: false, changePct: 12, last: 2, floatShares: 1_000_000,
          volume: 1000, sessionVolume: 1000, turnover: null, relativeVolume: null, shortInterest: null, shortInterestAsOf: null,
        })),
        ...updates,
      };
      socket.send(JSON.stringify({ kind: "delta", topic: "scanner.rank", key: `${payload.scannerId}/rth`, payload }));
    };
  });
  await page.goto(`/?workspace=${workspace}`);
  const firstHeader = page.getByTestId(`panel-tab-${panelA}`);
  const secondHeader = page.getByTestId(`panel-tab-${panelB}`);
  await expect(firstHeader).toBeVisible();
  await expect(secondHeader).toBeVisible();
  await expect(page.getByTestId("boot-status-banner")).toHaveCount(0);
  const refresh = firstHeader.getByRole("button", { name: "Refresh Scanner" });
  const row = (symbol: string) => page.getByRole("row").filter({ has: page.getByText(symbol, { exact: true }) }).filter({ visible: true });
  pushRank(panelA, ["AAA"], { baseline: true });
  pushRank(panelB, ["OTHER"], { baseline: true });
  await row("AAA").click();
  pushRank(panelA, ["AAA", "BBB"]);
  pushRank(panelB, ["OTHER", "NEW"]);
  await expect(row("AAA")).toHaveAttribute("data-selected", "true");
  await expect(row("BBB")).toHaveAttribute("data-unseen", "true");

  await refresh.click();
  await expect(refresh).toBeDisabled();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toMatchObject({ workspaceId: workspace, panelId: panelA });
  await expect(row("AAA")).toHaveAttribute("data-selected", "true");
  await expect(row("BBB")).toHaveAttribute("data-unseen", "true");
  pushRank(panelA, ["AAA", "BBB"], { refreshResult: { requestId: requests[0].requestId, error: "Scanner refresh timed out" } });
  await expect(page.getByRole("alert").filter({ hasText: "Scanner refresh timed out" })).toBeVisible();
  await expect(row("BBB")).toHaveAttribute("data-unseen", "true");
  await refresh.click();
  await expect.poll(() => requests.length).toBe(2);
  pushRank(panelA, ["AAA"], { baseline: true, refreshRevision: 1, refreshResult: { requestId: requests[1].requestId } });
  await expect(row("BBB")).toHaveCount(0);
  await expect(row("AAA")).not.toHaveAttribute("data-selected", "true");
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect.poll(() => requests.length).toBe(3);
  pushRank(panelA, [], { baseline: true, refreshRevision: 2, refreshResult: { requestId: requests[2].requestId } });
  await expect(page.getByText("No matching symbols", { exact: true })).toBeVisible();
  pushRank(panelA, ["LATER"], { refreshRevision: 2 });
  await expect(row("LATER")).toHaveAttribute("data-unseen", "true");
  await secondHeader.click();
  await expect(row("NEW")).toHaveAttribute("data-unseen", "true");
});
