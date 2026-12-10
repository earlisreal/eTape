import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";

test("Lock Trading visibility persists across workspaces and Unlock Trading returns after Kill Switch", async ({ context, page }) => {
  let engine: WebSocketRoute | undefined;
  await page.routeWebSocket("**/ws", (socket) => { engine = socket.connectToServer(); });
  const second = await context.newPage();
  await page.goto("/?workspace=e2e-lock-trading");
  await second.goto("/?workspace=e2e-lock-trading-second");

  const lock = (workspace: Page) => workspace.getByRole("button", { name: "LOCK TRADING", exact: true });
  const unlock = (workspace: Page) => workspace.getByRole("button", { name: "UNLOCK TRADING", exact: true });
  const toggle = page.getByRole("checkbox", { name: "Show Lock Trading button" });
  const done = page.getByRole("button", { name: "Close settings" });
  const settings = page.getByRole("button", { name: "Settings", exact: true });

  await unlock(page).click();
  await expect(lock(second)).toBeVisible();
  await settings.click();
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await done.click();
  await expect(page.getByTestId("arm-chip")).toHaveCount(0);
  await expect(second.getByTestId("arm-chip")).toHaveCount(0);

  await second.reload();
  await second.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(second.getByRole("checkbox", { name: "Show Lock Trading button" })).not.toBeChecked();
  await second.getByRole("button", { name: "Close settings" }).click();
  await expect(second.getByTestId("arm-chip")).toHaveCount(0);

  expect(engine).toBeDefined();
  engine!.send(JSON.stringify({ kind: "command", name: "KillSwitch", corrId: "e2e-kill-trading", args: {} }));
  await expect(unlock(page)).toBeVisible();
  await expect(unlock(second)).toBeVisible();
  await unlock(second).click();
  await expect(page.getByTestId("arm-chip")).toHaveCount(0);
  await expect(second.getByTestId("arm-chip")).toHaveCount(0);

  await settings.click();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await done.click();
  await expect(lock(page)).toBeVisible();
  await expect(lock(second)).toBeVisible();
  await lock(page).click();
  await expect(unlock(second)).toBeVisible();
});
