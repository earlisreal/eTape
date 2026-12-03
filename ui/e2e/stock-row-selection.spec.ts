import { expect, test } from "@playwright/test";
import { WORKSPACE_LAYOUT_VERSION, type Workspace } from "../src/chrome/workspace";
import type { ClientMessage, ScannerRankPayload, ServerMessage, WatchlistRowsPayload } from "../src/wire/contract";

test("Scanner and Watchlist share the clicked-row highlight in both themes", async ({ page }) => {
  const workspace: Workspace = {
    name: "e2e-stock-row-selection", layoutVersion: WORKSPACE_LAYOUT_VERSION, layout: null,
    panels: [
      { id: "scanner", panelId: "scanner", group: null, settings: {} },
      { id: "watchlist", panelId: "watchlist", group: null, settings: {} },
    ],
  };
  const refreshedAt = new Date().toISOString();
  const scanner: ScannerRankPayload = {
    scannerId: `${workspace.name}/scanner`, session: "rth", status: "ready", refreshedAt, discoveryAt: refreshedAt,
    rows: [{ symbol: "US.AAPL", last: 20, changePct: 10, shortSellRestricted: false, floatShares: null,
      volume: null, sessionVolume: null, turnover: null, relativeVolume: null, shortInterest: null, shortInterestAsOf: null }],
  };
  const watchlist: WatchlistRowsPayload = { symbols: ["US.MSFT"], rows: [], refreshedAt, session: "rth" };

  await page.addInitScript(() => localStorage.setItem("etape.venueSetupHidden", "1"));
  await page.routeWebSocket("**/ws", socket => {
    const server = socket.connectToServer();
    socket.onMessage(raw => {
      const message = JSON.parse(raw.toString()) as ClientMessage;
      if (message.kind === "command" && message.name === "GetConfig"
          && (message.args as { key: string }).key === `workspace.${workspace.name}`) {
        socket.send(JSON.stringify({ kind: "ack", corrId: message.corrId, status: "accepted", value: workspace }));
      } else server.send(raw);
    });
    server.onMessage(raw => {
      const message = JSON.parse(raw.toString()) as ServerMessage;
      if (message.kind === "snapshot" && message.topic === "sys.session") {
        socket.send(JSON.stringify({ ...message, payload: { ...message.payload as object, mode: "live" } }));
        socket.send(JSON.stringify({ kind: "snapshot", topic: "scanner.rank", payload: scanner }));
        socket.send(JSON.stringify({ kind: "snapshot", topic: "watchlist.rows", payload: watchlist }));
      } else if (!("topic" in message) || (message.topic !== "scanner.rank" && message.topic !== "watchlist.rows")) {
        socket.send(raw);
      }
    });
  });

  await page.goto(`/?workspace=${workspace.name}`);
  const scannerRow = page.getByRole("row").filter({ has: page.getByRole("cell", { name: "AAPL", exact: true }) });
  const watchlistRow = page.getByRole("row").filter({ has: page.getByRole("cell", { name: "MSFT", exact: true }) });
  const settings = page.getByRole("button", { name: "Settings", exact: true });

  for (const theme of ["Light", "Dark"]) {
    await settings.click();
    await page.getByRole("radio", { name: theme, exact: true }).check();
    await page.keyboard.press("Escape");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme.toLowerCase());

    await watchlistRow.click();
    await scannerRow.click();
    await expect(scannerRow).toHaveCSS("box-shadow", /1px inset/);
    await expect(scannerRow).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const outline = await scannerRow.evaluate(row => getComputedStyle(row).boxShadow);
    await expect(watchlistRow).toHaveCSS("box-shadow", outline);
    await expect(watchlistRow).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await watchlistRow.hover();
    await expect(watchlistRow).toHaveCSS("box-shadow", outline);
    await expect(watchlistRow).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  }
});
