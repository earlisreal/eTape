import { expect, test } from "@playwright/test";

test("Monitoring reveals the ranked row and loads its symbol in a reopened Main", async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("etape.venueSetupHidden", "1"));
  const loaded: { symbol: string; group: string }[] = [];
  await context.routeWebSocket("**/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.name === "FocusGroup") loaded.push(frame.args);
      server.send(raw);
    });
    server.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.topic === "watchlist.rows") {
        frame.payload.symbols = ["US.NVDA", "US.AAPL", "US.TSLA", "US.MSFT", "US.AMD"];
        socket.send(JSON.stringify(frame));
      } else socket.send(raw);
    });
  });

  const monitoring = await context.newPage();
  await monitoring.goto("/?workspace=monitoring");
  const scanner = monitoring.getByTestId("panel-tab-m-scanner");
  await scanner.click();
  await monitoring.getByRole("button", { name: /add panel/i }).click();
  await monitoring.getByRole("dialog", { name: "Add panel" }).getByRole("button", { name: /watchlist your pinned/i }).click();
  await monitoring.getByRole("button", { name: "Use this Watchlist" }).click();

  const badge = monitoring.getByRole("button", { name: /^Rank 1:.*US.NVDA/ });
  const row = monitoring.getByRole("row").filter({ hasText: "NVDA" })
    .filter({ has: monitoring.locator(".following-row-rank") });
  await expect(badge).toBeVisible();
  await expect(row.locator(".following-row-rank")).toHaveText("1");
  await scanner.click();
  await badge.click();
  await expect(row).toHaveAttribute("data-following-revealed", "");

  await badge.dblclick();
  await expect(monitoring.getByRole("dialog", { name: "Main Link Group" })).toBeVisible();
  await monitoring.getByRole("button", { name: "Blue group" }).click();
  await expect(monitoring.getByRole("button", { name: "Main · Blue" })).toBeVisible();
  expect(loaded).toEqual([]);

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
