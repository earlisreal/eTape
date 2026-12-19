import { describe, it, expect } from "vitest";
import { DARK, FONTS, LIGHT } from "../palette";
import { describeIndicator } from "./indicatorSeries";
import { TV_LIGHT, TV_DARK, getTvPalette, getTvChrome, TV_FONT, TV_GEOM } from "./tvTheme";

describe("tvTheme palettes", () => {
  it("TV palettes have exactly the Palette interface keys (no drift from the app palette)", () => {
    const appKeys = Object.keys(LIGHT).sort();
    expect(Object.keys(TV_LIGHT).sort()).toEqual(appKeys);
    expect(Object.keys(TV_DARK).sort()).toEqual(appKeys);
  });

  it("uses TV's current candle colors in both themes", () => {
    expect(TV_LIGHT.up).toBe("#089981");
    expect(TV_LIGHT.down).toBe("#F23645");
    expect(TV_DARK.up).toBe("#089981");
    expect(TV_DARK.down).toBe("#F23645");
  });

  it("uses TV chart backgrounds and accent", () => {
    expect(TV_LIGHT.bg).toBe("#FFFFFF");
    expect(TV_DARK.bg).toBe("#131722");
    expect(TV_LIGHT.accent).toBe("#2962FF");
    expect(TV_DARK.accent).toBe("#2962FF");
  });

  it("uses TV study colors for indicator defaults", () => {
    expect(TV_LIGHT.indEma).toBe("#2962FF");
    expect(TV_LIGHT.indSma).toBe("#FF6D00");
    expect(TV_LIGHT.indMacdLine).toBe("#2962FF");
    expect(TV_LIGHT.indMacdSignal).toBe("#FF6D00");
  });

  it.each(["light", "dark"] as const)("uses green VWAP and purple Volume Profile defaults in %s mode", (mode) => {
    const palette = getTvPalette(mode);
    const vwap = { instanceId: "vwap", type: "VWAP", params: {} } as const;
    expect(describeIndicator(vwap, palette)[0].color).toBe("#089981");
    expect(describeIndicator({ ...vwap, styles: { line: { color: "#2962FF" } } }, palette)[0].color).toBe("#2962FF");

    const profile = describeIndicator({ instanceId: "profile", type: "VOLUME_PROFILE", params: {} }, palette);
    expect(profile.find((series) => series.slot === "valueArea")?.color).toBe("#7E57C2");
    expect(profile.find((series) => series.slot === "poc")?.color).toBe("#7E57C2");
  });

  it("getTvPalette selects by mode", () => {
    expect(getTvPalette("light")).toBe(TV_LIGHT);
    expect(getTvPalette("dark")).toBe(TV_DARK);
  });

  it("uses distinct pastel fill-diamond colors, not the low-alpha candle hue", () => {
    expect(TV_LIGHT.buyFill).toBe("rgba(165,214,167,.8)");
    expect(TV_LIGHT.sellFill).toBe("rgba(244,143,177,.8)");
    expect(TV_DARK.buyFill).toBe("rgba(165,214,167,.8)");
    expect(TV_DARK.sellFill).toBe("rgba(244,143,177,.8)");
  });

  it("uses a distinct blue for short-sale fill diamonds, same in both themes", () => {
    expect(TV_LIGHT.shortFill).toBe("rgba(33,150,243,.8)");
    expect(TV_DARK.shortFill).toBe("rgba(33,150,243,.8)");
  });
});

describe("tvTheme chrome tokens", () => {
  it("uses workspace hover fills per theme", () => {
    expect(getTvChrome("light").hover).toBe(LIGHT.border);
    expect(getTvChrome("dark").hover).toBe(DARK.border);
  });
  it("uses workspace toolbar/dialog surfaces per theme", () => {
    expect(getTvChrome("light").surface).toBe(LIGHT.surface);
    expect(getTvChrome("dark").surface).toBe(DARK.surface);
  });
});

describe("tvTheme font + geometry", () => {
  it("uses the workspace font stack", () => {
    expect(TV_FONT).toBe(FONTS.sans);
  });
  it("uses TV geometry", () => {
    expect(TV_GEOM.iconBtn).toBe(28);
    expect(TV_GEOM.radius).toBe(6);
  });
});
