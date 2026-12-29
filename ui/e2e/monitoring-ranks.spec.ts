import { expect, test } from "@playwright/test";

test("Monitoring reveals the ranked row and loads its symbol in a reopened Main", async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("etape.venueSetupHidden", "1"));
  const loaded: { symbol: string; group: string }[] = [];
  const scannerId = "monitoring/m-scanner";
  let flashScannerHit: (() => void) | undefined;
  await context.routeWebSocket("**/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.name === "FocusGroup") loaded.push(frame.args);
      server.send(raw);
    });
    server.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.topic === "sys.session" && frame.payload) {
        frame.payload.mode = "live";
        socket.send(JSON.stringify(frame));
      } else if (frame.topic === "watchlist.rows") {
        frame.payload.symbols = ["US.NVDA", "US.AAPL", "US.TSLA", "US.MSFT", "US.AMD"];
        socket.send(JSON.stringify(frame));
      } else if (frame.topic === "scanner.rank" && frame.payload.scannerId === scannerId) {
        frame.payload.rows = ["US.NVDA", "US.AAPL"].map((symbol, index) => ({
          symbol, last: 5, changePct: 20 - index, volume: 200_000, floatShares: 1_000_000,
        }));
        flashScannerHit = () => socket.send(JSON.stringify({
          kind: "delta", topic: "scanner.hit", key: frame.key,
          payload: { scannerId, session: frame.payload.session, symbol: "US.NVDA" },
        }));
        socket.send(JSON.stringify(frame));
      } else socket.send(raw);
    });
  });

  const monitoring = await context.newPage();
  await monitoring.goto("/?workspace=monitoring");
  const scanner = monitoring.getByTestId("panel-tab-m-scanner");
  await scanner.click();
  const followScanner = monitoring.getByRole("button", { name: "Follow this Scanner" });
  await expect(followScanner).toBeVisible();
  if (await followScanner.getAttribute("aria-pressed") === "false") await followScanner.click();
  await expect(followScanner).toHaveAttribute("aria-pressed", "true");
  const scanBadge = monitoring.getByRole("button", { name: /^Rank 1:.*US.NVDA/ });
  const scannerRow = (symbol: string) => monitoring.locator(`tr[data-following-panel="m-scanner"][data-following-symbol="${symbol}"]`);
  await expect(scanBadge).toBeVisible();
  await scanner.click();
  await scannerRow("US.AAPL").click();
  await expect(scannerRow("US.AAPL")).toHaveAttribute("data-selected", "true");
  if (!flashScannerHit) throw new Error("Scanner fixture did not publish a rank");
  flashScannerHit();
  await expect(scannerRow("US.NVDA")).toHaveAttribute("data-unseen", "true");
  await scanBadge.click();
  await expect(scannerRow("US.NVDA")).toHaveAttribute("data-selected", "true");
  await expect(scannerRow("US.NVDA")).not.toHaveAttribute("data-unseen", "true");
  await expect(scannerRow("US.AAPL")).not.toHaveAttribute("data-selected", "true");

  await monitoring.getByRole("button", { name: /add panel/i }).click();
  await monitoring.getByRole("dialog", { name: "Add panel" }).getByRole("button", { name: /watchlist your pinned/i }).click();
  await monitoring.getByRole("button", { name: "Use this Watchlist" }).click();

  const badge = monitoring.getByRole("button", { name: /^Rank 1:.*US.NVDA/ });
  const row = monitoring.getByRole("row").filter({ hasText: "NVDA" })
    .filter({ has: monitoring.locator(".following-row-rank") });
  await expect(badge).toBeVisible();
  await expect(row.locator(".following-row-rank")).toHaveText("1");
  const previousRow = monitoring.locator('tr[data-following-symbol="US.AAPL"]')
    .filter({ has: monitoring.locator(".following-row-rank") });
  await previousRow.click();
  await expect(previousRow).toHaveAttribute("data-selected", "true");
  await scanner.click();
  await badge.click();
  await expect(row).toHaveAttribute("data-selected", "true");
  await expect(previousRow).not.toHaveAttribute("data-selected", "true");
  await previousRow.click();
  await expect(row).not.toHaveAttribute("data-selected", "true");

  await badge.dblclick();
  await expect(monitoring.getByRole("dialog", { name: "Main Link Group" })).toBeVisible();
  await monitoring.getByRole("button", { name: "Blue group" }).click();
  const destination = monitoring.getByRole("button", { name: "Main · Blue" });
  await expect(destination.locator(".following-destination-dot")).toBeVisible();
  expect(loaded).toEqual([]);

  await destination.hover();
  await expect(badge.locator(".following-destination-dot")).toHaveCount(0);
  await expect(badge).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await badge.hover();
  await expect(badge).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await destination.hover();
  await expect(badge).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await badge.press("Enter");
  await expect(badge).toBeFocused();
  await expect(badge).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(row).toHaveAttribute("data-selected", "true");

  const opened = context.waitForEvent("page");
  await badge.dblclick();
  const main = await opened;
  await main.waitForURL(/workspace=main/);
  await expect.poll(() => loaded).toContainEqual({ symbol: "US.NVDA", group: "blue" });

  await monitoring.getByRole("button", { name: "Next Watchlist page" }).click();
  await expect(monitoring.getByRole("button", { name: /^Rank 5:.*US.AMD/ })).toBeVisible();
  await expect(badge).toHaveCount(0);
  await monitoring.reload();
  await expect(monitoring.getByRole("button", { name: "Main · Blue" })).toBeVisible();
});
