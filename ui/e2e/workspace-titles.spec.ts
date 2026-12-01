import { expect, test } from "@playwright/test";

test("workspace titles show saved names and follow renames across open windows", async ({ context, page: main }) => {
  await context.addInitScript(() => localStorage.setItem("etape.venueSetupHidden", "1"));
  await main.goto("/");
  await expect(main).toHaveTitle("eTape — Main");

  const newWindow = main.getByRole("button", { name: "New window" });
  for (const name of ["Monitoring", "Crypto Monitoring"]) {
    await newWindow.click();
    const [workspace] = await Promise.all([
      main.waitForEvent("popup"),
      main.getByRole("button", { name, exact: true }).click(),
    ]);
    await expect(workspace).toHaveTitle(`eTape — ${name}`);
    await workspace.close();
  }

  await newWindow.click();
  await main.getByLabel("Workspace name").fill("Momentum Desk");
  const [custom] = await Promise.all([
    main.waitForEvent("popup"),
    main.getByRole("button", { name: "Create new" }).click(),
  ]);
  await expect(custom).toHaveTitle("eTape — Momentum Desk");

  await newWindow.click();
  const customRow = main.locator(".workspace-row").filter({
    has: main.getByRole("button", { name: "Momentum Desk", exact: true }),
  });
  await customRow.getByRole("button", { name: "Rename" }).click();
  const windowDialog = main.getByRole("dialog", { name: "New window" });
  await windowDialog.getByLabel("Rename workspace").fill("Small Caps");
  await windowDialog.getByRole("button", { name: "Save" }).click();
  await expect(custom).toHaveTitle("eTape — Small Caps");
  await expect(main).toHaveTitle("eTape — Main");

  const catalogRequested = Promise.withResolvers<void>();
  const releaseCatalog = Promise.withResolvers<void>();
  await custom.routeWebSocket("**/ws", (socket) => {
    const engine = socket.connectToServer();
    socket.onMessage((raw) => {
      const message = JSON.parse(raw.toString());
      if (message.name === "GetConfig" && message.args.key === "windows.v1") {
        catalogRequested.resolve();
        void releaseCatalog.promise.then(() => engine.send(raw));
      } else {
        engine.send(raw);
      }
    });
  });
  await custom.reload();
  await catalogRequested.promise;
  await expect(custom).toHaveTitle("eTape");
  releaseCatalog.resolve();
  await expect(custom).toHaveTitle("eTape — Small Caps");
});
