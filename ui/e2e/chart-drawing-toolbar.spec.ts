import { expect, test } from "@playwright/test";
import { WORKSPACE_LAYOUT_VERSION, type Workspace } from "../src/chrome/workspace";
import type { ClientMessage, ServerMessage } from "../src/wire/contract";

test("saved drawing toolbars stay usable when chart panes shrink", async ({ page }) => {
  await page.setViewportSize({ width: 2000, height: 740 });
  await page.addInitScript(() => localStorage.setItem("etape.venueSetupHidden", "1"));
  const workspace = "e2e-drawing-toolbar";
  const key = `workspace.${workspace}`;
  const position = { x: 640, y: 505 };
  let saved: Workspace = {
    name: workspace, layoutVersion: WORKSPACE_LAYOUT_VERSION, layout: null,
    panels: [
      { id: "short-chart", panelId: "chart", group: null, settings: { symbol: "US.AAPL", timeframe: "10s", drawingRailPos: position } },
      { id: "daily-chart", panelId: "chart", group: null, settings: { symbol: "US.AAPL", timeframe: "D" } },
    ],
  };
  await page.routeWebSocket("**/ws", socket => {
    const server = socket.connectToServer();
    socket.onMessage(raw => {
      const message = JSON.parse(raw.toString()) as ClientMessage;
      if (message.kind === "command" && (message.args as { key?: string } | undefined)?.key === key) {
        if (message.name === "SetConfig") saved = (message.args as { value: Workspace }).value;
        if (message.name === "SetConfig" || message.name === "GetConfig") {
          socket.send(JSON.stringify({ kind: "ack", corrId: message.corrId, status: "accepted", value: saved }));
          return;
        }
      }
      server.send(raw);
    });
    server.onMessage(raw => {
      const message = JSON.parse(raw.toString()) as ServerMessage;
      if (message.kind === "snapshot" && message.topic === "sys.session") {
        socket.send(JSON.stringify({ ...message, payload: { ...message.payload as object, mode: "live" } }));
      } else {
        socket.send(raw);
      }
    });
  });

  await page.goto(`/?workspace=${workspace}`);
  const headers = page.locator(".ledger-header--chart");
  await expect(headers).toHaveCount(2);
  const host = page.getByTestId("chart-host").first();
  const grip = host.getByRole("button", { name: "move toolbar" });
  const toggle = headers.first().getByRole("button", { name: "drawing tools" });
  const gripOffset = async () => {
    const outer = (await host.boundingBox())!;
    const inner = (await grip.boundingBox())!;
    return { x: Math.round(inner.x - outer.x), y: Math.round(inner.y - outer.y) };
  };
  await expect(grip).toBeVisible();
  const originalOffset = await gripOffset();
  expect(originalOffset.x).toBeGreaterThanOrEqual(position.x);
  expect(originalOffset.y).toBeGreaterThanOrEqual(position.y);

  await page.setViewportSize({ width: 480, height: 440 });
  const assertToolsFit = async () => {
    await expect.poll(() => grip.evaluate(node => {
      const rail = node.parentElement!;
      const bounds = rail.parentElement!.getBoundingClientRect();
      const controls = rail.querySelectorAll(':scope > :is(button, [role="button"])');
      return Array.from(controls).filter(control => {
        const box = control.getBoundingClientRect();
        return box.left < bounds.left - 1 || box.top < bounds.top - 1 || box.right > bounds.right + 1 || box.bottom > bounds.bottom + 1;
      }).map(control => control.getAttribute("aria-label"));
    })).toEqual([]);
    await host.getByRole("button", { name: "measure" }).click();
    await page.keyboard.press("Escape");
  };
  await assertToolsFit();
  await toggle.click();
  await expect(grip).toHaveCount(0);
  await toggle.click();
  await assertToolsFit();
  await host.getByRole("button", { name: "delete" }).click();
  const clearDialog = page.getByRole("dialog", { name: "Clear drawings" });
  await clearDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(clearDialog).toHaveCount(0);
  await expect.poll(() => saved.panels[0]?.settings.drawingToolsVisible).toBe(true);
  expect(saved.panels[0]?.settings.drawingRailPos).toEqual(position);

  await page.reload();
  await assertToolsFit();
  await expect(page.getByTestId("chart-host").nth(1).getByRole("button", { name: "measure" })).toBeVisible();
  await page.setViewportSize({ width: 2000, height: 740 });
  await expect.poll(gripOffset).toEqual(originalOffset);
  await headers.first().getByRole("button", { name: "timeframe 1m", exact: true }).click();
  await headers.nth(1).getByRole("button", { name: "timeframe 5m", exact: true }).click();
  await expect.poll(gripOffset).toEqual(originalOffset);
  await assertToolsFit();
});
