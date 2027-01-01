import { expect, test, type Page } from "@playwright/test";
import { WORKSPACE_LAYOUT_VERSION, type Workspace } from "../src/chrome/workspace";
import type { ClientMessage } from "../src/wire/contract";

async function openScanner(page: Page, name: string) {
  let workspace: Workspace = {
    name, layoutVersion: WORKSPACE_LAYOUT_VERSION, layout: null,
    panels: [{ id: "scanner", panelId: "scanner", group: null, settings: { sort: { col: "sym", dir: "asc" } } }],
  };
  let send: (message: object) => void = () => { throw new Error("Scanner socket is not open"); };
  await page.routeWebSocket("**/ws", (socket) => {
    const server = socket.connectToServer();
    send = (message) => socket.send(JSON.stringify(message));
    server.onMessage((raw) => {
      const { topic } = JSON.parse(raw.toString());
      if (topic !== "scanner.rank" && topic !== "scanner.trade_rate") socket.send(raw);
    });
    socket.onMessage((raw) => {
      const message = JSON.parse(raw.toString()) as ClientMessage;
      const args = "args" in message ? message.args as { key?: string; value?: Workspace } : undefined;
      if (message.kind === "command" && args?.key === `workspace.${name}`) {
        if (message.name === "SetConfig" && args.value) workspace = args.value;
        send({ kind: "ack", corrId: message.corrId, status: "accepted", value: workspace });
      } else {
        server.send(raw);
      }
    });
  });
  await page.goto(`/?workspace=${name}`);
  // Demo startup adds and selects Watchlist on named workspaces.
  await expect(page.getByRole("tab", { name: "Watchlist" })).toBeVisible();
  await page.getByTestId("panel-tab-scanner").click();
  await expect(page.getByRole("columnheader", { name: "TPM" })).toBeVisible();
  const rows = Array.from({ length: 400 }, (_, i) => ({
    symbol: `US.RATE${String(i).padStart(3, "0")}`,
    changePct: i / 100, last: 1, floatShares: 100_000, sessionVolume: 1_000,
  }));
  send({ kind: "snapshot", topic: "scanner.rank", key: `${name}/scanner/rth`,
    payload: { scannerId: `${name}/scanner`, session: "rth", refreshedAt: "2026-12-04T14:33:00Z", rows } });
  await expect(page.locator(".scanner-results tbody tr")).toHaveCount(400);
  return {
    workspace: () => workspace,
    rows: page.locator(".scanner-results tbody tr"),
    publish: (rates: object, estimates?: object) => send({ kind: "delta", topic: "scanner.trade_rate", payload: { rates, estimates } }),
  };
}

test("trade rate updates sort a long board in one window and preserve the other window's sort", async ({ page, context }) => {
  const otherPage = await context.newPage();
  const [first, second] = await Promise.all([
    openScanner(page, "trade-rate-one"),
    openScanner(otherPage, "trade-rate-two"),
  ]);
  await page.getByRole("columnheader", { name: "TPM" }).click();
  const rates = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`US.RATE${String(i).padStart(3, "0")}`, i]));
  first.publish(rates);
  second.publish(rates);
  await expect(first.rows.first()).toContainText("RATE299");
  await expect(second.rows.first()).toContainText("RATE000");
  await expect(second.rows.first().getByRole("cell").nth(7)).toHaveText("0");

  first.publish({ "US.RATE013": 5 }, { "US.RATE012": { rate: 12, seconds: 10 } });
  await expect(first.rows.first()).toContainText("RATE012");
  const estimated = first.rows.first().getByRole("cell").nth(7);
  await expect(estimated).toHaveText("~12");
  await expect(estimated).toHaveAttribute("title", /10 seconds/);
  first.publish({ "US.RATE012": 12 });
  await expect(estimated).toHaveText("12");
  await first.rows.first().click();
  await expect(first.rows.first()).toHaveCSS("box-shadow", /inset/);
  await page.getByRole("button", { name: "Scanner settings" }).click();
  await page.getByRole("tab", { name: "Columns" }).click();
  await page.getByRole("checkbox", { name: "Trades per minute" }).uncheck();
  await expect(page.getByRole("columnheader", { name: "TPM" })).toHaveCount(0);
  await expect(first.rows.first()).toContainText("RATE012");
  await expect(second.rows.first()).toContainText("RATE000");
  await expect.poll(() => first.workspace().panels[0]?.settings).toMatchObject({
    sort: { col: "sym", dir: "asc" }, tradeRateDirection: "desc",
  });
});
