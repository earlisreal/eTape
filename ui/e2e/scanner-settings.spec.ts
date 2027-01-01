import { expect, test } from "@playwright/test";
import { WORKSPACE_LAYOUT_VERSION, type Workspace } from "../src/chrome/workspace";
import type { ClientMessage } from "../src/wire/contract";

test("Scanner filters can be applied with Scanner History docked below", async ({ page }) => {
  await page.setViewportSize({ width: 374, height: 430 });
  const workspace = "scanner-settings-fixture";
  const saved: Workspace = {
    name: workspace, layoutVersion: WORKSPACE_LAYOUT_VERSION,
    panels: [
      { id: "scanner", panelId: "scanner", group: null, settings: {} },
      { id: "watchlist", panelId: "watchlist", group: null, settings: {} },
      { id: "history", panelId: "scanner-history", group: null, settings: {} },
    ],
    layout: {
      grid: { root: { type: "branch", data: [
        { type: "leaf", data: { id: "scan-group", views: ["scanner", "watchlist"], activeView: "scanner" }, size: 240 },
        { type: "leaf", data: { id: "history-group", views: ["history"], activeView: "history" }, size: 160 },
      ], size: 374 }, width: 374, height: 400, orientation: "VERTICAL" },
      panels: {
        scanner: { id: "scanner", contentComponent: "scanner", title: "scanner" },
        watchlist: { id: "watchlist", contentComponent: "watchlist", title: "watchlist" },
        history: { id: "history", contentComponent: "history", title: "scanner-history" },
      }, activeGroup: "scan-group",
    },
  };
  const filterUpdates: ClientMessage[] = [];
  await page.routeWebSocket("**/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const message = JSON.parse(raw.toString()) as ClientMessage;
      if (message.kind === "command" && message.name === "GetConfig" && (message.args as { key: string }).key === `workspace.${workspace}`) {
        socket.send(JSON.stringify({ kind: "ack", corrId: message.corrId, status: "accepted", value: saved }));
      } else if (message.kind === "command" && message.name === "SetScannerFilters") {
        filterUpdates.push(message);
        socket.send(JSON.stringify({ kind: "ack", corrId: message.corrId, status: "accepted" }));
      } else server.send(raw);
    });
  });

  await page.goto(`/?workspace=${workspace}`);
  const filters = page.getByRole("button", { name: "Scanner settings", exact: true });
  const historyTitle = page.getByText("Scanner History", { exact: true });
  await expect(historyTitle).toBeVisible();
  await filters.click();
  const apply = page.getByRole("button", { name: "Apply", exact: true });
  const applyReceivesPointer = () => apply.evaluate((button) => {
    const { x, y, width, height } = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  });
  // Check hit-testing before Playwright's click can scroll clipped ancestors.
  expect((await apply.boundingBox())!.y).toBeGreaterThan((await historyTitle.boundingBox())!.y);
  expect(await applyReceivesPointer()).toBe(true);

  await page.setViewportSize({ width: 374, height: 260 });
  await expect.poll(applyReceivesPointer).toBe(true);
  await page.getByLabel("min gain %").fill("7");
  await apply.click();
  await expect(filters).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => filterUpdates).toContainEqual(expect.objectContaining({
    args: expect.objectContaining({ workspaceId: workspace, panelId: "scanner", filters: expect.objectContaining({ minChangePct: 7 }) }),
  }));
});


test("Locates and Connection use the gear for column visibility", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("etape.venueSetupHidden", "1"));
  await page.goto("/?workspace=columns-diagnostics");
  await expect(page.getByRole("tab", { name: "Watchlist", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "+ Add panel" }).click();
  await page.getByRole("button", { name: /Locates Alpaca borrow/ }).click();
  await page.getByRole("button", { name: "Locates settings" }).click();
  await page.getByRole("checkbox", { name: "Fee/sh" }).uncheck();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Locates settings" }).click();
  await expect(page.getByRole("checkbox", { name: "Fee/sh" })).not.toBeChecked();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "+ Add panel" }).click();
  await page.getByRole("button", { name: /Connection Link latency/ }).click();
  await page.getByRole("button", { name: "Connection settings" }).click();
  await expect(page.getByRole("checkbox", { name: "Link", exact: true })).toBeDisabled();
  await page.getByRole("checkbox", { name: "Latency", exact: true }).uncheck();
  await expect(page.getByRole("columnheader", { name: "Latency", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Reset columns" }).click();
  await expect(page.getByRole("columnheader", { name: "Latency", exact: true })).toBeVisible();
});
