import { describe, expect, it } from "vitest";
import { futureCrosshairLogical, futureCrosshairTime, mapCrosshairBar } from "./crosshairSync";

const bar = (bucketStart: string, dataGap = false) => ({ bucketStart, dataGap });

describe("mapCrosshairBar", () => {
  it("maps a finer candle to the destination candle containing its start", () => {
    const bars = [bar("2026-10-01T13:30:00.000Z"), bar("2026-10-01T13:35:00.000Z")];

    expect(mapCrosshairBar(Date.parse("2026-10-01T13:32:00.000Z"), "1m", bars, "5m")).toBe(0);
  });

  it("maps a Daily candle to the first loaded intraday candle on that ET day", () => {
    const bars = [bar("2026-10-01T13:30:00.000Z"), bar("2026-10-02T13:30:00.000Z")];

    expect(mapCrosshairBar(Date.parse("2026-10-01T04:00:00.000Z"), "D", bars, "1m")).toBe(0);
  });

  it("skips a Data Gap when looking for the first finer candle", () => {
    const bars = [bar("2026-10-01T13:30:00.000Z", true), bar("2026-10-01T13:31:00.000Z")];

    expect(mapCrosshairBar(Date.parse("2026-10-01T04:00:00.000Z"), "D", bars, "1m")).toBe(1);
  });

  it("does not borrow a nearby bar from the next exchange-calendar period", () => {
    const bars = [bar("2026-10-02T13:30:00.000Z")];

    expect(mapCrosshairBar(Date.parse("2026-10-01T04:00:00.000Z"), "D", bars, "1m")).toBeNull();
  });

  it("maps weekly and monthly bars using exchange-calendar bucket starts", () => {
    const weeklyBars = [bar("2026-10-05T04:00:00.000Z"), bar("2026-10-12T04:00:00.000Z")];
    const monthlyBars = [bar("2026-10-01T04:00:00.000Z"), bar("2026-11-01T04:00:00.000Z")];

    expect(mapCrosshairBar(Date.parse("2026-10-01T04:00:00.000Z"), "M", weeklyBars, "W")).toBe(0);
    expect(mapCrosshairBar(Date.parse("2026-10-07T04:00:00.000Z"), "W", monthlyBars, "M")).toBe(0);
  });

  it("does not match a Data Gap destination candle", () => {
    const bars = [bar("2026-10-01T13:30:00.000Z", true)];

    expect(mapCrosshairBar(Date.parse("2026-10-01T13:32:00.000Z"), "1m", bars, "5m")).toBeNull();
  });
});

describe("future crosshair positions", () => {
  it("projects elapsed time across charts with different intervals and bar counts", () => {
    const minuteBars = [Date.parse("2026-10-01T13:31Z"), Date.parse("2026-10-01T13:32Z")];
    const tenSecondBars = [Date.parse("2026-10-01T13:32:30Z")];
    const time = Date.parse("2026-10-01T13:33Z");

    expect(futureCrosshairTime(minuteBars, 2, "1m", "US.AAPL")).toBe(time);
    expect(futureCrosshairLogical(tenSecondBars, time, "10s", "US.AAPL")).toBe(3);
    expect(futureCrosshairLogical([Date.parse("2026-10-01T13:30Z")], time, "5m", "US.AAPL")).toBeNull();
  });

  it("uses calendar periods for month boundaries and daylight saving time", () => {
    const months = [Date.parse("2026-01-01T05:00Z")];
    const days = [Date.parse("2026-03-07T05:00Z")];
    const february = Date.parse("2026-02-01T05:00Z");
    const monday = Date.parse("2026-03-09T04:00Z");

    expect(futureCrosshairTime(months, 1, "M", "US.AAPL")).toBe(february);
    expect(futureCrosshairLogical(months, february, "M", "US.AAPL")).toBe(1);
    expect(futureCrosshairTime(days, 2, "D", "US.AAPL")).toBe(monday);
    expect(futureCrosshairLogical(days, monday, "D", "US.AAPL")).toBe(2);
  });

  it("requires loaded bars and leaves historical gaps to the candle mapping rules", () => {
    const tail = Date.parse("2026-10-01T13:32Z");

    expect(futureCrosshairTime([], 1, "1m", "US.AAPL")).toBeNull();
    expect(futureCrosshairTime([tail], -1, "1m", "US.AAPL")).toBeNull();
    expect(futureCrosshairLogical([tail], tail - 60_000, "1m", "US.AAPL")).toBeNull();
  });
});
