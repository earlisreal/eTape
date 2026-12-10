import { expect, test } from "@playwright/test";
import { WORKSPACE_LAYOUT_VERSION } from "../src/chrome/workspace";
import type { ClientMessage, ServerMessage } from "../src/wire/contract";

test("Global Risk remembers each mode and updates every workspace", async ({ context, page }) => {
  const second = await context.newPage();
  await page.goto("/?workspace=e2e-global-risk");
  await second.goto("/?workspace=e2e-global-risk-second");
  const risk = page.getByRole("button", { name: /^Chart Risk/ });
  const otherRisk = second.getByRole("button", { name: /^Chart Risk/ });
  const editor = page.getByRole("dialog", { name: "Global chart risk" });

  const openOrders = async () => {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Orders & hotkeys", exact: true }).click();
  };
  const addPreset = async () => {
    await page.getByTestId("add-template").click();
    await page.getByTestId("add-risk").click();
  };
  await openOrders();
  await addPreset();
  await expect(page.getByLabel(/^Stock risk source/)).toHaveValue("preset");
  await page.getByTestId("save").click();
  await expect(page.getByRole("dialog", { name: "Settings", exact: true })).toBeHidden();

  for (const [mode, value, summary] of [
    ["Dollar", "50", "$50"],
    ["CashPct", "0.15", "0.15% cash"],
    ["BuyingPowerPct", "0.1", "0.1% BP"],
  ] as const) {
    await risk.click();
    await editor.getByLabel("Risk mode").selectOption(mode);
    await editor.getByRole("spinbutton").fill(value);
    await editor.getByRole("button", { name: "Apply" }).click();
    await expect(risk).toContainText(summary);
    await expect(otherRisk).toContainText(summary);
  }

  await second.reload();
  await expect(otherRisk).toContainText("0.1% BP");
  await page.setViewportSize({ width: 600, height: 760 });
  await risk.click();
  await editor.getByLabel("Risk mode").selectOption("CashPct");
  await expect(editor.getByRole("spinbutton")).toHaveValue("0.15");
  await editor.getByLabel("Risk mode").selectOption("Dollar");
  await expect(editor.getByRole("spinbutton")).toHaveValue("50");
  const bounds = await editor.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(600);
  await page.keyboard.press("Escape");
  await expect(risk).toBeFocused();
  await expect(risk).toContainText("0.1% BP");

  await page.setViewportSize({ width: 1280, height: 800 });
  const manageRiskPresets = async () => {
    await risk.click();
    await editor.getByRole("button", { name: "Manage stock presets" }).click();
    await expect(editor).toBeHidden();
    await expect(page.getByRole("region", { name: "Orders & hotkeys" })).toBeVisible();
  };
  await risk.click();
  await expect(editor).toContainText("0 of 1 stock preset linked");
  await page.keyboard.press("Escape");
  await manageRiskPresets();
  await expect(page.getByLabel(/^Stock risk source/)).toHaveValue("preset");
  await addPreset();
  const sources = page.getByLabel(/^Stock risk source/);
  await expect(sources.nth(1)).toHaveValue("global");
  await sources.first().selectOption("global");
  await page.getByTestId("save").click();
  await expect(page.getByRole("dialog", { name: "Settings", exact: true })).toBeHidden();
  await otherRisk.click();
  await expect(second.getByRole("dialog", { name: "Global chart risk" })).toContainText("2 of 2 stock presets linked");
  await manageRiskPresets();
  await expect(page.getByLabel(/^Stock risk source/).first()).toHaveValue("global");
});

test("percentage estimates use the focused chart's execution account", async ({ page }) => {
  const workspace = "e2e-global-risk-account";
  await page.routeWebSocket("**/ws", (socket) => {
    const engine = socket.connectToServer();
    engine.onMessage((raw) => {
      const message = JSON.parse(raw.toString()) as ServerMessage;
      if ((message.kind === "snapshot" || message.kind === "delta") && message.topic === "exec.account") return;
      socket.send(raw);
    });
    socket.onMessage((raw) => {
      const message = JSON.parse(raw.toString()) as ClientMessage;
      if (message.kind === "command" && message.name === "GetConfig"
        && (message.args as { key: string }).key === `workspace.${workspace}`) {
        socket.send(JSON.stringify({ kind: "ack", corrId: message.corrId, status: "accepted", value: {
          name: workspace, layoutVersion: WORKSPACE_LAYOUT_VERSION, layout: null,
          panels: [{ id: "stock-chart", panelId: "chart", group: "green", settings: { symbol: "US.GLDN" } }],
          groups: { green: "US.GLDN" }, linkVenues: { green: "sim-paper" },
        } }));
        return;
      }
      if (message.kind === "command" && message.name === "SetAccountDemand"
        && (message.args as { panelId: string }).panelId === "global-chart-risk") {
        for (const [venue, availableCash, buyingPower] of [["other", 1000, 3000], ["sim-paper", 25000, 60000]]) {
          socket.send(JSON.stringify({ kind: "snapshot", topic: "exec.account",
            payload: { venue, availableCash, buyingPower, tsMs: Date.now() } }));
        }
      }
      engine.send(raw);
    });
  });
  await page.goto(`/?workspace=${workspace}`);
  await page.getByRole("tab", { name: "chart", exact: true }).click();
  await page.getByTestId("chart-host").first().click();
  await expect(page.getByTestId("hotkey-target-cue")).toHaveAttribute("data-state", "ready");
  await page.getByRole("button", { name: /^Chart Risk/ }).click();
  const editor = page.getByRole("dialog", { name: "Global chart risk" });
  await editor.getByLabel("Risk mode").selectOption("CashPct");
  await editor.getByRole("spinbutton").fill("0.2");
  await expect(editor).toContainText("$50.00 at $25,000.00 available cash · sim-paper");
  await editor.getByLabel("Risk mode").selectOption("BuyingPowerPct");
  await editor.getByRole("spinbutton").fill("0.2");
  await expect(editor).toContainText("$120.00 at $60,000.00 buying power · sim-paper");
});
