import { expect, test } from "@playwright/test";
import type { ClientMessage, ScannerHistoryRow } from "../src/wire/contract";
import { WORKSPACE_LAYOUT_VERSION, type Workspace } from "../src/chrome/workspace";

test("Scanner History updates live and can browse a removed Scanner", async ({ page }) => {
  const workspace = "scanner-history-fixture";
  let saved: Workspace = {
    name: workspace, layoutVersion: WORKSPACE_LAYOUT_VERSION, layout: null,
    panels: [{ id: "scanner-fixture", panelId: "scanner", group: null, settings: {} }],
  };
  const date = "2026-12-04";
  const hit: ScannerHistoryRow = {
    id: 1, hitMs: Date.parse(`${date}T14:42:18Z`), session: "rth", symbol: "US.XYZ",
    price: 0.386, floatShares: null, sessionVolume: 0, tradesPerMin: 0,
  };
  let rows = [hit];
  let publish = () => { throw new Error("History connection missing"); };
  await page.routeWebSocket("**/ws", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((raw) => socket.send(raw));
    socket.onMessage((raw) => {
      const message = JSON.parse(raw.toString()) as ClientMessage;
      const args = "args" in message ? message.args as { key?: string; date?: string; value?: Workspace } : undefined;
      if (message.kind === "command" && message.name === "GetConfig" && args?.key === `workspace.${workspace}`) {
        socket.send(JSON.stringify({ kind: "ack", corrId: message.corrId, status: "accepted", value: saved }));
      } else if (message.kind === "command" && message.name === "SetConfig" && args?.key === `workspace.${workspace}` && args.value) {
        saved = args.value;
        socket.send(JSON.stringify({ kind: "ack", corrId: message.corrId, status: "accepted" }));
      } else if (message.kind === "query" && message.name === "QueryScannerHistorySources") {
        socket.send(JSON.stringify({ kind: "result", corrId: message.corrId, payload: {
          sources: [{ panelId: "scanner-fixture", lastDate: date }], firstDate: "2026-11-01", today: date,
        } }));
      } else if (message.kind === "query" && message.name === "QueryScannerHistory") {
        socket.send(JSON.stringify({ kind: "result", corrId: message.corrId, payload: { rows: args?.date === date ? rows : [] } }));
      } else {
        server.send(raw);
      }
    });
    publish = () => socket.send(JSON.stringify({ kind: "delta", topic: "scanner.history.changed",
      payload: { workspaceId: workspace, panelId: "scanner-fixture", date },
    }));
  });
  await page.goto(`/?workspace=${workspace}`);
  await page.getByRole("button", { name: "+ Add panel" }).click();
  await page.getByRole("button", { name: /Scanner History Browse/ }).click();
  const history = page.getByRole("table").filter({ has: page.getByRole("columnheader", { name: /^Time \(ET\)$/i }) });
  const headers = history.getByRole("columnheader");
  await expect(headers).toHaveText(["Time (ET)", "Symbol", "Price", "Float", "Session Vol", "TPM"], { ignoreCase: true });
  await expect(headers.first()).toHaveCSS("text-transform", "uppercase");
  const first = page.getByRole("row").filter({ hasText: "XYZ" });
  await expect(first.getByRole("cell")).toHaveCount(6);
  await expect(first).toContainText("09:42:18");
  await expect(first).toContainText("0.386");
  await expect(first).toContainText("—");
  await expect(first.getByRole("cell").last()).toHaveText("0");
  const newHit = { ...hit, id: 2, symbol: "US.AMA", hitMs: hit.hitMs + 1_000, tradesPerMin: undefined };
  rows = [newHit, hit];
  publish();
  const newRate = page.getByRole("row").filter({ hasText: "AMA" }).getByRole("cell").last();
  await expect(newRate).toHaveText("—");
  rows = [{ ...newHit, tradesPerMin: 24, tradeRateSeconds: 10, tradeRateSampleMs: newHit.hitMs + 10_000 }, hit];
  publish();
  await expect(newRate).toHaveText("~24");
  await expect(newRate).toHaveAttribute("title", /10 seconds.*09:42:29 ET after the hit/);
  await expect(first.getByRole("cell").last()).toHaveText("0");
  await first.click();
  await expect(first).toHaveAttribute("aria-selected", "true");
  await page.getByLabel("History date (ET)").fill("2026-12-03");
  await expect(page.getByText("No Scanner hits on this date.")).toBeVisible();
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(first).toBeVisible();
  await page.getByTestId("panel-tab-scanner-fixture").click();
  await page.locator(".ledger-header").filter({ has: page.locator(".scanner-title") })
    .getByRole("button", { name: "close panel" }).click();
  await expect.poll(() => saved.panels.map((panel) => [panel.panelId, panel.settings.scannerHistoryPanelId]))
    .toEqual([["scanner-history", "scanner-fixture"]]);
  await page.reload();
  await expect(page.getByLabel("History Scanner").locator("option:checked")).toHaveText(/Removed Scanner/);
  await expect(first).toBeVisible();
});
