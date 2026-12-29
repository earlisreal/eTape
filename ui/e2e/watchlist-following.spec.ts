import { expect, test } from "@playwright/test";
import type { Workspace } from "../src/chrome/workspace";

test("Watchlist pages drive their Monitoring charts and survive reopening the workspace", async ({ context, page: launcher }) => {
  test.setTimeout(90_000);
  await context.addInitScript(() => localStorage.setItem("etape.venueSetupHidden", "1"));
  let symbols = ["NVDA", "AAPL", "TSLA", "MSFT", "AMD", "META", "AMZN", "GOOG", "QQQ", "SPY"];
  let savedChartSymbols: string[] = [];
  let savedPage: number | undefined;
  let holdMembership = false;
  let scannerWorkspace: string | null = null;
  let watchlistWorkspace: string | null = null;
  await context.routeWebSocket("**/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.name === "SetConfig" && frame.args.key === `workspace.${watchlistWorkspace}`) {
        const workspace = frame.args.value as Workspace;
        savedPage = workspace.scannerSync?.watchlistPage;
        savedChartSymbols = workspace.panels.flatMap((panel) =>
          panel.panelId === "chart" && typeof panel.settings.symbol === "string" ? [panel.settings.symbol.slice(3)] : []);
      }
      server.send(raw);
    });
    server.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.kind === "delta" && frame.topic?.startsWith("md.")) return;
      if (frame.topic === "sys.session" && frame.payload) {
        frame.payload.mode = "live";
        socket.send(JSON.stringify(frame));
      } else if (frame.topic === "watchlist.rows") {
        if (holdMembership) return;
        frame.payload.symbols = symbols.map((symbol) => `US.${symbol}`);
        socket.send(JSON.stringify(frame));
      } else if (frame.topic === "scanner.rank" && frame.payload.scannerId === `${scannerWorkspace}/m-scanner`) {
        frame.payload.rows = frame.payload.rows.slice(0, 1);
        socket.send(JSON.stringify(frame));
      } else socket.send(raw);
    });
  });

  await launcher.goto("/");
  const openMonitor = async (name: string) => {
    await launcher.bringToFront();
    await launcher.getByRole("button", { name: /New window/ }).click();
    await launcher.getByLabel("Workspace name").fill(name);
    await launcher.getByLabel("Starting layout").selectOption("monitoring");
    const popup = launcher.waitForEvent("popup");
    await launcher.getByRole("button", { name: "Create new" }).click();
    const window = await popup;
    await expect(window.getByRole("button", { name: "Follow Scanner" })).toBeVisible();
    return window;
  };
  const addWatchlist = async (window: typeof launcher) => {
    await window.getByTestId("panel-tab-m-scanner").click();
    await window.getByRole("button", { name: /add panel/i }).click();
    await window.getByRole("dialog", { name: "Add panel" }).getByRole("button", { name: /watchlist your pinned/i }).click();
    await window.getByRole("button", { name: "Use this Watchlist" }).click();
  };
  const page = await openMonitor("Watchlist desk");
  watchlistWorkspace = new URL(page.url()).searchParams.get("workspace");
  const scanner = await openMonitor("Scanner desk");
  scannerWorkspace = new URL(scanner.url()).searchParams.get("workspace");
  expect(scannerWorkspace).not.toBe(watchlistWorkspace);
  const scannerSwitch = scanner.getByRole("button", { name: "Following", exact: true });
  const scannerFollow = scanner.getByTestId("scanner-header-controls").getByRole("button", { name: "Follow Scanner" });
  await expect(scannerFollow.getByText("Follow Scanner")).toBeVisible();
  await scannerFollow.click();
  await expect(scannerSwitch).toHaveAttribute("aria-pressed", "true");
  await expect(scannerFollow.getByText("ON", { exact: true })).toBeVisible();
  await scannerFollow.click();
  await expect(scannerSwitch).toHaveAttribute("aria-pressed", "false");
  await expect(scannerFollow.getByText("OFF", { exact: true })).toBeVisible();
  await scannerSwitch.click();
  await expect(scannerFollow.getByText("ON", { exact: true })).toBeVisible();
  await page.bringToFront();
  await addWatchlist(page);
  const following = page.getByRole("button", { name: "Following", exact: true });
  const pager = page.getByRole("group", { name: "Watchlist pages" });
  const counter = pager.getByRole("status");
  const previous = pager.getByRole("button", { name: "Previous Watchlist page" });
  const next = pager.getByRole("button", { name: "Next Watchlist page" });
  const charts = page.locator(".dv-groupview")
    .filter({ has: page.getByTestId("chart-host") }).getByTestId("panel-symbol");
  const expectSymbols = (expected: string[]) => expect.poll(() => [...savedChartSymbols].sort()).toEqual([...expected].sort());
  await expect(following).toHaveAttribute("aria-pressed", "true");
  await expect(counter).toHaveText("1 / 3");
  await expect(charts).toHaveCount(4);
  await expectSymbols(symbols.slice(0, 4));

  await previous.click();
  await expect(counter).toHaveText("3 / 3");
  await expectSymbols(symbols.slice(8));
  await next.click();
  await expect(counter).toHaveText("1 / 3");
  await expectSymbols(symbols.slice(0, 4));

  await next.click();
  await expect(counter).toHaveText("2 / 3");
  await expectSymbols(symbols.slice(4, 8));
  await next.click();
  await expect(counter).toHaveText("3 / 3");
  await expect(page.getByTitle("Following 2/4")).toBeVisible();
  await expectSymbols(symbols.slice(8));

  await following.click();
  await expect(pager).toHaveCount(0);
  await expectSymbols(symbols.slice(8));
  await following.click();
  await expect(counter).toHaveText("3 / 3");
  await page.getByTestId("panel-tab-m-scanner").click();
  await page.getByRole("button", { name: "Follow Scanner" }).click();
  await expect(pager).toHaveCount(0);
  await page.getByTestId(/^panel-tab-watchlist-/).click();
  await page.getByRole("button", { name: "Use this Watchlist" }).click();
  await expect(counter).toHaveText("3 / 3");
  await expectSymbols(symbols.slice(8));

  holdMembership = true;
  await page.reload();
  await expect(page.getByTitle("Waiting for Watchlist")).toBeVisible();
  await expect(charts.filter({ hasText: "QQQ" })).toHaveCount(1);
  await expect(pager).toHaveCount(0);
  await expect(following).toHaveAttribute("aria-pressed", "true");
  holdMembership = false;
  await page.reload();
  await expect(counter).toHaveText("3 / 3");
  await previous.click();
  await expectSymbols(symbols.slice(4, 8));
  await next.click();
  await expectSymbols(symbols.slice(8));

  // The list shrinks while the desk is closed. The same two symbols are now on page 2.
  symbols = symbols.slice(4);
  await page.reload();
  await expect(counter).toHaveText("2 / 2");
  await expect.poll(() => savedPage).toBe(2);
  await expectSymbols(symbols.slice(4));
  await scanner.bringToFront();
  await expect(scannerSwitch).toContainText("Scanner");
  await expect(scannerSwitch).toHaveAttribute("aria-pressed", "true");
  await expect(scanner.getByRole("group", { name: "Watchlist pages" })).toHaveCount(0);
  await addWatchlist(scanner);
  await expect(scanner.getByRole("group", { name: "Watchlist pages" }).getByRole("status")).toHaveText("1 / 2");
  await expect(counter).toHaveText("2 / 2");
});
