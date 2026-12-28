import { describe, expect, it } from "vitest";
import { planScannerSync, rankScannerRows, readScannerSort, scannerSyncStatusText } from "./scannerSync";
import type { ScannerRowView } from "../data/ScannerStore";

const slots = (symbols: Array<string | undefined>) => symbols.map((symbol, i) => ({ id: `slot-${i}`, symbol }));

describe("planScannerSync", () => {
  it("fills initial slots in stable order", () => {
    const plan = planScannerSync({ slots: slots([undefined, undefined, undefined]), rankedSymbols: ["A", "B", "C"], enabled: true, sourceAvailable: true });
    expect(plan.patches).toEqual([
      { slotId: "slot-0", symbol: "A" },
      { slotId: "slot-1", symbol: "B" },
      { slotId: "slot-2", symbol: "C" },
    ]);
    expect(plan.status).toEqual({ kind: "following", availableCount: 3, targetCount: 3 });
  });

  it("keeps every retained slot through rank swaps", () => {
    const plan = planScannerSync({ slots: slots(["A", "B", "C"]), rankedSymbols: ["C", "A", "B"], enabled: true, sourceAvailable: true });
    expect(plan.patches).toEqual([]);
  });

  it("fills added slots and replaces removed targets without moving retained symbols", () => {
    expect(planScannerSync({ slots: slots(["A", "B", undefined]), rankedSymbols: ["B", "A", "C"], enabled: true, sourceAvailable: true }).patches)
      .toEqual([{ slotId: "slot-2", symbol: "C" }]);
    expect(planScannerSync({ slots: slots(["A", "C"]), rankedSymbols: ["A", "B", "C"], enabled: true, sourceAvailable: true }).patches)
      .toEqual([{ slotId: "slot-1", symbol: "B" }]);
  });

  it("replaces departed symbols in earliest open slots", () => {
    const plan = planScannerSync({ slots: slots(["A", "B", "C", "D"]), rankedSymbols: ["A", "E", "C", "F"], enabled: true, sourceAvailable: true });
    expect(plan.patches).toEqual([
      { slotId: "slot-1", symbol: "E" },
      { slotId: "slot-3", symbol: "F" },
    ]);
  });

  it("restores a manual edit on the next successful plan", () => {
    const plan = planScannerSync({ slots: slots(["MANUAL", "B"]), rankedSymbols: ["A", "B"], enabled: true, sourceAvailable: true });
    expect(plan.patches).toEqual([{ slotId: "slot-0", symbol: "A" }]);
  });

  it("keeps unmatched existing symbols when rows are scarce", () => {
    const plan = planScannerSync({ slots: slots(["A", "B", "C", "D"]), rankedSymbols: ["X", "Y"], enabled: true, sourceAvailable: true });
    expect(plan.patches).toEqual([
      { slotId: "slot-0", symbol: "X" },
      { slotId: "slot-1", symbol: "Y" },
    ]);
    expect(plan.status).toEqual({ kind: "incomplete", availableCount: 2, targetCount: 4 });
  });

  it("does not apply patches while disabled, paused, or without targets", () => {
    expect(planScannerSync({ slots: slots(["A"]), rankedSymbols: ["B"], enabled: false, sourceAvailable: true }).status.kind).toBe("disabled");
    expect(planScannerSync({ slots: slots(["A"]), rankedSymbols: ["B"], enabled: true, sourceAvailable: false }).status.reason).toBe("source");
    expect(planScannerSync({ slots: [], rankedSymbols: ["B"], enabled: true, sourceAvailable: true }).status.reason).toBe("targets");
    expect(planScannerSync({ slots: slots(["A"]), rankedSymbols: [], enabled: true, sourceAvailable: true }).status.reason).toBe("rows");
  });

  it("deduplicates unusable rows before choosing membership", () => {
    const plan = planScannerSync({ slots: slots([undefined, undefined]), rankedSymbols: ["", "A", "A", "B"], enabled: true, sourceAvailable: true });
    expect(plan.patches).toEqual([{ slotId: "slot-0", symbol: "A" }, { slotId: "slot-1", symbol: "B" }]);
  });
});

describe("scannerSyncStatusText", () => {
  it("reports incomplete coverage", () => {
    expect(scannerSyncStatusText({ kind: "incomplete", availableCount: 2, targetCount: 4 })).toBe("Following 2/4");
  });
});

describe("rankScannerRows", () => {
	const row = (symbol: string, relativeVolume: number | null, shortInterest: number | null = null, turnover: number | null = null): ScannerRowView => ({
		symbol, shortSellRestricted: false, changePct: 1, last: 1, floatShares: null, volume: 1, sessionVolume: symbol === "HIGH" ? 900 : symbol === "LOW" ? 100 : null, turnover, relativeVolume,
		shortInterest, shortInterestAsOf: shortInterest === null ? null : "2026-07-31",
		isUnseen: false, isNewHit: false, muted: false,
	});

	it("ranks higher finite REL VOL values before unavailable rows", () => {
		expect(rankScannerRows([row("UNKNOWN", null), row("LOW", 1.2), row("HIGH", 8.4)], { col: "relVol", dir: "desc" }).map((r) => r.symbol))
			.toEqual(["HIGH", "LOW", "UNKNOWN"]);
	});

	it("ranks finite Reported Short Interest before unavailable rows in both directions", () => {
		const rows = [row("UNKNOWN", null), row("LOW", null, 9_067), row("HIGH", null, 547_619)];
		expect(rankScannerRows(rows, { col: "shortInterest", dir: "desc" }).map((r) => r.symbol))
			.toEqual(["HIGH", "LOW", "UNKNOWN"]);
		expect(rankScannerRows(rows, { col: "shortInterest", dir: "asc" }).map((r) => r.symbol))
			.toEqual(["LOW", "HIGH", "UNKNOWN"]);
	});

	it("ranks finite Dollar Turnover before unavailable values in both directions", () => {
		const rows = [row("UNKNOWN", null), row("LOW", null, null, 9_067), row("HIGH", null, null, 547_619)];
		expect(rankScannerRows(rows, { col: "turnover", dir: "desc" }).map((r) => r.symbol))
			.toEqual(["HIGH", "LOW", "UNKNOWN"]);
		expect(rankScannerRows(rows, { col: "turnover", dir: "asc" }).map((r) => r.symbol))
			.toEqual(["LOW", "HIGH", "UNKNOWN"]);
	});

	it("ranks finite Session Volume before unavailable values in both directions", () => {
		const rows = [row("UNKNOWN", null), row("LOW", null), row("HIGH", null)];
		expect(rankScannerRows(rows, { col: "sessionVol", dir: "desc" }).map((r) => r.symbol))
			.toEqual(["HIGH", "LOW", "UNKNOWN"]);
		expect(rankScannerRows(rows, { col: "sessionVol", dir: "asc" }).map((r) => r.symbol))
			.toEqual(["LOW", "HIGH", "UNKNOWN"]);
	});
});

describe("readScannerSort", () => {
	it("migrates legacy volRatio sorting while preserving direction", () => {
		expect(readScannerSort({ sort: { col: "volRatio", dir: "asc" } })).toEqual({ col: "relVol", dir: "asc" });
		expect(readScannerSort({ sort: { col: "volRatio", dir: "desc" } })).toEqual({ col: "relVol", dir: "desc" });
	});
});
it("Watchlist Following clears duplicate and surplus slots only after membership arrives", () => {
  const input = {
    enabled: true,
    watchlistPage: 1,
    slots: [
      { id: "first", symbol: "US.MSFT" },
      { id: "second", symbol: "US.MSFT" },
      { id: "third", symbol: "US.AAPL" },
    ],
    rankedSymbols: ["US.MSFT"],
  };
  expect(planScannerSync({ ...input, sourceAvailable: false, rankedSymbols: [] }).patches).toEqual([]);
  expect(planScannerSync({ ...input, sourceAvailable: true }).patches).toEqual([
    { slotId: "second", symbol: "" },
    { slotId: "third", symbol: "" },
  ]);
  expect(planScannerSync({ ...input, sourceAvailable: true, rankedSymbols: [] }).patches).toHaveLength(3);
});

it("Watchlist Following clamps the page after the pinned chart count changes", () => {
  const rankedSymbols = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"];
  const input = { enabled: true, sourceAvailable: true, rankedSymbols, watchlistPage: 3 };
  const plan = planScannerSync({ ...input, slots: slots(["I", "J", undefined, undefined, undefined]) });
  expect(plan.watchlistPage).toEqual({ number: 2, count: 2 });
  expect(plan.patches.map((patch) => patch.symbol)).toEqual(["F", "G", "H"]);
  expect(plan.status.availableCount).toBe(5);
  expect(planScannerSync({ ...input, slots: [] }).watchlistPage).toBeUndefined();
});

it("reports absolute ranks on a Watchlist page while retaining existing chart positions", () => {
  const plan = planScannerSync({
    slots: [{ id: "left", symbol: "US.D" }, { id: "right", symbol: "US.C" }],
    rankedSymbols: ["US.A", "US.B", "US.C", "US.D"],
    enabled: true,
    sourceAvailable: true,
    watchlistPage: 2,
  });
  expect(plan.patches).toEqual([]);
  expect(plan.ranks).toEqual([["US.C", 3], ["US.D", 4]]);
});
