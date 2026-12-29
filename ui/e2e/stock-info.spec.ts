import { expect, test, type WebSocketRoute } from "@playwright/test";
import { WORKSPACE_LAYOUT_VERSION } from "../src/chrome/workspace";
import type { ClientMessage, ServerMessage } from "../src/wire/contract";

test("Stock Info wraps fundamentals and follows the symbol in a legacy panel", async ({ page }) => {
  const workspace = "e2e-stock-info";
  await page.addInitScript(() => localStorage.setItem("etape.venueSetupHidden", "1"));
  let client: WebSocketRoute | undefined;
  await page.routeWebSocket("**/ws", socket => {
    client = socket;
    const server = socket.connectToServer();
    server.onMessage(raw => {
      const message = JSON.parse(raw.toString()) as ServerMessage;
      if (message.kind === "snapshot" && message.topic === "sys.session") {
        // Keep the fixture symbol instead of the demo workspace's forced ticker.
        socket.send(JSON.stringify({ ...message, payload: { ...message.payload as object, mode: "live" } }));
      } else if (!("topic" in message) || message.topic !== "stock.detail") {
        socket.send(raw);
      }
    });
    socket.onMessage(raw => {
      const message = JSON.parse(raw.toString()) as ClientMessage;
      if (message.kind === "command" && message.name === "GetConfig" && (message.args as { key: string }).key === `workspace.${workspace}`) {
        socket.send(JSON.stringify({ kind: "ack", corrId: message.corrId, status: "accepted", value: {
          name: workspace, layoutVersion: WORKSPACE_LAYOUT_VERSION, layout: null,
          panels: [{ id: "details", panelId: "news", group: null, settings: { symbol: "US.POAS", detailsCollapsed: true } }],
        } }));
      } else server.send(raw);
    });
  });
  const sendDetail = (symbol: string, fields: Record<string, unknown>) => {
    client!.send(JSON.stringify({ kind: "delta", topic: "stock.detail", payload: { symbol, ...fields } }));
  };
  const poas = {
    name: "Phaos Technology (Cayman)", borrowStatus: "easy_to_borrow", floatShares: 10_000_000,
    shortSellRestricted: true, marketCap: 24_600_000, exchange: "NASDAQ", country: "United States",
    industry: "Biotechnology", sector: "Healthcare",
  };
  await page.goto(`/?workspace=${workspace}`);
  await page.getByRole("tab", { name: "Stock Info", exact: true }).click();
  const ticker = page.getByTestId("panel-symbol");
  await expect(ticker).toHaveText("POAS");
  sendDetail("US.POAS", poas);
  const title = page.getByTestId("stock-info-title");
  const strip = page.getByTestId("stock-info-fundamentals");
  await expect(title).toHaveAttribute("title", "POAS Phaos Technology (Cayman) · ETB · 10M Float");
  await expect(strip).toHaveText("NASDAQ · United States · Biotechnology · Healthcare · $24.6M Mkt Cap");
  const wideHeight = (await strip.boundingBox())!.height;
  await page.setViewportSize({ width: 315, height: 740 });
  await expect.poll(async () => (await strip.boundingBox())!.height).toBeGreaterThan(wideHeight);
  await expect(page.getByRole("button", { name: "close panel" })).toBeInViewport();
  await expect(page.getByRole("checkbox", { name: "Catalysts only" })).toBeChecked();

  await ticker.click();
  await page.keyboard.type("NVDA");
  await page.keyboard.press("Enter");
  await expect(ticker).toHaveText("NVDA");
  sendDetail("US.POAS", poas);
  sendDetail("US.NVDA", { name: "NVIDIA", borrowStatus: "hard_to_borrow", floatShares: 0 });
  await expect(title).toHaveAttribute("title", "NVDA NVIDIA · HTB · 0 Float");
  await expect(strip).toHaveText("— Mkt Cap");
});
