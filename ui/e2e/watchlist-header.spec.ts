import { expect, test } from "@playwright/test";
import type { SerializedDockview } from "dockview";
import { WORKSPACE_LAYOUT_VERSION, type Workspace } from "../src/chrome/workspace";
import type { WatchlistRowsPayload } from "../src/gen/wsmsg";

test("Watchlist adds symbols from the header at full and compact widths", async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 650 });
  await page.addInitScript(() => localStorage.setItem("etape.venueSetupHidden", "1"));
  const name = "watchlist-header-fixture";
  const workspace: Workspace = {
    name, layoutVersion: WORKSPACE_LAYOUT_VERSION,
    panels: [
      { id: "watchlist", panelId: "watchlist", group: "red", settings: {} },
      { id: "alerts", panelId: "alerts", group: "red", settings: {} },
    ],
    layout: {
      grid: { root: { type: "branch", data: [
        { type: "leaf", data: { id: "left", views: ["watchlist"], activeView: "watchlist" }, size: 315 },
        { type: "leaf", data: { id: "right", views: ["alerts"], activeView: "alerts" }, size: 525 },
      ], size: 840 }, width: 840, height: 600, orientation: "HORIZONTAL" },
      panels: {
        watchlist: { id: "watchlist", contentComponent: "watchlist", title: "Watchlist" },
        alerts: { id: "alerts", contentComponent: "alerts", title: "Alerts" },
      }, activeGroup: "left",
    },
  };
  const payload: WatchlistRowsPayload = { refreshedAt: null, session: "closed", symbols: [], rows: [] };
  const submitted: string[] = [];
  await page.routeWebSocket("**/ws", (socket) => {
    const server = socket.connectToServer();
    const snapshot = () => socket.send(JSON.stringify({ kind: "snapshot", topic: "watchlist.rows", payload }));
    socket.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.name === "GetConfig" && frame.args.key === `workspace.${name}`) {
        socket.send(JSON.stringify({ kind: "ack", corrId: frame.corrId, status: "accepted", value: workspace }));
      } else if (frame.name === "WatchlistAdd") {
        submitted.push(frame.args.symbol);
        payload.symbols.push(`US.${frame.args.symbol}`);
        socket.send(JSON.stringify({ kind: "ack", corrId: frame.corrId, status: "accepted" }));
        snapshot();
      } else server.send(raw);
    });
    server.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.topic === "watchlist.rows") snapshot();
      else if (frame.topic === "sys.session" && frame.payload) {
        // Keep the saved fixture layout as membership changes. All data still comes from the demo engine.
        frame.payload.mode = "live";
        socket.send(JSON.stringify(frame));
      }
      else socket.send(raw);
    });
  });

  await page.goto(`/?workspace=${name}`);
  const header = page.locator(".ledger-header--watchlist");
  const input = page.getByRole("textbox", { name: "add symbol to watchlist" });
  await expect(header.getByRole("textbox")).toBeVisible();
  await expect(header.getByText("Watchlist", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Add a symbol to start your watchlist")).toBeVisible();
  await input.click();
  await page.keyboard.type("MSFT");
  const field = (await input.boundingBox())!;
  await page.mouse.move(field.x + 4, field.y + field.height / 2);
  await page.mouse.down();
  await page.mouse.move(field.x + 40, field.y + field.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => input.evaluate((el: HTMLInputElement) => el.selectionEnd! - el.selectionStart!)).toBe(4);
  await input.press("Enter");
  await expect(page.getByRole("cell", { name: "MSFT", exact: true })).toBeVisible();
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
  await expect(page.getByRole("columnheader", { name: "Session Volume" })).toHaveAttribute("title", "Session Volume · Closed");

  await input.fill("AMD");
  const resizeWatchlist = async (width: number) => {
    const left = (await header.boundingBox())!;
    const right = (await page.locator(".dv-groupview").nth(1).boundingBox())!;
    await page.mouse.move(right.x, right.y + 120);
    await page.mouse.down();
    await page.mouse.move(right.x + width - left.width, right.y + 120, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => Math.round((await header.boundingBox())!.width)).toBe(width);
  };
  const plus = header.getByRole("button", { name: "Add symbol to watchlist" });
  await resizeWatchlist(156);
  const add = header.getByRole("textbox").or(plus);
  const following = header.getByRole("button", { name: "Use this Watchlist" });
  const settings = header.getByRole("button", { name: "Watchlist settings", exact: true });
  const close = header.getByRole("button", { name: "close panel" });
  for (const control of [add, following, settings, close]) await expect(control).toBeInViewport();
  const followingBounds = (await following.boundingBox())!;
  const settingsBounds = (await settings.boundingBox())!;
  expect(followingBounds.x + followingBounds.width).toBeLessThanOrEqual(settingsBounds.x);
  const closeBounds = (await close.boundingBox())!;
  const headerBounds = (await header.boundingBox())!;
  expect(closeBounds.x + closeBounds.width).toBeLessThanOrEqual(headerBounds.x + headerBounds.width);

  await resizeWatchlist(108);
  await expect(plus).toBeVisible();
  await expect(input).toHaveCount(0);
  await expect(settings).toBeInViewport();
  await expect(close).toBeInViewport();
  await plus.click();
  const popup = page.getByRole("dialog", { name: "Add a watchlist symbol" });
  await expect(popup).toBeVisible();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("AMD");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await input.pressSequentially("NVDA");
  await input.press("Enter");
  await expect(page.getByRole("cell", { name: "NVDA", exact: true })).toBeVisible();
  await expect(popup).toBeVisible();
  expect(submitted).toEqual(["MSFT", "AMD", "NVDA"]);
  await input.press("Escape");
  await expect(popup).toHaveCount(0);
  await expect(plus).toBeFocused();
  await plus.click();
  await settings.click();
  await expect(popup).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Watchlist columns" })).toBeVisible();

  const layout = workspace.layout as SerializedDockview;
  layout.grid.root = { type: "branch", data: [
    { type: "leaf", data: { id: "tabs", views: ["alerts", "watchlist"], activeView: "watchlist" }, size: 840 },
  ], size: 840 };
  layout.activeGroup = "tabs";
  await page.reload();
  await expect(page.getByRole("tab", { name: "Watchlist", exact: true })).toBeVisible();
  await expect(header.getByRole("textbox")).toBeVisible();

  layout.grid.root = { type: "branch", data: [
    { type: "leaf", data: { id: "right", views: ["alerts"], activeView: "alerts" }, size: 840 },
  ], size: 840 };
  layout.activeGroup = "right";
  await page.context().route("**/watchlist-test-popout.html", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><html><head></head><body></body></html>" }));
  layout.popoutGroups = [{
    data: { id: "popout", views: ["watchlist"], activeView: "watchlist" },
    url: "/watchlist-test-popout.html",
    position: { left: 0, top: 0, width: 120, height: 340 },
  }];
  const opened = page.waitForEvent("popup");
  await page.reload();
  const popout = await opened;
  await popout.setViewportSize({ width: 120, height: 340 });
  const popoutPlus = popout.getByRole("button", { name: "Add symbol to watchlist" });
  await popoutPlus.click();
  const popoutInput = popout.getByRole("textbox", { name: "add symbol to watchlist" });
  await expect(popoutInput).toBeFocused();
  await expect(popoutInput).toBeInViewport();
  await popoutInput.press("Escape");
  await expect(popoutPlus).toBeFocused();
});
