import { test, expect, type Locator } from "@playwright/test";
import type { SerializedDockview } from "dockview";
import { WORKSPACE_LAYOUT_VERSION, type Workspace } from "../src/chrome/workspace";
import { TIMEFRAMES } from "../src/render/chart/barBucket";
import type { ClientMessage, ServerMessage } from "../src/wire/contract";

test("timeframe controls fit independently as the chart divider moves", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 740 });
  await page.addInitScript(() => localStorage.setItem("etape.venueSetupHidden", "1"));
  const workspace = "e2e-chart-timeframes";
  const key = `workspace.${workspace}`;
  let saved: Workspace = {
    name: workspace, layoutVersion: WORKSPACE_LAYOUT_VERSION, layout: null,
    panels: [
      { id: "resize-chart", panelId: "chart", group: null, settings: { symbol: "US.AMDLONGTICKER", timeframe: "1m", drawingToolsVisible: false } },
      { id: "wide-chart", panelId: "chart", group: null, settings: { symbol: "US.MSFT", timeframe: "5m" } },
    ],
  };
  const savedFirstWidth = () => {
    const root = (saved.layout as SerializedDockview | null)?.grid.root;
    return root?.type === "branch" ? Math.round(root.data[0].size) : undefined;
  };
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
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
    // Keep the supplied chart symbols and layout while the demo feed supplies data.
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
  const first = headers.nth(0);
  const second = headers.nth(1);
  const dropdown = first.getByRole("combobox", { name: "timeframe" });
  const buttons = (header: Locator) => header.getByRole("button", { name: /^timeframe / });
  const toolLabel = first.getByText("Indicators", { exact: true });
  await expect(buttons(first)).toHaveCount(10);
  await expect(buttons(second)).toHaveCount(10);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const chartHost = page.getByTestId("chart-host").first();
  const volumeLabel = chartHost.getByText("Vol", { exact: true });
  const turnoverLabel = chartHost.getByText("Turnover", { exact: true });
  const turnover = chartHost.getByTestId("legend-turnover");
  await expect(turnover).not.toBeEmpty();
  await expect.poll(async () => Math.abs((await volumeLabel.boundingBox())!.y - (await turnoverLabel.boundingBox())!.y)).toBeLessThan(2);

  const volume = chartHost.getByTestId("legend-vol");
  const volumeEye = chartHost.getByRole("button", { name: "hide resize-chart:VOLUME" });
  await expect(volume).not.toBeEmpty();
  await expect(volume).toHaveCSS("color", await turnover.evaluate(el => getComputedStyle(el).color));
  await volumeLabel.hover();
  await volumeEye.click();
  await expect(volume).toBeEmpty();
  await expect(turnoverLabel).toHaveCount(0);
  await volumeLabel.hover();
  await volumeEye.click();
  await expect(volume).not.toBeEmpty();
  await expect(turnover).not.toBeEmpty();

  const float = chartHost.getByTestId("legend-float");
  const open = chartHost.getByTestId("legend-o");
  await expect.poll(async () => (await volumeLabel.boundingBox())!.y - (await open.boundingBox())!.y).toBeGreaterThan(0);
  await expect.poll(async () => (await float.boundingBox())!.y - (await volumeLabel.boundingBox())!.y).toBeGreaterThan(0);
  await expect(chartHost.getByText(/AMDLONGTICKER · 1m/)).toHaveCount(0);
  const showFloat = page.getByRole("checkbox", { name: "Show Float" });
  const openChartSettings = first.getByRole("button", { name: "chart settings" });
  await expect(float).toBeVisible();
  await openChartSettings.click();
  await expect(showFloat).toBeChecked();
  await showFloat.uncheck();
  await page.getByRole("button", { name: "OK" }).click();
  await expect(float).toHaveCount(0);
  await expect(page.getByTestId("chart-host").nth(1).getByTestId("legend-float")).toBeVisible();
  await expect.poll(() => saved.panels[0].settings.chartSettings).toMatchObject({ showFloat: false });
  await openChartSettings.click();
  await expect(showFloat).not.toBeChecked();
  await showFloat.check();
  await page.getByRole("button", { name: "OK" }).click();
  await expect(float).toBeVisible();

  const resizeChart = async (width: number) => {
    const left = (await first.boundingBox())!;
    const right = (await second.boundingBox())!;
    await page.mouse.move(right.x, right.y + 140);
    await page.mouse.down();
    await page.mouse.move(right.x + width - left.width, right.y + 140, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => Math.round((await first.boundingBox())!.width)).toBe(width);
  };

  const firstWidthWithFullRow = await first.locator(".chart-header-controls").evaluate(toolbar => {
    const row = toolbar.querySelector(".chart-header-timeframes")!;
    const trailing = Array.from(toolbar.children).slice(1);
    const widthOfControls = trailing.reduce((width, control) => {
      const style = getComputedStyle(control);
      return width + control.getBoundingClientRect().width + parseFloat(style.marginLeft) + parseFloat(style.marginRight);
    }, row.getBoundingClientRect().width);
    const headerWidth = toolbar.closest(".ledger-header--chart")!.getBoundingClientRect().width;
    const remainingWidth = headerWidth - toolbar.getBoundingClientRect().width;
    return Math.ceil(widthOfControls + trailing.length * parseFloat(getComputedStyle(toolbar).columnGap) + remainingWidth);
  });

  for (const width of [firstWidthWithFullRow - 1, firstWidthWithFullRow, 533]) {
    await resizeChart(width);
    await expect(turnover).toBeVisible();
    const amount = (await turnover.boundingBox())!;
    const chart = (await page.getByTestId("chart-host").first().boundingBox())!;
    expect(amount.x).toBeGreaterThanOrEqual(chart.x);
    expect(amount.x + amount.width).toBeLessThanOrEqual(chart.x + chart.width);
    if (width < firstWidthWithFullRow) {
      await expect(dropdown).toBeVisible();
      await expect(buttons(first)).toHaveCount(0);
      await expect(toolLabel).toBeVisible();
    } else {
      await expect(buttons(first)).toHaveCount(10);
    }
    await expect(buttons(second)).toHaveCount(10);
  }

  await expect(dropdown.locator("option")).toHaveText([...TIMEFRAMES]);
  await dropdown.selectOption("1s");
  await expect(dropdown).toHaveValue("1s");
  await expect.poll(() => saved.panels.find(panel => panel.id === "resize-chart")?.settings.timeframe).toBe("1s");
  await dropdown.selectOption("D");
  await expect(dropdown).toHaveValue("D");

  // Exercise real clipping bounds, since the browser's visibility checks alone
  // also succeed for buttons cropped by an overflow-hidden parent.
  const controlsFit = () => first.evaluate(header => {
    const visible = Array.from(header.querySelectorAll<HTMLElement>("button, select"))
      .filter(control => getComputedStyle(control).visibility === "visible");
    return visible.every(control => {
      const clip = control.closest(".chart-header-controls") ?? header;
      const bounds = clip.getBoundingClientRect();
      const outer = header.getBoundingClientRect();
      const rect = control.getBoundingClientRect();
      return rect.left >= Math.max(bounds.left, outer.left) && rect.right <= Math.min(bounds.right, outer.right) + 0.01;
    });
  });

  await resizeChart(240);
  await expect(toolLabel).toBeHidden();
  await expect.poll(controlsFit).toBe(true);
  await resizeChart(200);
  await volumeLabel.hover();
  await expect.poll(async () => (await turnoverLabel.boundingBox())!.y - (await volumeLabel.boundingBox())!.y).toBeGreaterThan(8);
  await expect.poll(async () => Math.abs((await turnoverLabel.boundingBox())!.y - (await turnover.boundingBox())!.y)).toBeLessThan(2);
  const plot = chartHost.locator(".tv-lightweight-charts table tr").first().locator("td").nth(1);
  const plotBounds = (await plot.boundingBox())!;
  const wrappedAmount = (await turnover.boundingBox())!;
  expect(wrappedAmount.x + wrappedAmount.width).toBeLessThanOrEqual(plotBounds.x + plotBounds.width);
  await chartHost.getByRole("button", { name: "settings resize-chart:VOLUME" }).click();
  await page.getByRole("tab", { name: "Style" }).click();
  await expect(page.getByRole("checkbox", { name: "Show turnover" })).toBeChecked();
  await page.getByRole("button", { name: "Cancel" }).click();
  await resizeChart(100);
  await expect(dropdown).toBeVisible();
  await expect.poll(controlsFit).toBe(true);
  expect(await first.getByTestId("panel-symbol").evaluate(symbol => symbol.scrollWidth > symbol.clientWidth)).toBe(true);
  await first.getByRole("button", { name: "link group" }).focus();
  await page.keyboard.press("Tab");
  await expect(dropdown).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(first.getByRole("button", { name: "close panel" })).toBeFocused();

  await resizeChart(firstWidthWithFullRow + 12);
  const daily = first.getByRole("button", { name: "timeframe D" });
  await expect(daily).toHaveAttribute("aria-pressed", "true");
  await expect.poll(controlsFit).toBe(true);

  // Resizing the viewport covers a layout change that doesn't click away focus.
  await daily.focus();
  await page.setViewportSize({ width: 1080, height: 740 });
  await expect(dropdown).toBeFocused();
  await page.setViewportSize({ width: 1600, height: 740 });
  await expect(daily).toBeFocused();

  await expect.poll(() => saved.panels.find(panel => panel.id === "resize-chart")?.settings.timeframe).toBe("D");
  await expect.poll(savedFirstWidth).toBe(firstWidthWithFullRow + 12);
  await page.reload();
  await expect(daily).toHaveAttribute("aria-pressed", "true");

  await resizeChart(100);
  await expect.poll(savedFirstWidth).toBe(100);
  await page.reload();
  await expect.poll(async () => Math.round((await first.boundingBox())?.width ?? 0)).toBe(100);
  await expect(dropdown).toHaveValue("D");
  await expect.poll(controlsFit).toBe(true);
  expect(errors).toEqual([]);
});
