// @vitest-environment jsdom
// ui/src/chrome/panels/tv/ChartHeaderControls.test.tsx
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, fireEvent, screen } from "@testing-library/react";
import { ChartHeaderControls, TIMEFRAMES } from "./ChartHeaderControls";
import { LIGHT } from "../../../render/palette";

vi.stubGlobal("ResizeObserver", class {
  observe() {}
  disconnect() {}
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const base = {
  palette: LIGHT, timeframe: "1m",
  onTimeframe: vi.fn(), onAddIndicator: vi.fn(), onScreenshot: vi.fn(), onOpenSettings: vi.fn(),
  crosshairSyncEnabled: false, onToggleCrosshairSync: vi.fn(),
  drawingToolsVisible: true, onToggleDrawingTools: vi.fn(),
};

// jsdom/cssstyle normalizes hex assignments to rgb() on readback; run every
// expected color through the same normalization so we're not hardcoding it.
const cssColor = (hex: string): string => {
  const div = document.createElement("div");
  div.style.color = hex;
  return div.style.color;
};

describe("ChartHeaderControls", () => {
  it("renders all 10 timeframe buttons and marks the active one", () => {
    render(<ChartHeaderControls {...base} />);
    for (const tf of TIMEFRAMES) expect(screen.getByRole("button", { name: `timeframe ${tf}` })).toBeTruthy();
    const active = screen.getByRole("button", { name: "timeframe 1m" });
    expect(active.getAttribute("aria-pressed")).toBe("true");
    expect(active.style.fontWeight).toBe("700");
    const inactive = screen.getByRole("button", { name: "timeframe 5m" });
    expect(inactive.style.fontWeight).toBe("500");
    // jsdom normalizes inline hex colors to rgb() — compare colors, not styling identity.
    expect(active.style.color).not.toBe(inactive.style.color);
  });

  it("fires callbacks for timeframe, screenshot, settings", () => {
    render(<ChartHeaderControls {...base} />);
    fireEvent.click(screen.getByRole("button", { name: "timeframe 5m" }));
    fireEvent.click(screen.getByRole("button", { name: "screenshot" }));
    fireEvent.click(screen.getByRole("button", { name: "chart settings" }));
    expect(base.onTimeframe).toHaveBeenCalledWith("5m");
    expect(base.onScreenshot).toHaveBeenCalled();
    expect(base.onOpenSettings).toHaveBeenCalled();
  });

  it("exposes Crosshair Sync state and keeps the toggle disabled for pinned charts", () => {
    const onToggle = vi.fn();
    const { rerender } = render(<ChartHeaderControls {...base} onToggleCrosshairSync={onToggle} />);
    const toggle = screen.getByRole("button", { name: "Crosshair Sync" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("title")).toBe("Enable Crosshair Sync");
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledOnce();

    rerender(<ChartHeaderControls {...base} crosshairSyncEnabled
      crosshairSyncDisabledReason="Link this chart to a color group to enable Crosshair Sync" />);
    const pinnedToggle = screen.getByRole("button", { name: "Crosshair Sync" }) as HTMLButtonElement;
    expect(pinnedToggle.disabled).toBe(true);
    expect(pinnedToggle.getAttribute("aria-pressed")).toBe("true");
    expect(pinnedToggle.title).toBe("Link this chart to a color group to enable Crosshair Sync");
  });

  it("fires the timeframe callback from the narrow-layout dropdown", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("chart-header-controls")) return new DOMRect(0, 0, 100, 20);
      if (this.classList.contains("chart-header-timeframes")) return new DOMRect(0, 0, 260, 20);
      return new DOMRect();
    });
    render(<ChartHeaderControls {...base} />);
    expect(screen.queryByRole("button", { name: "timeframe 1m" })).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "timeframe" }), { target: { value: "15m" } });
    expect(base.onTimeframe).toHaveBeenCalledWith("15m");
  });

  it("opens an indicator dropdown on click, and picking an entry adds it and closes the dropdown", () => {
    render(<ChartHeaderControls {...base} />);
    const trigger = screen.getByRole("button", { name: "indicators" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "add EMA" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "add EMA" }));
    expect(base.onAddIndicator).toHaveBeenCalledWith("EMA");
    expect(screen.queryByRole("button", { name: "add EMA" })).toBeNull();
  });

  it("omits Volume while the canonical instance exists", () => {
    render(<ChartHeaderControls {...base} volumeAvailable={false} />);
    fireEvent.click(screen.getByRole("button", { name: "indicators" }));
    expect(screen.queryByRole("button", { name: "add Volume" })).toBeNull();
    expect(screen.getByRole("button", { name: "add EMA" })).toBeTruthy();
  });

  it("has no symbol button — the ledger header it portals into already shows the symbol", () => {
    render(<ChartHeaderControls {...base} />);
    expect(screen.queryByRole("button", { name: /symbol/i })).toBeNull();
  });

  // Task 4: hovering the active timeframe must keep its accent color (not flatten
  // to plain text), while hovering an inactive one brightens muted -> full text.
  it("hovering the active timeframe preserves accent color; hovering an inactive one brightens to full text", () => {
    render(<ChartHeaderControls {...base} />);
    const active = screen.getByRole("button", { name: "timeframe 1m" }) as HTMLButtonElement;
    const inactive = screen.getByRole("button", { name: "timeframe 5m" }) as HTMLButtonElement;

    fireEvent.mouseEnter(active);
    expect(active.style.background).toBe(cssColor(LIGHT.surface));
    expect(active.style.color).toBe(cssColor(LIGHT.accent));
    fireEvent.mouseLeave(active);

    fireEvent.mouseEnter(inactive);
    expect(inactive.style.background).toBe(cssColor(LIGHT.surface));
    expect(inactive.style.color).toBe(cssColor(LIGHT.text));
    expect(inactive.style.color).not.toBe(cssColor(LIGHT.textMuted));
  });

  it("hovering the indicators trigger and the screenshot/settings icon buttons applies the palette-derived overlay", () => {
    render(<ChartHeaderControls {...base} />);
    const indicators = screen.getByRole("button", { name: "indicators" }) as HTMLButtonElement;
    const screenshot = screen.getByRole("button", { name: "screenshot" }) as HTMLButtonElement;
    const settings = screen.getByRole("button", { name: "chart settings" }) as HTMLButtonElement;

    for (const btn of [indicators, screenshot, settings]) {
      fireEvent.mouseEnter(btn);
      expect(btn.style.background).toBe(cssColor(LIGHT.surface));
      expect(btn.style.color).toBe(cssColor(LIGHT.text));
      fireEvent.mouseLeave(btn);
    }
  });
});
