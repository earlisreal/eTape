import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { createServer } from "vite";
import { PNG } from "pngjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "chart-order-layout");
const server = await createServer({ configFile: false, root, esbuild: { jsx: "automatic" }, server: {
  host: "127.0.0.1", port: 0, fs: { allow: [path.resolve(root, "../..") ] },
} });
let browser;
try {
  await server.listen();
  const { port } = server.httpServer.address();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}`);
  await page.waitForFunction(() => window.repro?.ready);
  await page.waitForTimeout(100);

  const axisPage = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  const axisErrors = [];
  axisPage.on("pageerror", error => axisErrors.push(error.message));
  await axisPage.clock.setFixedTime(new Date("2026-10-23T10:42:00Z"));
  await axisPage.goto(`http://127.0.0.1:${port}/?axis-flicker`);
  await axisPage.waitForFunction(() => window.chartPanelProbe?.isReady());
  await axisPage.getByTestId("bar-close-timer").waitFor({ state: "visible" });
  for (const theme of ["light", "dark"]) {
    await axisPage.evaluate(theme => window.chartPanelProbe.setTheme(theme), theme);
    await axisPage.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
    for (const live of [false, true]) {
      const sizes = await axisPage.evaluate(async live => {
        for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame);
        const host = document.querySelector('[data-testid="chart-host"]');
        const sizes = [];
        for (let frame = 0; frame < 100; frame++) {
          if (live) window.chartPanelProbe.updateBar(frame);
          await new Promise(requestAnimationFrame);
          const cells = host.querySelector(".tv-lightweight-charts table").rows[0].cells;
          sizes.push({ plot: cells[1].getBoundingClientRect().width, axis: cells[2].getBoundingClientRect().width });
        }
        return sizes;
      }, live);
      assert.equal(new Set(sizes.map(size => size.axis)).size, 1, `${theme} ${live ? "live" : "idle"}: the price axis must not alternate widths`);
      assert.equal(new Set(sizes.map(size => size.plot)).size, 1, `${theme} ${live ? "live" : "idle"}: candles must not jump sideways`);
    }
  }
  assert.deepEqual(axisErrors, []);
  assert.deepEqual(await axisPage.evaluate(() => window.chartPanelProbe.errors), []);
  await axisPage.close();

  const mixedPage = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await mixedPage.clock.setFixedTime(new Date("2026-10-23T10:42:00Z"));
  await mixedPage.addInitScript(() => {
    window.stockAxisText = new Set();
    window.stockCursorText = new Set();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async text => { window.copiedStockPrice = text; } },
    });
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (value, ...args) {
      const axis = this.canvas.closest('[data-testid="chart-host"] .tv-lightweight-charts tr:first-child td:nth-child(3)');
      if (axis) {
        const canvases = axis.querySelectorAll("canvas");
        const target = this.canvas === canvases[canvases.length - 1] ? window.stockCursorText : window.stockAxisText;
        target.add(value);
      }
      return fillText.call(this, value, ...args);
    };
  });
  await mixedPage.goto(`http://127.0.0.1:${port}/?mixed-prices`);
  await mixedPage.waitForFunction(() => window.chartPanelProbe?.isReady());
  await mixedPage.waitForFunction(() => {
    const labels = [...window.stockAxisText];
    return labels.includes("1.000") && labels.some(text => /^0\.\d{4}$/.test(text))
      && labels.some(text => /^1\.\d{3}$/.test(text) && Number(text) > 1);
  });
  const mixedPlot = await mixedPage.locator('[data-testid="chart-host"] .tv-lightweight-charts tr:first-child td:nth-child(2)').boundingBox();
  const cursorX = mixedPlot.x + mixedPlot.width / 2;
  for (const [fraction, above] of [[0.25, true], [0.75, false]]) {
    const y = mixedPlot.y + mixedPlot.height * fraction;
    await mixedPage.evaluate(() => window.stockCursorText.clear());
    await mixedPage.mouse.move(cursorX, y);
    const cursorPrice = await mixedPage.waitForFunction(above => [...window.stockCursorText].find(text =>
      above ? /^1\.\d{3}$/.test(text) : /^0\.\d{4}$/.test(text)), above);
    await mixedPage.mouse.click(cursorX, y, { button: "right" });
    const displayedPrice = await cursorPrice.jsonValue();
    await mixedPage.getByText(`Copy price ${displayedPrice}`, { exact: true }).click();
    assert.equal(await mixedPage.evaluate(() => window.copiedStockPrice), displayedPrice);
  }
  await mixedPage.close();

  const measure = () => page.evaluate(() => window.repro.measure(280));
  const checkGesturePrice = async target => {
    const label = target.locator("[data-entry-preview-price]");
    assert(await label.isVisible(), "Holding the bound modifier must display the preview price");
    const price = await target.getByTestId("chart-order-entry-preview").getAttribute("data-price");
    assert.equal(await label.textContent(), Number(price).toFixed(Number(price) < 1 ? 4 : 3), "Preview label must show the snapped trigger price");
    const geometry = await label.evaluate(el => {
      const box = el.getBoundingClientRect(), host = el.closest('[data-testid="chart-host"]'), hostBox = host.getBoundingClientRect();
      const row = host.querySelector(".tv-lightweight-charts table").rows[0], style = getComputedStyle(el);
      return { top: box.top - hostBox.top, bottom: box.bottom - hostBox.top, left: box.left, right: box.right, hostRight: hostBox.right,
        gutterLeft: row.cells[row.cells.length - 1].getBoundingClientRect().left,
        height: box.height, fontSize: style.fontSize, fontWeight: style.fontWeight, paddingLeft: style.paddingLeft,
        center: (box.top + box.bottom) / 2 - hostBox.top, y: Number(host.dataset.orderCursorY), color: style.color, background: style.backgroundColor };
    });
    assert(geometry.top >= 0 && geometry.bottom <= (await target.getByTestId("chart-host").boundingBox()).height, "Preview price must stay inside the chart");
    assert(Math.abs(geometry.left - geometry.gutterLeft) < 1 && geometry.right <= geometry.hostRight && Math.abs(geometry.center - geometry.y) < 1, "Preview price must align with its line at the left edge of the price axis");
    assert.equal(geometry.color, "rgb(255, 255, 255)", "Preview price text must stay white");
    assert.equal(geometry.background, "rgb(8, 153, 129)", "BUY preview background must use its side color");
    assert.equal(geometry.fontSize, "12px");
    assert.equal(geometry.fontWeight, "400");
    assert.equal(geometry.height, 21);
    assert.equal(geometry.paddingLeft, "10px");
  };
  const measureCrosshair = target => target.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const row = document.querySelector(".tv-lightweight-charts table").rows[0];
    const canvases = [...row.querySelectorAll("canvas")];
    const width = Math.max(...canvases.map(canvas => canvas.width));
    const canvas = canvases.findLast(canvas => canvas.width === width);
    const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    const columns = new Array(canvas.width).fill(0);
    let maxRow = 0;
    for (let y = 0; y < canvas.height; y++) {
      let count = 0;
      for (let x = 0; x < canvas.width; x++) if (data[(y * canvas.width + x) * 4 + 3]) { count++; columns[x]++; }
      maxRow = Math.max(maxRow, count);
    }
    const maxColumn = Math.max(...columns), box = canvas.getBoundingClientRect();
    return { horizontal: maxRow > canvas.width / 3,
      verticalX: maxColumn > canvas.height / 5 ? box.left + columns.indexOf(maxColumn) * box.width / canvas.width : null };
  });
  const states = [await measure()];

  await page.evaluate(() => window.repro.setZoom({ from: 10, to: 70 }));
  const zoomed = await measure();
  assert.notDeepEqual(zoomed.range, states[0].range, "The scenario must exercise a manually zoomed chart");
  await page.evaluate(() => window.repro.resizePanel(640, 520));
  await page.waitForFunction(() => document.querySelector("[data-testid='chart-host']").clientWidth === 640);
  await page.waitForTimeout(100);
  const baseline = await measure();
  states.push(zoomed, baseline);

  for (let cycle = 0; cycle < 2; cycle++) {
    await page.keyboard.down("Shift");
    await page.mouse.move(350, 280);
    await page.waitForFunction(() => document.querySelector('[data-testid="chart-order-entry-preview"]').style.opacity === "1");
    const preview = await measure();
    assert.equal(await page.locator("[data-entry-line]").count(),1,"Modifier selection must show its own horizontal preview line");
    assert.equal(await page.locator("[data-entry-chip]").count(),0,"Modifier selection must have no preview price pill");
    await checkGesturePrice(page);
    assert((await page.getByTestId("chart-host").getAttribute("title")).includes("1 shares"),"Hover must expose order details");
    assert.equal(await page.getByTestId("chart-host").getAttribute("data-order-cursor-color"),"#089981");
    assert.equal(await page.evaluate(() => window.repro.crosshairOptions().horzLine.visible),false);
    assert.equal(await page.evaluate(() => window.repro.crosshairOptions().horzLine.labelVisible),false);
    assert.equal(await page.evaluate(() => window.repro.crosshairOptions().vertLine.color),"#787B86");
    if (cycle === 0) await page.waitForTimeout(350); // Let the 250ms route preview expire before clicking.
    await page.mouse.click(350, 280);
    assert.equal(await page.evaluate(() => window.repro.crosshairOptions().horzLine.visible),true,"Placement must restore the horizontal crosshair before modifier release");
    await page.keyboard.up("Shift");
    await page.locator("[data-order-group]").waitFor({ state: "attached" });
    const submitted = await measure();
    await page.getByRole("button", { name: "Cancel BUY 1 STOP-LIMIT" }).click();
    await page.waitForFunction(() => document.querySelectorAll("[data-order-group]").length === 0);
    const canceled = await measure();
    states.push(preview, submitted, canceled);
    assert.equal(preview.actualStop, preview.expectedStop, `Cycle ${cycle + 1}: preview STOP must match cursor price`);
    assert(Math.abs(preview.stopDrawnY - 280) <= 1, `Cycle ${cycle + 1}: snapped STOP must remain under cursor`);
    if (cycle === 1) {
      assert.equal(submitted.submittedStop, Number(preview.previewStopText), "Submitted STOP must match its displayed preview");
      assert(Math.abs(submitted.submittedLimit - submitted.submittedStop - 0.05) < 0.001, "LIMIT must retain the template's $0.05 cushion");
      assert(preview.previewDetailText.includes("limit 5.120"), "Preview tooltip must show the cushion-adjusted LIMIT");
    }
  }

  await page.evaluate(() => window.repro.seedFilledRiskEntry());
  const budgetStop = page.getByTestId("order-label-risk-stop");
  // The drawing layer clones the controls to interleave them with the native chart labels.
  const triangle = page.locator('[data-order-pill-visual="risk-stop"] button:first-child span:first-child');
  await triangle.waitFor({state: "visible"});
  assert.equal(await budgetStop.getAttribute("aria-description"), "Estimated risk 10% above budget");
  assert.equal(await page.locator('[data-order-ids="risk-stop"] [data-order-status]').textContent(), "");
  const {x: riskStopX, y: riskStopY} = await page.evaluate(() => window.repro.pointForPrice(4.80));
  const inBudgetY = await page.evaluate(() => window.repro.pointForPrice(4.85).y);
  await page.mouse.move(riskStopX, riskStopY);
  await page.mouse.down();
  await page.mouse.move(riskStopX, inBudgetY);
  await triangle.waitFor({state: "hidden"});
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await triangle.waitFor({state: "visible"});
  await page.evaluate(() => window.repro.finishOrder("risk-stop"));
  await budgetStop.waitFor({state: "detached"});

  await page.evaluate(() => {
    window.repro.addOrder("layout-limit", "LIMIT", 4.7);
    window.repro.addOrder("layout-stop", "STOP_LIMIT", 5.1);
  });
  await page.waitForFunction(() => document.querySelectorAll("[data-order-group]").length === 2);
  const multipleOrders = await measure();
  const kinds = await page.locator("[data-order-group]").evaluateAll(nodes => nodes.map(node => node.dataset.kind).sort());
  assert.deepEqual(kinds, ["limit", "stop-limit"], "Both LIMIT and STOP_LIMIT overlays must be covered");
  states.push(multipleOrders);
  const linePoint = await page.evaluate(() => window.repro.pointForPrice(4.7));
  const dragX = linePoint.x, dragY = linePoint.y;
  await page.mouse.move(dragX, dragY);
  assert.equal(await page.evaluate(({x,y}) => getComputedStyle(document.elementFromPoint(x,y)).cursor,{x:dragX,y:dragY}),"ns-resize","An editable line must expose a resize cursor");
  await page.mouse.down();
  await page.mouse.move(dragX, dragY - 16);
  await page.mouse.up();
  await page.waitForFunction(() => window.repro.lastReplace?.orderId === "layout-limit"
    && Number(document.querySelector('[data-order-ids="layout-limit"]')?.dataset.price) !== 4.7);
  const replacement = await measure();
  const replaceArgs = await page.evaluate(() => window.repro.lastReplace);
  assert.equal(replaceArgs.qty, 0, "Chart replacement must remain a price-only edit");
  states.push(replacement);
  await page.getByRole("button", { name: "Cancel BUY 1 LIMIT" }).click();
  await page.waitForFunction(() => document.querySelectorAll("[data-order-group]").length === 1);
  states.push(await measure());
  await page.getByRole("button", { name: "Cancel BUY 1 STOP-LIMIT" }).click();
  await page.waitForFunction(() => document.querySelectorAll("[data-order-group]").length === 0);
  states.push(await measure());

  await page.evaluate(() => {
    window.repro.addOrder("same-buy-a", "STOP_LIMIT", 5.0);
    window.repro.addOrder("same-buy-b", "STOP_LIMIT", 5.0);
    window.repro.addOrder("same-sell", "STOP_LIMIT", 5.0, "SELL");
    window.repro.addOrder("nearby-sell", "LIMIT", 5.01, "SELL");
  });
  await page.waitForFunction(() => document.querySelectorAll("[data-order-group]").length === 3);
  const chips = await page.locator("[data-order-chip]").evaluateAll(nodes => nodes.map(node => {
    const box = node.getBoundingClientRect();
    return { top:box.top,bottom:box.bottom,right:box.right,color:getComputedStyle(node).color,price:node.querySelector("[data-order-price]").textContent };
  }).sort((a,b) => a.top-b.top));
  assert(chips.every((chip,index) => !index || chip.top >= chips[index-1].bottom), "Same and neighboring price chips must remain individually clickable");
  assert(chips.some(chip => chip.price === "5.000 (2)" && chip.color === "rgb(8, 153, 129)"), "BUY chips must show only price and count, group only BUY orders and use chart green");
  assert(chips.some(chip => chip.price === "5.000" && chip.color === "rgb(242, 54, 69)"), "SELL chips must show only price, remain separate and use chart red");
  const axisHost = await page.getByTestId("chart-host").boundingBox();
  assert(chips.every(chip => Math.abs(chip.right - axisHost.x - axisHost.width) <= 1), "Working chips must sit on the right price axis");
  await page.getByTestId("order-label-same-buy-a").click();
  assert.equal(await page.getByRole("dialog",{name:"Choose chart order"}).count(),1,"Same-side count chip must retain its individual-order chooser");
  await page.getByRole("button",{name:"Close order chooser"}).click();
  await mkdir(path.resolve(root, "../.report"), { recursive: true });
  await page.screenshot({path:path.resolve(root,"../.report/chart-orders-compact.png")});
  await page.evaluate(() => ["same-buy-a","same-buy-b","same-sell","nearby-sell"].forEach(id => window.repro.finishOrder(id)));
  await page.waitForFunction(() => document.querySelectorAll("[data-order-group]").length === 0);

  await page.evaluate(() => {
    for (let i = 0; i < 100; i++) window.repro.addOrder(`wide-${i}`, "LIMIT", 5.0);
  });
  const wideGroup = page.locator('[data-order-group][data-order-ids^="wide-"]');
  const widePill = page.locator('[data-order-pill-visual^="wide-"]');
  await widePill.waitFor();
  await page.mouse.move(0, 0);
  const wideBox = await widePill.boundingBox();
  const wideLine = wideGroup.locator('> div[aria-hidden="true"]:not([data-order-confirmed-line])');
  const wideLineBox = await wideLine.boundingBox();
  assert(wideBox.x + 6 < wideLineBox.x + wideLineBox.width, `The wide pill must extend into the horizontal line's bounds: ${JSON.stringify({wideBox,wideLineBox})}`);
  const pillWithLine = PNG.sync.read(await page.screenshot({clip:wideBox}));
  await wideLine.evaluate(el => { el.style.visibility = "hidden"; });
  const pillWithoutLine = PNG.sync.read(await page.screenshot({clip:wideBox}));
  assert(pillWithLine.data.equals(pillWithoutLine.data), "The horizontal order line must be hidden behind the entire resting pill");
  await page.evaluate(() => {
    for (let i = 0; i < 100; i++) window.repro.finishOrder(`wide-${i}`);
  });
  await page.waitForFunction(() => document.querySelectorAll("[data-order-group]").length === 0);

  await page.evaluate(() => {
    window.repro.addOrder("priority-buy", "LIMIT", 5.0);
    window.repro.addOrder("priority-sell", "STOP_LIMIT", 4.7, "SELL");
    window.repro.setTimerPrice(5.0);
  });
  const priorityPill = page.locator('[data-order-pill-visual="priority-buy"]');
  await priorityPill.waitFor();
  assert(await priorityPill.isVisible(), await priorityPill.evaluate(el => el.outerHTML));
  const pixelAtPill = async (target = page, pill = priorityPill) => {
    const box = await pill.boundingBox();
    const axisLeft = await target.getByTestId("chart-host").evaluate(host => {
      const row = host.querySelector(".tv-lightweight-charts table").rows[0];
      return row.cells[row.cells.length - 1].getBoundingClientRect().left;
    });
    const png = PNG.sync.read(await target.screenshot());
    const offset = (Math.floor(box.y + box.height - 4) * png.width + Math.floor(Math.max(box.x + 3, axisLeft + 4))) * 4;
    return [...png.data.subarray(offset, offset + 3)];
  };
  await page.mouse.move(0, 0);
  await page.waitForTimeout(50);
  assert.deepEqual(await pixelAtPill(), [242,54,69], "The timer must paint over a resting order pill");
  const priorityPoint = await page.evaluate(() => window.repro.pointForPrice(5.0));
  await page.mouse.move(priorityPoint.x, priorityPoint.y);
  await page.waitForTimeout(50);
  await page.screenshot({ path:path.resolve(root,"../.report/chart-priority-native.png") });
  assert.deepEqual(await pixelAtPill(), [19,23,34], "The native crosshair price must paint over the resting pill and timer");
  await page.keyboard.down("Shift");
  await page.waitForTimeout(50);
  assert.deepEqual(await pixelAtPill(), [8,153,129], "The colored preview must paint over the resting pill and timer");
  await page.keyboard.up("Shift");
  await page.getByTestId("order-label-priority-buy").hover();
  await page.waitForTimeout(50);
  const foreground = await pixelAtPill();
  assert(foreground[0] < 50 && foreground[1] < 50 && foreground[2] < 60, "Hover must reveal the whole pill above other labels");
  assert.equal(await page.evaluate(() => {
    const box = document.querySelector('[data-testid="order-label-priority-buy"]').getBoundingClientRect();
    return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.dataset.testid;
  }), "order-label-priority-buy", "The visible pill must retain its real input target");
  await page.mouse.move(priorityPoint.x, priorityPoint.y);
  await page.mouse.down();
  assert.equal(await priorityPill.evaluate(el => el.style.zIndex), "11", "Dragging the plot line must promote its pill");
  await page.mouse.move(priorityPoint.x, priorityPoint.y - 12);
  await page.waitForTimeout(30);
  assert.equal(await priorityPill.textContent(), await page.locator('[data-order-ids="priority-buy"] [data-order-chip]').textContent(), "The graphic must mirror the proposed order price");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await priorityPill.evaluate(el => el.style.zIndex), "1", "Canceling a plot drag must restore resting priority");
  await page.keyboard.press("Tab");
  await page.getByTestId("order-label-priority-buy").focus();
  assert.equal(await priorityPill.evaluate(el => el.style.zIndex), "11", "Keyboard focus must reveal a covered pill");
  await page.getByTestId("chart-host").focus();
  assert.equal(await priorityPill.evaluate(el => el.style.zIndex), "1", "Leaving keyboard focus must restore resting priority");
  const axisHandle = await page.getByTestId("order-label-priority-buy").boundingBox();
  await page.mouse.move(axisHandle.x + axisHandle.width / 2, axisHandle.y + axisHandle.height / 2);
  await page.mouse.down();
  await page.mouse.move(axisHandle.x + axisHandle.width / 2, axisHandle.y + axisHandle.height / 2 - 12);
  await page.mouse.up();
  await page.waitForTimeout(50);
  assert.equal(await priorityPill.evaluate(el => el.style.zIndex), "11", "Release over the replaced pill must retain ordinary hover priority");
  await page.mouse.move(0, 0);
  assert.equal(await priorityPill.evaluate(el => el.style.zIndex), "1", "Leaving the released pill must end its hover priority");
  const bounds = await page.locator('[data-order-ids="priority-buy"] [data-order-chip]').boundingBox();
  assert.deepEqual(await priorityPill.boundingBox(), bounds, "Graphic and control bounds must agree");
  await page.screenshot({ path: path.resolve(root, "../.report/chart-price-label-priority.png") });
  await page.evaluate(() => { window.repro.setTimerPrice(null); ["priority-buy","priority-sell"].forEach(id => window.repro.finishOrder(id)); });
  await page.waitForFunction(() => document.querySelectorAll("[data-order-group]").length === 0);

  await page.evaluate(() => window.repro.addOrder("pending-cancel", "LIMIT", 5.0));
  await page.locator('[data-testid="order-label-pending-cancel"]').waitFor();
  await page.evaluate(() => window.repro.setNextCancelBehavior("pending"));
  await page.getByRole("button", { name: "Cancel BUY 1 LIMIT" }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Cancel BUY 1 LIMIT"]')?.disabled);
  assert.equal(await page.locator("[data-order-group]").count(), 1, "Pending cancel must retain the marker");
  states.push(await measure());
  await page.evaluate(() => window.repro.resolvePendingCancel());
  await page.waitForFunction(() => document.querySelectorAll("[data-order-group]").length === 0);

  await page.evaluate(() => window.repro.addOrder("rejected-cancel", "LIMIT", 5.0));
  await page.locator('[data-testid="order-label-rejected-cancel"]').waitFor();
  await page.evaluate(() => window.repro.setNextCancelBehavior("rejected"));
  await page.getByRole("button", { name: "Cancel BUY 1 LIMIT" }).click();
  await page.waitForFunction(() => document.querySelector(".chart-order-announcement")?.textContent.includes("Cancel rejected"));
  assert.equal(await page.locator("[data-order-group]").count(), 1, "Rejected cancel must retain the marker");
  states.push(await measure());
  await page.evaluate(() => window.repro.finishOrder("rejected-cancel"));
  await page.waitForFunction(() => document.querySelectorAll("[data-order-group]").length === 0);

  await page.evaluate(() => window.repro.addOrder("unknown-cancel", "LIMIT", 5.0));
  await page.locator('[data-testid="order-label-unknown-cancel"]').waitFor();
  await page.evaluate(() => window.repro.setNextCancelBehavior("unknown"));
  await page.getByRole("button", { name: "Cancel BUY 1 LIMIT" }).click();
  await page.waitForFunction(() => document.querySelector(".chart-order-announcement")?.textContent.includes("Cancel outcome unknown"));
  assert.equal(await page.locator("[data-order-group]").count(), 1, "Unknown cancel must retain the marker");
  states.push(await measure());
  await page.evaluate(() => window.repro.finishOrder("unknown-cancel"));
  await page.waitForFunction(() => document.querySelectorAll("[data-order-group]").length === 0);
  states.push(await measure());

  assert.equal(errors.length, 0, errors.join("\n"));
  assert(states.every(state => state.nativeOffset === 0), "Order changes must keep the native chart at the host origin");
  assert(states.every(state => state.axisClippedPx === 0), "Order changes must keep the full time axis visible");
  assert(states.every(state => state.panelAxisClippedPx === 0), "Order changes must keep the full time axis inside the panel body");
  const orderStates = states.slice(2);
  assert(orderStates.every(state => JSON.stringify(state.range) === JSON.stringify(baseline.range)), "Order changes must preserve the manually zoomed time viewport");
  assert(orderStates.every(state => Math.abs(state.candleY - baseline.candleY) <= 1), "Order changes must preserve the price scale");
  const beforeScale = await measure();
  const scaleHost = await page.getByTestId("chart-host").boundingBox();
  await page.mouse.move(scaleHost.x + scaleHost.width - 12, scaleHost.y + 60);
  await page.mouse.down();
  await page.mouse.move(scaleHost.x + scaleHost.width - 12, scaleHost.y + 100);
  await page.mouse.up();
  assert.notEqual((await measure()).candleY, beforeScale.candleY, "Native price-scale dragging must still work outside pill controls");

  const productionPage = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  const productionErrors = [];
  productionPage.on("pageerror", error => productionErrors.push(error.message));
  await productionPage.goto(`http://127.0.0.1:${port}/?production`);
  await productionPage.waitForFunction(() => window.chartPanelProbe?.isReady(), { timeout: 5000 }).catch(async error => {
    console.log("production startup diagnostic", await productionPage.evaluate(() => ({
      readyProbe: typeof window.chartPanelProbe, body: document.body.innerText.slice(0, 800),
      chartHost: !!document.querySelector('[data-testid="chart-host"]'), nativeChart: !!document.querySelector(".tv-lightweight-charts"),
    })));
    throw error;
  });
  await productionPage.waitForFunction(() => {
    const host = document.querySelector('[data-testid="chart-host"]');
    const native = host?.querySelector(".tv-lightweight-charts");
    const table = native?.querySelector("table");
    return !!table?.rows.length && table.rows[table.rows.length - 1].getBoundingClientRect().height > 0;
  });
  const measureProduction = () => productionPage.evaluate(() => {
    const host = document.querySelector('[data-testid="chart-host"]');
    const panel = host.closest('[data-testid="panel-body"]');
    const native = host.querySelector(".tv-lightweight-charts");
    const tables = native.querySelectorAll("table");
    const axis = tables[tables.length - 1].rows[tables[tables.length - 1].rows.length - 1];
    const hostBox = host.getBoundingClientRect(), nativeBox = native.getBoundingClientRect();
    const axisBox = axis.getBoundingClientRect(), panelBox = panel.getBoundingClientRect();
    return { nativeOffset: nativeBox.top - hostBox.top,
      axisClippedPx: Math.max(0, axisBox.bottom - hostBox.bottom),
      panelAxisClippedPx: Math.max(0, axisBox.bottom - panelBox.bottom),
      stopDrawnY: hostBox.top + Number(host.dataset.orderCursorY),
      markers: host.querySelectorAll("[data-order-group]").length };
  });
  const productionStates = [await measureProduction()];
  const hostBox = await productionPage.locator('[data-testid="chart-host"]').boundingBox();
  const cursor = { x: hostBox.x + hostBox.width * 0.55, y: hostBox.y + hostBox.height * 0.55 };
  await productionPage.mouse.move(cursor.x, cursor.y);
  await productionPage.keyboard.down("Shift");
  await productionPage.mouse.click(cursor.x, cursor.y); // No hover preview before the first click.
  await productionPage.keyboard.up("Shift");
  await productionPage.locator("[data-order-group]").waitFor({ state: "attached" });
  assert.equal(await productionPage.locator("[data-order-group]").count(), 1, "First Shift-click must submit exactly one order");
  productionStates.push(await measureProduction());
  await productionPage.getByRole("button", { name: "Cancel BUY 1 STOP-LIMIT" }).click();
  await productionPage.waitForFunction(() => document.querySelectorAll("[data-order-group]").length === 0);
  productionStates.push(await measureProduction());
  await productionPage.keyboard.down("Shift");
  await productionPage.mouse.move(cursor.x, cursor.y);
  await productionPage.waitForFunction(() => document.querySelector('[data-testid="chart-order-entry-preview"]')?.style.opacity === "1");
  await checkGesturePrice(productionPage);
  await productionPage.screenshot({ path: path.resolve(root, "../.report/chart-gesture-price-preview.png") });
  const productionPreview = await measureProduction();
  assert(Math.abs(productionPreview.stopDrawnY - cursor.y) <= 8, "ChartPanel STOP preview must remain under the cursor");
  await productionPage.waitForTimeout(350);
  await productionPage.mouse.click(cursor.x, cursor.y);
  await productionPage.keyboard.up("Shift");
  await productionPage.locator("[data-order-group]").waitFor({ state: "attached" });
  productionStates.push(await measureProduction());
  await productionPage.getByRole("button", { name: "Cancel BUY 1 STOP-LIMIT" }).click();
  await productionPage.waitForFunction(() => document.querySelectorAll("[data-order-group]").length === 0);
  productionStates.push(await measureProduction());
  assert.equal(productionErrors.length, 0, productionErrors.join("\n"));
  assert.equal(await productionPage.evaluate(() => window.chartPanelProbe.errors.length), 0, "ChartPanel scheduler must not report paint errors");
  assert(productionStates.every(state => state.nativeOffset === 0), "The production ChartPanel must keep its native chart at the host origin");
  assert(productionStates.every(state => state.axisClippedPx === 0 && state.panelAxisClippedPx === 0), "The production ChartPanel must keep its full time axis inside the panel");

  const measureRisk = () => productionPage.evaluate(() => {
    const host = document.querySelector('[data-testid="chart-host"]');
    const pane = host.querySelector(".tv-lightweight-charts table").rows[0];
    const bar = host.querySelector("[data-risk-bar]");
    const box = bar.getBoundingClientRect(), paneBox = pane.getBoundingClientRect(), style = getComputedStyle(bar);
    const readout = host.querySelector("[data-risk-readout]"), readoutBox = readout.getBoundingClientRect(), readoutStyle = getComputedStyle(readout);
    const arrow = host.querySelector("[data-risk-arrow]"), arrowPath = arrow.querySelector("path");
    const label = host.querySelector("[data-risk-preview-price]"), labelBox = label.getBoundingClientRect();
    const coordinates = (arrowPath.getAttribute("d") ?? "").split(" ");
    return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, height: box.height,
      paneTop: paneBox.top, paneBottom: paneBox.bottom, hostBottom: host.getBoundingClientRect().bottom,hostRight:host.getBoundingClientRect().right,
      gutterLeft: pane.cells[pane.cells.length - 1].getBoundingClientRect().left,
      background: style.backgroundColor, border: style.borderTopWidth, pointerEvents: style.pointerEvents, color: style.color,
      buttons: bar.querySelectorAll("button").length, fitsText: bar.scrollWidth <= bar.clientWidth, text: bar.innerText,
      readout:{visible:readoutStyle.display !== "none",text:readout.innerText,left:readoutBox.left,right:readoutBox.right,top:readoutBox.top,bottom:readoutBox.bottom,color:readoutStyle.color,
        background:readoutStyle.backgroundColor,border:readoutStyle.borderTopWidth,pointerEvents:readoutStyle.pointerEvents},
      arrow:{visible:getComputedStyle(arrow).display !== "none",x:Number(coordinates[1]),fromY:Number(coordinates[2]),toY:Number(coordinates[4]),fill:arrowPath.getAttribute("fill"),rectangles:arrow.querySelectorAll("rect").length},
      lineYs:["buy","sell"].map(side=>parseFloat(host.querySelector(`[data-risk-${side}]`).style.top)),
      label:{visible:getComputedStyle(label).display !== "none",text:label.textContent,color:getComputedStyle(label).color,
        background:getComputedStyle(label).backgroundColor,fontSize:getComputedStyle(label).fontSize,fontWeight:getComputedStyle(label).fontWeight,
        paddingLeft:getComputedStyle(label).paddingLeft,height:labelBox.height,left:labelBox.left,
        top:labelBox.top,bottom:labelBox.bottom,right:labelBox.right,buttons:label.querySelectorAll("button").length},
      chips:[...host.querySelectorAll("[data-risk-chip]")].filter(chip => getComputedStyle(chip).display !== "none").map(chip => {
        const box = chip.getBoundingClientRect(), button = chip.querySelector("[data-risk-price]");
        return {top:box.top,bottom:box.bottom,right:box.right,text:button.innerText,title:button.title,color:getComputedStyle(chip).color};
      }) };
  });
  const checkRisk = async () => {
    const risk = await measureRisk();
    assert(Math.abs(risk.bottom - (risk.paneBottom - 6)) <= 2, "Risk bar must float at the main pane bottom");
    assert(risk.top >= risk.paneTop && risk.right < risk.gutterLeft, "Risk bar must stay inside the plot and clear its price gutter");
    assert.equal(risk.background, "rgba(0, 0, 0, 0)", "Risk bar must be transparent");
    assert.equal(risk.border, "0px", "Risk bar must have no border");
    assert.equal(risk.pointerEvents, "none", "Risk bar must let chart pointer input pass through");
    assert.equal(risk.buttons, 0, "Routine instructions must not add a separate action bar");
    assert(risk.fitsText, "Risk text must wrap within a narrow chart");
    assert(!risk.text.includes("notional") && !risk.text.includes("Est. risk"), "Routine bottom instructions must stay compact");
    if (risk.readout.visible) {
      assert(risk.arrow.visible && risk.arrow.rectangles === 0 && risk.arrow.fill === "none", "Risk preview must use an unfilled arrow without a rectangle");
      assert(risk.readout.text.includes("shares · Est. risk"), "Shares and estimated risk must be visible beside the arrow");
      assert(risk.readout.left >= hostBox.x && risk.readout.right < risk.gutterLeft && risk.readout.top >= risk.paneTop && risk.readout.bottom <= risk.paneBottom,
        "Risk readout must stay within the main price pane");
      assert(risk.readout.background === "rgba(0, 0, 0, 0)" && risk.readout.border === "0px" && risk.readout.pointerEvents === "none", "Risk readout must remain transparent and pass pointer input through");
      assert(Math.abs(risk.arrow.fromY - risk.lineYs[0]) <= 1, "Risk arrow must begin at the actual BUY trigger");
      if (risk.chips.length === 2) assert(Math.abs(risk.arrow.toY - risk.lineYs[1]) <= 1, "Risk arrow must end at the actual SELL trigger, independently of spaced chips");
    }
    assert(risk.chips.every(chip => Math.abs(chip.right - risk.hostRight) <= 1), "Risk chips must align with the price axis");
    if (risk.label.visible) {
      assert(Math.abs(risk.label.left - risk.gutterLeft) <= 1 && risk.label.right <= risk.hostRight && risk.label.top >= risk.paneTop && risk.label.bottom <= risk.paneBottom,
        "The plain preview price must stay on the axis inside the main pane");
      const prospectiveY = await productionPage.getByTestId("chart-host").evaluate(host => Number(host.dataset.orderCursorY) + host.getBoundingClientRect().top);
      const boundedY = Math.max(risk.paneTop + 10.5, Math.min(prospectiveY, risk.paneBottom - 10.5));
      assert(Math.abs((risk.label.top + risk.label.bottom) / 2 - boundedY) <= 1, "Preview price must remain at its actual candidate price, even near selected pills");
      assert.equal(risk.label.color, "rgb(255, 255, 255)");
      assert.equal(risk.label.fontSize, "12px");
      assert.equal(risk.label.fontWeight, "400");
      assert.equal(risk.label.height, 21);
      assert.equal(risk.label.paddingLeft, "10px");
    }
    const geometry = await measureProduction();
    assert(geometry.nativeOffset === 0 && geometry.axisClippedPx === 0 && geometry.panelAxisClippedPx === 0,
      "Risk setup must preserve the native chart origin and full time axis");
    return risk;
  };
  await mkdir(path.resolve(root, "../.report"), { recursive: true });
  for (const theme of ["light", "dark"]) {
    await productionPage.evaluate(theme => window.chartPanelProbe.setTheme(theme), theme);
    await productionPage.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
    await productionPage.mouse.move(cursor.x, cursor.y);
    await productionPage.keyboard.down("Shift");
    await productionPage.waitForFunction(() => document.querySelector('[data-testid="chart-order-entry-preview"]')?.style.opacity === "1");
    await checkGesturePrice(productionPage);
    await productionPage.keyboard.up("Shift");
    await productionPage.mouse.move(cursor.x, hostBox.y + hostBox.height * 0.30);
    assert(await productionPage.evaluate(() => window.chartPanelProbe.startRisk()), "Risk setup must start in the active chart");
    await productionPage.getByTestId("chart-risk-entry").waitFor({ state: "visible" });
    const setup = await checkRisk();
    assert(setup.height <= 28, "Wide-chart setup should use two compact rows");
    assert.equal(setup.color, theme === "light" ? "rgb(23, 26, 30)" : "rgb(236, 231, 219)", "Risk text must follow the chart chrome theme");
    assert(setup.label.visible && setup.label.buttons === 0 && setup.chips.length === 0,"Initial BUY must have a plain price label and no placed pill");
    assert.equal(setup.label.background,"rgb(8, 153, 129)");
    for (const y of [setup.paneTop + 1, setup.paneBottom - 1]) {
      await productionPage.mouse.move(cursor.x, y);
      await productionPage.waitForTimeout(30);
      await checkRisk();
    }
    await productionPage.mouse.move(cursor.x, hostBox.y + hostBox.height * 0.30);
    if (theme === "dark") await productionPage.mouse.down();
    else await productionPage.mouse.click(cursor.x, hostBox.y + hostBox.height * 0.30);
    const selectedBuy = await productionPage.locator("[data-risk-price='buy']").boundingBox();
    await productionPage.mouse.move(cursor.x + 40, selectedBuy.y + selectedBuy.height / 2 + 3);
    await productionPage.waitForTimeout(50);
    assert.deepEqual(await pixelAtPill(productionPage, productionPage.locator('[data-order-pill-visual="buy"]')), [242,54,69],
      "The colored SELL preview must paint over the nearby resting BUY draft pill");
    await productionPage.mouse.move(cursor.x + 40, hostBox.y + hostBox.height * 0.50);
    await productionPage.waitForFunction(() => document.querySelector("[data-risk-readout]").innerText.includes("shares · Est. risk $"));
    const moving = await checkRisk();
    assert(moving.readout.text.startsWith("Long · "), "Auto must preview the long side on the stock chart before completion");
    assert.equal(moving.chips.length,1,"Live risk sizing must appear before selecting SELL");
    assert(moving.label.visible && moving.label.buttons === 0 && moving.label.background === "rgb(242, 54, 69)","SELL must preview a plain red price while retaining the selected BUY pill");
    assert(Math.abs(moving.lineYs[1] - hostBox.height * 0.50) <= 3,"The moving SELL line must follow its snapped trigger during both placement gestures");
    const crosshair = await measureCrosshair(productionPage);
    assert(!crosshair.horizontal,"Risk selection must hide the native horizontal crosshair");
    assert(Math.abs(crosshair.verticalX - cursor.x - 40) <= 2,"The native vertical crosshair must follow captured risk pointer moves");
    if (theme === "dark") await productionPage.screenshot({path:path.resolve(root,"../.report/chart-risk-entry-drag-preview.png")});
    assert(Math.abs(moving.arrow.x - (cursor.x - hostBox.x + 20)) <= 1,"Risk arrow must be centered between the BUY and candidate SELL X positions");
    await productionPage.mouse.move(cursor.x + 40, hostBox.y + hostBox.height * 0.60);
    await productionPage.waitForFunction(previous => document.querySelector("[data-risk-readout]").innerText !== previous,moving.readout.text);
    await productionPage.mouse.move(hostBox.x + hostBox.width - 5, hostBox.y + hostBox.height * 0.60);
    await productionPage.waitForFunction(() => document.querySelector("[data-risk-readout]").style.display === "none");
    assert.equal((await measureRisk()).label.visible,false,"The moving price label must hide outside the price pane");
    if (theme === "dark") {
      await productionPage.mouse.move(cursor.x + 40, hostBox.y + hostBox.height * 0.50);
      await productionPage.mouse.up();
    } else await productionPage.mouse.click(cursor.x + 40, hostBox.y + hostBox.height * 0.50);
    await productionPage.waitForFunction(() => document.querySelector("[data-risk-price='buy']").title.includes("planned shares"));
    const preview = await checkRisk();
    assert.equal(preview.label.visible,false,"Placed risk prices must use their pills instead of the plain preview label");
    assert((await measureCrosshair(productionPage)).horizontal,"Completing the risk pair must restore the native horizontal crosshair");
    assert(preview.readout.visible && preview.arrow.toY > preview.arrow.fromY,"Completed draft must retain its downward protective-SELL arrow and readout");
    assert.equal(preview.readout.color,setup.color,"Live risk text must follow the chart theme");
    assert(preview.chips.length === 2 && preview.chips[0].title.includes("BUY STOP-LIMIT") && preview.chips[1].title.includes("SELL STOP-LIMIT"), "Both compact risk chips must expose order details on hover");
    assert(preview.chips.every(chip => chip.title.includes("planned shares") && chip.title.includes("Held by eTape") && chip.title.includes("fees/execution risk excluded") && !chip.title.includes("est. risk")), "Tooltips must retain shares and custody without risk amounts");
    assert.deepEqual(preview.chips.map(chip => chip.color),["rgb(8, 153, 129)","rgb(242, 54, 69)"],"Risk draft colors must match submitted BUY/SELL chips");
    for (const side of ["buy", "sell"]) {
      const handle = productionPage.locator(`[data-risk-price='${side}']`);
      const graphic = productionPage.locator(`[data-order-pill-visual='${side}']`);
      const box = await handle.boundingBox();
      await productionPage.mouse.move(cursor.x, box.y + box.height / 2);
      await productionPage.waitForTimeout(50);
      assert.deepEqual(await pixelAtPill(productionPage, graphic), [19,23,34], `Native cursor price must cover the resting ${side} draft pill`);
      await handle.hover();
      await productionPage.waitForTimeout(50);
      assert.deepEqual(await pixelAtPill(productionPage, graphic), [12,16,23], `Hover must reveal the ${side} draft pill`);
      await handle.click();
      await handle.focus(); // Preserve pointer-origin focus before switching to the keyboard.
      await productionPage.mouse.click(cursor.x, box.y + box.height / 2);
      assert.equal(await graphic.evaluate(el => el.style.zIndex), "1", "Pointer interaction away from the pill must end keyboard-focus promotion");
      await productionPage.keyboard.press("ArrowUp");
      assert.equal(await graphic.evaluate(el => el.style.zIndex), "11", "Consumed keyboard edits must still promote their focused draft pill");
      assert.equal(await productionPage.locator('[data-order-pill-layer] [style*="z-index: 11"]').count(), 1, "Only one draft pill may be in front");
    }
    await productionPage.screenshot({ path: path.resolve(root, `../.report/chart-risk-entry-${theme}.png`) });
    await productionPage.keyboard.press("Enter");
    await productionPage.getByTestId("chart-risk-entry").waitFor({ state: "hidden" });
    assert((await productionPage.evaluate(() => window.chartPanelProbe.lastRiskSubmitted)).maxQty > 0, "Enter must submit the simulated pair");
  }

  const riskDraft = productionPage.getByTestId("chart-risk-entry");
  const chartMenu = productionPage.getByRole("button", { name: "Reset chart view" });
  const entryY = hostBox.y + hostBox.height * 0.30;
  const stopY = hostBox.y + hostBox.height * 0.50;
  for (const stage of ["armed", "first point", "drag", "preview"]) {
    assert(await productionPage.evaluate(() => window.chartPanelProbe.startRisk()), `Start Chart Risk Entry for ${stage}`);
    await riskDraft.waitFor({ state: "visible" });
    if (stage === "drag") {
      await productionPage.mouse.move(cursor.x, entryY);
      await productionPage.mouse.down();
      await productionPage.mouse.move(cursor.x, stopY);
      await productionPage.mouse.down({ button: "right" });
      assert(!(await riskDraft.isVisible()), "Pressing the right button during a drag must discard it immediately");
      await productionPage.mouse.up();
      await productionPage.mouse.up({ button: "right" });
    } else {
      if (stage !== "armed") await productionPage.mouse.click(cursor.x, entryY);
      if (stage === "preview") {
        await productionPage.mouse.click(cursor.x, stopY);
        await productionPage.waitForFunction(() => document.querySelector("[data-risk-price='buy']").title.includes("planned shares"));
      }
      await productionPage.mouse.click(cursor.x, stopY, { button: "right" });
    }
    assert(!(await riskDraft.isVisible()), `Right-click must discard the ${stage} draft`);
    assert.equal(await chartMenu.count(), 0, `Discarding the ${stage} draft must leave the chart menu closed`);
    await productionPage.mouse.click(cursor.x, stopY, { button: "right" });
    await chartMenu.waitFor({ state: "visible" });
    await productionPage.mouse.click(hostBox.x + 5, hostBox.y + 5);
    await chartMenu.waitFor({ state: "hidden" });
  }

  await productionPage.getByRole("button", { name: "indicators", exact: true }).click();
  await productionPage.getByRole("button", { name: "add MACD", exact: true }).click();
  await productionPage.evaluate(() => window.chartPanelProbe.startRisk(true));
  await productionPage.getByTestId("chart-risk-entry").waitFor({ state: "visible" });
  await productionPage.evaluate(() => {
    const shell = document.querySelector('[data-testid="panel-shell"]');
    shell.style.width = "320px";
    shell.style.height = "640px";
  });
  await productionPage.waitForFunction(() => document.querySelector('[data-testid="chart-host"]').clientWidth === 320);
  await productionPage.waitForTimeout(1100); // Risk layout also follows asynchronously resized indicator panes.
  await productionPage.waitForFunction(() => {
    const bar = document.querySelector("[data-risk-bar]").getBoundingClientRect();
    const pane = document.querySelector(".tv-lightweight-charts table").rows[0].getBoundingClientRect();
    return Math.abs(bar.bottom - (pane.bottom - 6)) <= 2;
  });
  const narrow = await checkRisk();
  assert(narrow.hostBottom - narrow.paneBottom > 100, "The narrow scenario must include a lower indicator pane");
  const narrowHost = await productionPage.getByTestId("chart-host").boundingBox();
  await productionPage.mouse.click(narrowHost.x + 100,narrow.paneTop + 100);
  await productionPage.mouse.click(narrowHost.x + 100,narrow.paneTop + 115);
  await productionPage.waitForFunction(() => document.querySelector("[data-risk-price='buy']").title.includes("planned shares"));
  const narrowChips = (await measureRisk()).chips.sort((a,b) => a.top-b.top);
  const marketPreview = await checkRisk();
  assert(marketPreview.readout.text.includes("RTH market"), "The readout must show the compact market cue");
  assert(marketPreview.chips[0].title.includes("Book level 10 outside regular hours"), "The entry pill must show its Book level");
  assert(marketPreview.chips[1].title.includes("Stop-limit outside regular hours")
    && marketPreview.chips[1].title.includes("Slippage can exceed the estimate"), "The stop pill must show its own execution policy");
  assert(narrowChips[1].top >= narrowChips[0].bottom,"Nearby draft prices must retain separate axis controls");
  const draftBuy = await productionPage.locator("[data-risk-price='buy']").boundingBox();
  const originalBuy = await productionPage.locator("[data-risk-price='buy']").textContent();
  await productionPage.mouse.move(draftBuy.x + draftBuy.width/2,draftBuy.y + draftBuy.height/2);
  await productionPage.mouse.down();
  await productionPage.mouse.move(draftBuy.x + draftBuy.width/2,draftBuy.y + draftBuy.height/2 - 10);
  await productionPage.mouse.up();
  assert.notEqual(await productionPage.locator("[data-risk-price='buy']").textContent(),originalBuy,"Risk axis handles must remain draggable when spaced apart");
  await productionPage.screenshot({ path: path.resolve(root, "../.report/chart-risk-entry-narrow.png") });
  const addStop = Number(await productionPage.locator("[data-risk-price='sell']").textContent());
  await productionPage.getByRole("button",{name:"Discard risk setup"}).first().click();
  await productionPage.getByTestId("chart-risk-entry").waitFor({ state: "hidden" });
  await productionPage.evaluate(price => window.chartPanelProbe.protectPosition(price - .05), addStop);
  await productionPage.evaluate(() => window.chartPanelProbe.startRisk());
  await productionPage.getByTestId("chart-risk-entry").waitFor({ state: "visible" });
  await productionPage.mouse.click(narrowHost.x + 100,narrow.paneTop + 100);
  await productionPage.mouse.click(narrowHost.x + 100,narrow.paneTop + 115);
  await productionPage.waitForFunction(() => document.querySelector("[data-risk-readout]").innerText.startsWith("Long +"));
  const addPreview = await checkRisk();
  assert(addPreview.readout.text.includes("total if filled") && addPreview.readout.text.includes("on first fill"), "An add must show combined shares and deferred shared-stop tightening");
  await productionPage.screenshot({ path: path.resolve(root, "../.report/chart-risk-position-add-narrow.png") });
  await productionPage.keyboard.press("Enter");
  await productionPage.getByTestId("chart-risk-entry").waitFor({ state: "hidden" });
  assert.equal((await productionPage.evaluate(() => window.chartPanelProbe.lastRiskSubmitted)).sharedEntryId, "risk-original", "An add must bind to the reviewed shared protection");

  async function findFixtureCandle(page, entry, stop) {
    const host = await page.getByTestId("chart-host").boundingBox();
    const detail = page.locator("[data-risk-detail]");
    await page.getByTestId("chart-risk-entry").waitFor({ state: "visible" });
    const y = host.y + host.height * .35;
    const previews = new Set();
    for (let x = host.x + host.width - 65; x > host.x + 300; x -= 4) {
      await page.mouse.move(x, y);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const preview = await detail.textContent();
      if (preview.includes(` · Stop ${stop} · `) && preview.endsWith(` · Entry ${entry}`)) return { x, y };
      previews.add(preview);
    }
    assert.fail(`Expected to find Entry ${entry} and Stop ${stop} while hovering. Saw: ${[...previews].slice(0, 5).join(" / ")}`);
  }
  const candlePage = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await candlePage.goto(`http://127.0.0.1:${port}/?candle-risk`);
  await candlePage.waitForFunction(() => window.chartPanelProbe?.isReady());
  const candleDirection = candlePage.locator("[data-risk-bar] [data-risk-direction]");
  await candleDirection.waitFor({ state: "hidden" });
  const candleHost = await candlePage.getByTestId("chart-host").boundingBox();
  await candlePage.mouse.move(candleHost.x + candleHost.width - 3, candleHost.y + 10);
  await candlePage.keyboard.press("Alt+Shift+u");
  await candleDirection.waitFor({ state: "visible" });
  assert.equal(await candlePage.locator("[data-risk-detail]").textContent(), "LONG · Hover over a candle · Esc cancel");
  const initialBadge = await candleDirection.boundingBox();
  assert(initialBadge.y > candleHost.y + candleHost.height / 2, "Keep the badge in the bottom readout");
  const longColor = await candleDirection.evaluate(el => getComputedStyle(el).color);
  await candlePage.keyboard.press("Escape");
  await candleDirection.waitFor({ state: "hidden" });
  await candlePage.keyboard.press("Alt+Shift+u");
  const candlePoint = await findFixtureCandle(candlePage, "4.620", "4.400");
  assert.equal((await candleDirection.boundingBox()).x, initialBadge.x, "Keep the badge anchored while hovering");
  assert.equal(await candlePage.locator("[data-risk-candle-label]").count(), 0, "Clear the floating pointer label");
  await candlePage.evaluate(() => window.chartPanelProbe.extendCandle(4.71));
  await candlePage.waitForFunction(() => document.querySelector("[data-risk-detail]").textContent.endsWith("Entry 4.720"));
  assert.equal(await candlePage.locator("[data-risk-stop-caption]").textContent(), " · Stop 4.400");
  await candlePage.mouse.click(candlePoint.x, candlePoint.y);
  await candlePage.waitForFunction(() => window.chartPanelProbe.lastRiskSubmitted?.buyStop === 4.72);
  await candleDirection.waitFor({ state: "hidden" });
  assert.equal(await candlePage.evaluate(() => window.chartPanelProbe.lastRiskSubmitted.sellStop), 4.40);
  await candlePage.keyboard.press("Alt+Shift+y");
  await candleDirection.waitFor({ state: "visible" });
  assert.equal(await candleDirection.textContent(), "SHORT");
  assert.notEqual(await candleDirection.evaluate(el => getComputedStyle(el).color), longColor);
  await candlePage.waitForFunction(() => document.querySelector("[data-risk-detail]").textContent.endsWith("Entry 4.400"));
  assert.equal(await candlePage.locator("[data-risk-stop-caption]").textContent(), " · Stop 4.740");
  await candlePage.waitForFunction(() => document.querySelector("[data-risk-status]").textContent.includes("SHORT WILL TRIGGER NOW"));
  await candlePage.mouse.click(candlePoint.x, candlePoint.y);
  await candlePage.waitForFunction(() => window.chartPanelProbe.lastRiskSubmitted?.side === "SHORT");
  await candleDirection.waitFor({ state: "hidden" });
  assert.equal(await candlePage.evaluate(() => window.chartPanelProbe.lastRiskSubmitted.sellStop), 4.74);
  assert.deepEqual(await candlePage.evaluate(() => window.chartPanelProbe.errors), []);
  await candlePage.close();

  const immediatePage = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await immediatePage.goto(`http://127.0.0.1:${port}/?immediate-risk`);
  await immediatePage.waitForFunction(() => window.chartPanelProbe?.isReady());
  await immediatePage.getByTestId("panel-shell").evaluate(shell => { shell.style.width = "340px"; });
  await immediatePage.waitForFunction(() => document.querySelector('[data-testid="chart-host"]').clientWidth === 340);
  const immediateHost = await immediatePage.getByTestId("chart-host").boundingBox();
  const stopPoint = { x: immediateHost.x + immediateHost.width * .65, y: immediateHost.y + immediateHost.height * .65 };
  await immediatePage.mouse.move(stopPoint.x, stopPoint.y);
  await immediatePage.keyboard.press("Alt+Shift+u");
  await immediatePage.waitForFunction(() => document.querySelector("[data-risk-detail]").textContent.includes("Entry 4.650"));
  const immediateDirection = immediatePage.locator("[data-risk-bar] [data-risk-direction]");
  assert.equal(await immediateDirection.textContent(), "BUY");
  const immediateStop = immediatePage.locator("[data-risk-stop-caption]");
  const buyBadge = await immediateDirection.boundingBox();
  const buyStop = await immediateStop.boundingBox();
  assert(buyStop.x >= buyBadge.x + buyBadge.width && Math.abs(buyStop.y - buyBadge.y) <= 2,
    "Keep the direction and stop together on a narrow chart");
  await immediatePage.evaluate(() => window.immediateRiskFixture.book(4.60, 4.62, "fresh bid and ask required"));
  await immediatePage.waitForFunction(() => document.querySelector("[data-risk-status]").textContent === "fresh bid and ask required");
  assert.equal(await immediateDirection.textContent(), "Select stop");
  assert.equal(await immediateStop.textContent(), "");
  await immediatePage.mouse.click(stopPoint.x, stopPoint.y);
  assert.deepEqual(await immediatePage.evaluate(() => window.immediateRiskFixture.orders), []);
  await immediatePage.evaluate(() => window.immediateRiskFixture.book(4.60, 4.62));
  await immediatePage.waitForFunction(() => document.querySelector("[data-risk-detail]").textContent.includes("Entry 4.650"));
  await immediatePage.evaluate(() => window.immediateRiskFixture.book(3.98, 4));
  await immediatePage.waitForFunction(() => document.querySelector("[data-risk-status]").textContent.includes("choose a direction again"));
  assert.equal(await immediateDirection.textContent(), "Select stop", "An invalidated Auto preview clears the side");
  await immediatePage.mouse.click(stopPoint.x, stopPoint.y);
  assert.deepEqual(await immediatePage.evaluate(() => window.immediateRiskFixture.orders), []);
  await immediatePage.mouse.move(stopPoint.x + 10, stopPoint.y);
  await immediatePage.waitForFunction(() => document.querySelector("[data-risk-detail]").textContent.includes("Entry 3.950"));
  assert.equal(await immediateDirection.textContent(), "SHORT");
  const reviewedStop = Number((await immediateStop.textContent()).match(/· Stop (\d+\.\d+)/)[1]);
  const reviewedBid = Number((reviewedStop - .12).toFixed(2));
  const reviewedAsk = Number((reviewedStop - .10).toFixed(2));
  const reviewedLast = Number((reviewedStop - .11).toFixed(2));
  await immediatePage.evaluate(([bid, ask, last]) => window.immediateRiskFixture.book(bid, ask, undefined, last),
    [reviewedBid, reviewedAsk, reviewedLast]);
  await immediatePage.waitForFunction(() => document.querySelector("[data-risk-detail]").textContent.includes(" · 909 shares"));
  assert.equal(await immediatePage.locator("[data-risk-status]").textContent(), "Est. loss at limits $154.53 · Above budget");
  await immediatePage.screenshot({ path: path.resolve(root, "../.report/chart-risk-immediate-narrow.png") });
  await immediatePage.evaluate(last => window.immediateRiskFixture.trade(last), Number((reviewedStop - .110141).toFixed(6)));
  await immediatePage.waitForFunction(() => document.querySelector("[data-risk-detail]").textContent.includes(" · 907 shares"));
  await immediatePage.evaluate(last => window.immediateRiskFixture.trade(last), reviewedLast);
  await immediatePage.waitForFunction(() => document.querySelector("[data-risk-detail]").textContent.includes(" · 909 shares"));
  await immediatePage.mouse.down();
  await immediatePage.evaluate(last => window.immediateRiskFixture.trade(last), Number((reviewedLast - .02).toFixed(2)));
  await immediatePage.waitForFunction(() => document.querySelector("[data-risk-detail]").textContent.includes(" · 769 shares"));
  await immediatePage.evaluate(([bid, ask, last]) => window.immediateRiskFixture.book(bid, ask, undefined, last),
    [reviewedBid + .01, reviewedAsk + .01, reviewedLast]);
  await immediatePage.waitForFunction(entry => document.querySelector("[data-risk-detail]").textContent.includes(`Entry ${entry}`),
    (reviewedBid - .02).toFixed(3));
  await immediatePage.mouse.up();
  await immediatePage.getByTestId("chart-risk-entry").waitFor({ state: "hidden" });
  const immediateOrders = await immediatePage.evaluate(() => window.immediateRiskFixture.orders);
  assert.equal(immediateOrders.length, 1);
  assert.equal(immediateOrders[0].risk.side, "SHORT");
  assert.equal(immediateOrders[0].risk.maxQty, 909, "Preserve the reviewed share ceiling after pointer press");
  assert.equal(immediateOrders[0].entryLimit, Number((reviewedBid - .03).toFixed(2)), "Send the reviewed entry limit");
  assert.equal(immediateOrders[0].cancelAfterMs, 2000);

  await immediatePage.evaluate(([bid, ask, last]) => window.immediateRiskFixture.book(bid, ask, undefined, last),
    [reviewedStop + .10, reviewedStop + .12, reviewedStop + .11]);
  await immediatePage.keyboard.press("Alt+Shift+y");
  await immediatePage.waitForFunction(() => document.querySelector("[data-risk-detail]").textContent.startsWith("BUY · Stop")
    && document.querySelector("[data-risk-detail-text]").textContent.includes(" · 909 shares"));
  assert.equal(await immediatePage.locator("[data-risk-status]").textContent(), "Est. loss at stop $136.35 · Above budget");
  await immediatePage.mouse.click(stopPoint.x + 10, stopPoint.y);
  await immediatePage.waitForFunction(() => window.immediateRiskFixture.orders.length === 2);
  const longOrder = await immediatePage.evaluate(() => window.immediateRiskFixture.orders[1]);
  assert.equal(longOrder.risk.maxQty, 909);
  assert.equal(longOrder.risk.sellCushion.bookLevel, 3);
  assert.equal(longOrder.entryLimit, Number((reviewedStop + .15).toFixed(2)));
  await immediatePage.close();

  const dailyPage = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await dailyPage.goto(`http://127.0.0.1:${port}/?candle-risk-daily`);
  await dailyPage.waitForFunction(() => window.chartPanelProbe?.isReady());
  await dailyPage.keyboard.press("Alt+Shift+u");
  const flatCandle = await findFixtureCandle(dailyPage, "4.530", "4.510");
  await dailyPage.mouse.click(flatCandle.x, flatCandle.y);
  await dailyPage.waitForFunction(() => window.chartPanelProbe.lastRiskSubmitted?.buyStop === 4.53);
  assert.equal(await dailyPage.evaluate(() => window.chartPanelProbe.lastRiskSubmitted.sellStop), 4.51);
  assert.deepEqual(await dailyPage.evaluate(() => window.chartPanelProbe.errors), []);
  await dailyPage.close();

  for (const scenario of ["auto-leverage", "auto-leverage-short", "mexc-live", "mexc-live-short"]) {
    const isLive = scenario.startsWith("mexc-live"), isShort = scenario.endsWith("-short");
    const perpetualPage = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    await perpetualPage.goto(`http://127.0.0.1:${port}/?${scenario}`);
    await perpetualPage.waitForFunction(() => window.chartPanelProbe?.isReady());
    const perpetualHost = await perpetualPage.getByTestId("chart-host").boundingBox();
    await perpetualPage.mouse.move(perpetualHost.x + 130, perpetualHost.y + 210);
    assert(await perpetualPage.evaluate(() => window.chartPanelProbe.startRisk()), "Auto leverage must start on the perpetual chart");
    await perpetualPage.mouse.down();
    await perpetualPage.mouse.move(perpetualHost.x + 180, perpetualHost.y + (isShort ? 140 : 280), { steps: 5 });
    await perpetualPage.mouse.up();
    const leverageReadout = perpetualPage.locator("[data-risk-readout]");
    await leverageReadout.waitFor({ state: "visible" });
    const readoutText = await leverageReadout.innerText();
    const review = /([\d,]+) contracts · Est\. risk .* USDT · (\d+)× Auto\nEst\. initial margin ([\d.]+) USDT/.exec(readoutText);
    assert(review, `Expected Auto leverage and margin in the chart preview, got ${readoutText}`);
    assert(Number(review[2]) > 1 && Number(review[2]) <= 10);
    assert(Number(review[3]) <= 300);
    if (isLive) {
      assert.equal(Number(review[2]), isShort ? 4 : 5, "Preview must use the selected MEXC side’s isolated leverage");
      assert.match(await perpetualPage.locator("[data-risk-status]").innerText(), /mexc-live LIVE.*eTape-held fair-price stop/);
    }
    await perpetualPage.keyboard.press("Enter");
    await perpetualPage.waitForFunction(() => window.chartPanelProbe.lastRiskSubmitted?.autoLeverage);
    const automatic = await perpetualPage.evaluate(() => window.chartPanelProbe.lastRiskSubmitted);
    assert.equal(automatic.venue, isLive ? "mexc-live" : "sim");
    assert.equal(automatic.side, isShort ? "SHORT" : "BUY");
    assert.equal(automatic.maxQty, Number(review[1].replaceAll(",", "")));
    assert.equal(automatic.leverage, Number(review[2]));
    {
      const side = isShort ? "COVER" : "SELL";
      const pending = perpetualPage.getByTestId("pending-protection-sim-risk");
      const pendingPrice = pending.getByTestId("order-label-sim-risk:protection");
      await perpetualPage.locator("[data-order-pill-visual]").filter({ hasText: `${side} PENDING` }).waitFor({ state: "visible" });
      assert.equal(Number(await pending.getAttribute("data-price")), automatic.stop);
      const priceBox = await pendingPrice.boundingBox();
      await perpetualPage.mouse.move(priceBox.x + priceBox.width / 2, priceBox.y + priceBox.height / 2);
      await perpetualPage.mouse.down();
      await perpetualPage.mouse.move(priceBox.x + priceBox.width / 2, priceBox.y + priceBox.height / 2 + (isShort ? -20 : 20), { steps: 5 });
      await perpetualPage.mouse.up();
      await perpetualPage.waitForFunction(() => window.chartPanelProbe.lastReplace?.pendingProtection);
      const changedStop = await perpetualPage.evaluate(() => window.chartPanelProbe.lastReplace);
      assert.equal(changedStop.expectedProtectionPrice, automatic.stop);
      assert.equal(changedStop.expectedStopPrice, automatic.trigger);
      assert(changedStop.qty > 0 && (isLive ? changedStop.qty <= automatic.maxQty : changedStop.qty < automatic.maxQty),
        `${scenario}: moving the stop farther away must preserve or reduce margin-limited size`);
      await perpetualPage.waitForFunction(price => Number(document.querySelector("[data-testid='pending-protection-sim-risk']")?.dataset.price) === price, changedStop.stopPrice);
      await perpetualPage.getByTestId("order-label-sim-risk").press(isShort ? "ArrowDown" : "ArrowUp");
      await perpetualPage.waitForFunction(() => window.chartPanelProbe.lastReplace?.orderId === "sim-risk" && !window.chartPanelProbe.lastReplace.pendingProtection);
      const changedTrigger = await perpetualPage.evaluate(() => window.chartPanelProbe.lastReplace);
      assert.equal(changedTrigger.stopPrice, Number((automatic.trigger + (isShort ? -.01 : .01)).toFixed(2)));
      assert.equal(changedTrigger.expectedProtectionPrice, changedStop.stopPrice);
      await perpetualPage.evaluate(() => window.chartPanelProbe.settleMexcEntry(2));
      await pending.waitFor({ state: "detached" });
      const stop = perpetualPage.getByTestId("order-label-sim-protection");
      await stop.waitFor({ state: "visible" });
      assert.match(await stop.getAttribute("title"), new RegExp(`${side} 2 contracts.*Reduce-only market close`, "s"));
      await stop.press(isShort ? "ArrowDown" : "ArrowUp");
      await perpetualPage.waitForFunction(() => window.chartPanelProbe.lastReplace?.orderId === "sim-protection");
      const movedStop = await perpetualPage.evaluate(() => window.chartPanelProbe.lastReplace);
      assert.equal(movedStop.expectedStopPrice, changedStop.stopPrice);
      assert.equal(movedStop.qty, 0);
    }
    await perpetualPage.close();
  }
  for (const venue of ["bingx-vst", "bingx-live"]) {
    const target = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    await target.goto(`http://127.0.0.1:${port}/?${venue}`);
    await target.waitForFunction(() => window.chartPanelProbe?.isReady());
    const host = await target.getByTestId("chart-host").boundingBox();
    const chartRisk = async stopY => {
      await target.mouse.move(host.x + 130, host.y + 210);
      assert(await target.evaluate(() => window.chartPanelProbe.startRisk()), `${venue}: start Chart Risk Entry`);
      await target.mouse.down();
      await target.mouse.move(host.x + 180, host.y + stopY, { steps: 5 });
      await target.mouse.up();
    };
    const account = venue === "bingx-vst" ? "VST" : "USDT";
    await chartRisk(280);
    const readout = target.locator("[data-risk-readout]");
    await target.waitForFunction(() => document.querySelector("[data-risk-readout]")?.textContent.includes("3× Auto"));
    assert.match(await readout.innerText(), new RegExp(`lots · Est\\. risk .* ${account} · 3× Auto`));
    await target.keyboard.press("Enter");
    await target.waitForFunction(() => window.chartPanelProbe.lastRiskSubmitted?.autoLeverage);
    await target.getByTestId("chart-risk-entry").waitFor({ state: "hidden" });
    await target.getByTestId("order-label-sim-risk").waitFor({ state: "visible" });
    assert.match(await target.getByTestId("order-label-sim-risk").getAttribute("title"), /ARMED/);
    const initial = await target.evaluate(() => window.chartPanelProbe.lastRiskSubmitted);
    assert.equal(initial.venue, venue);
    assert.equal(initial.leverage, 3);
    await target.evaluate(() => window.chartPanelProbe.showBingXPosition(4));
    const stop = target.getByTestId("order-label-sim-protection");
    await stop.waitFor({ state: "visible" });
    assert.match(await stop.getAttribute("title"), /SELL 4 lots.*Whole-position market close/s);
    await chartRisk(268);
    await target.waitForFunction(() => /4 existing \+ [1-9][\d,]* added/.test(document.querySelector("[data-risk-readout]")?.textContent ?? ""));
    await target.keyboard.press("Enter");
    await target.waitForFunction(() => window.chartPanelProbe.lastRiskSubmitted?.sharedStopId === "sim-protection");
    await target.getByTestId("chart-risk-entry").waitFor({ state: "hidden" });
    const add = await target.evaluate(() => window.chartPanelProbe.lastRiskSubmitted);
    assert.equal(add.leverage, 3);
    assert(add.stop >= initial.stop);
    await target.evaluate(() => window.chartPanelProbe.showBingXPosition(2));
    assert.match(await stop.getAttribute("title"), /SELL 2 lots.*Whole-position market close/s);
    await target.evaluate(() => window.chartPanelProbe.showBingXPosition(2, "ACTIVATING"));
    await target.locator('[data-status="Sending market close"]').waitFor({ state: "visible" });
    await target.evaluate(() => window.chartPanelProbe.showBingXPosition(2, "WORKING"));
    await target.locator('[data-status="Market close accepted"]').waitFor({ state: "visible" });
    await target.evaluate(() => window.chartPanelProbe.showBingXPosition(0, "WORKING"));
    await stop.waitFor({ state: "hidden" });
    assert.deepEqual(await target.evaluate(() => window.chartPanelProbe.errors), []);
    await target.close();
  }
  assert.equal(productionErrors.length, 0, productionErrors.join("\n"));
  assert.equal(await productionPage.evaluate(() => window.chartPanelProbe.errors.length), 0, "Risk setup must not report chart paint errors");

  console.log(`chart-order-layout passed: ${states.length} simulated overlay states, ${productionStates.length} PanelFrame/ChartPanel states, light/dark risk preview and narrow multi-pane risk setup`);
} finally {
  await browser?.close();
  await server.close();
}
