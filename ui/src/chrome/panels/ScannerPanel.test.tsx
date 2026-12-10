// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, act, fireEvent, cleanup, within, waitFor } from "@testing-library/react";
import { ThemeProvider } from "../ThemeProvider";
import { LinkGroups } from "../linkGroups";
import { makeStores } from "../../data/registry";
import { ScannerPanel } from "./ScannerPanel";
import { PanelHeaderSlotContext } from "./headerSlot";
import { soundEngine } from "../../sound/SoundEngine";
import type { PanelProps } from "./registry";
import type { PanelConfig } from "../workspace";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function fakeBus() {
  const subs = new Set<(m: unknown) => void>();
  return { post: (m: unknown) => subs.forEach((cb) => cb(m)), onMessage: (cb: (m: unknown) => void) => { subs.add(cb); return () => subs.delete(cb); }, close: () => {} };
}

const scannerShortInterestDefaults = { turnover: null, sessionVolume: null, shortInterest: null, shortInterestAsOf: null } as const;

function renderPanel(
  over: Partial<PanelConfig> = {},
  groupProp?: PanelConfig["group"],
  headerSlot?: HTMLElement,
  scannerSync?: PanelProps["scannerSync"],
  scannerId = "legacy",
) {
  const stores = makeStores();
  const scanner = stores.scanner;
  const focus = vi.fn();
  const linkGroups = new LinkGroups(fakeBus() as never, () => {});
  vi.spyOn(linkGroups, "focus").mockImplementation(focus);
  const onConfigChange = vi.fn();
  const config: PanelConfig = { id: "m-scanner", panelId: "scanner", group: null,
    settings: {}, ...over };
  const commands = { sendCommand: vi.fn(async () => ({ status: "accepted" })) };
  const props = { config, scannerId, stores, linkGroups, onConfigChange, scheduler: {} as never,
    width: 400, height: 300, commands, group: groupProp, scannerSync } as unknown as PanelProps;
  const view = render(<ThemeProvider><PanelHeaderSlotContext.Provider value={headerSlot}><ScannerPanel {...props} /></PanelHeaderSlotContext.Provider></ThemeProvider>);
  return { scanner, rateStore: stores.scannerTradeRate, focus, onConfigChange, commands, ...view };
}

describe("ScannerPanel", () => {
  it("formats sub-dollar Last prices without changing dollar turnover", () => {
    const { scanner } = renderPanel();
    const prices = [0.1234, 0.5, 0.99996, 1, 0, null];
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket", payload: {
      refreshedAt: new Date().toISOString(),
      rows: prices.map((last, i) => ({ ...scannerShortInterestDefaults, symbol: `US.P${i}`,
        last, changePct: i + 1, floatShares: 1000, volume: 100, turnover: 0.1234 })),
    } }));
    for (const [i, want] of ["0.1234", "0.5000", "1.0000", "1.00", "0.00", "—"].entries()) {
      const cells = screen.getByText(`P${i}`).closest("tr")!.querySelectorAll("td");
      expect(cells[2].textContent).toBe(want);
      expect(cells[8].textContent).toBe("0.12");
    }
  });
  it("owns Scanner Sound while unmuted and persists a panel-local mute", () => {
    const scannerSound = vi.spyOn(soundEngine, "scannerHit").mockImplementation(() => {});
    const { scanner, onConfigChange, unmount } = renderPanel();

    act(() => {
      scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket", payload: { refreshedAt: "t0", rows: [{ ...scannerShortInterestDefaults, symbol: "US.A", changePct: 1, last: 1, floatShares: 1, volume: 1 }] } } as never);
      scanner.apply({ kind: "delta", topic: "scanner.rank", key: "premarket", payload: { refreshedAt: "t1", rows: [{ ...scannerShortInterestDefaults, symbol: "US.A", changePct: 1, last: 1, floatShares: 1, volume: 1 }, { ...scannerShortInterestDefaults, symbol: "US.B", changePct: 2, last: 1, floatShares: 1, volume: 1 }] } } as never);
    });
    expect(scannerSound).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "Mute Scanner sounds" }));
    expect(onConfigChange).toHaveBeenLastCalledWith({ scannerSoundMuted: true });
    act(() => scanner.apply({ kind: "delta", topic: "scanner.rank", key: "premarket", payload: { refreshedAt: "t2", rows: [{ ...scannerShortInterestDefaults, symbol: "US.A", changePct: 1, last: 1, floatShares: 1, volume: 1 }, { ...scannerShortInterestDefaults, symbol: "US.B", changePct: 2, last: 1, floatShares: 1, volume: 1 }, { ...scannerShortInterestDefaults, symbol: "US.C", changePct: 3, last: 1, floatShares: 1, volume: 1 }] } } as never));
    expect(scannerSound).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "Unmute Scanner sounds" }));
    expect(onConfigChange).toHaveBeenLastCalledWith({ scannerSoundMuted: false });
    act(() => scanner.apply({ kind: "delta", topic: "scanner.rank", key: "premarket", payload: { refreshedAt: "t3", rows: [{ ...scannerShortInterestDefaults, symbol: "US.A", changePct: 1, last: 1, floatShares: 1, volume: 1 }, { ...scannerShortInterestDefaults, symbol: "US.B", changePct: 2, last: 1, floatShares: 1, volume: 1 }, { ...scannerShortInterestDefaults, symbol: "US.C", changePct: 3, last: 1, floatShares: 1, volume: 1 }, { ...scannerShortInterestDefaults, symbol: "US.D", changePct: 4, last: 1, floatShares: 1, volume: 1 }] } } as never));
    expect(scannerSound).toHaveBeenCalledTimes(2);

    unmount();
    act(() => scanner.apply({ kind: "delta", topic: "scanner.rank", key: "premarket", payload: { refreshedAt: "t4", rows: [{ ...scannerShortInterestDefaults, symbol: "US.A", changePct: 1, last: 1, floatShares: 1, volume: 1 }, { ...scannerShortInterestDefaults, symbol: "US.B", changePct: 2, last: 1, floatShares: 1, volume: 1 }, { ...scannerShortInterestDefaults, symbol: "US.C", changePct: 3, last: 1, floatShares: 1, volume: 1 }, { ...scannerShortInterestDefaults, symbol: "US.D", changePct: 4, last: 1, floatShares: 1, volume: 1 }, { ...scannerShortInterestDefaults, symbol: "US.E", changePct: 5, last: 1, floatShares: 1, volume: 1 }] } } as never));
    expect(scannerSound).toHaveBeenCalledTimes(2);
  });

  it("defaults legacy panels to unmuted and keeps a muted panel silent", () => {
    const scannerSound = vi.spyOn(soundEngine, "scannerHit").mockImplementation(() => {});
    const { scanner } = renderPanel({ settings: { scannerSoundMuted: true } });
    expect(screen.getByRole("button", { name: "Unmute Scanner sounds" })).toBeTruthy();
    act(() => {
      scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket", payload: { refreshedAt: "t0", rows: [{ ...scannerShortInterestDefaults, symbol: "US.A", changePct: 1, last: 1, floatShares: 1, volume: 1 }] } } as never);
      scanner.apply({ kind: "delta", topic: "scanner.rank", key: "premarket", payload: { refreshedAt: "t1", rows: [{ ...scannerShortInterestDefaults, symbol: "US.A", changePct: 1, last: 1, floatShares: 1, volume: 1 }, { ...scannerShortInterestDefaults, symbol: "US.B", changePct: 2, last: 1, floatShares: 1, volume: 1 }] } } as never);
    });
    expect(scannerSound).not.toHaveBeenCalled();
  });

  it("waits before data, then renders ranked rows", () => {
    const { scanner } = renderPanel();
    expect(screen.getByText(/waiting/i)).toBeTruthy();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [
        { ...scannerShortInterestDefaults, symbol: "US.KO", changePct: 18.4, last: 62.1, floatShares: 4_300_000_000, volume: 1_250_000, relativeVolume: 19.466 },
        { ...scannerShortInterestDefaults, symbol: "US.WXYZ", changePct: null, last: null, floatShares: 21_000_000, volume: 0, relativeVolume: null },
      ] } }));
    expect(screen.getByText("KO")).toBeTruthy();
    expect(screen.getByText("+18.4%")).toBeTruthy();
    expect(screen.getByText("19.47")).toBeTruthy();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  it("sorts by live trades without overwriting the saved Following sort", () => {
    const { scanner, rateStore, onConfigChange, focus } = renderPanel({ settings: { sort: { col: "sym", dir: "asc" } } });
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "rth", payload: {
      refreshedAt: "2026-07-08T13:00:00.000Z", rows: ["A", "B", "C"].map((symbol) => ({
        ...scannerShortInterestDefaults, symbol: "US." + symbol, changePct: 0, last: 1, floatShares: 1, volume: 0,
      })),
    } }));
    act(() => rateStore.apply({ rates: { "US.A": 0, "US.C": 240 } }));
    const symbols = () => screen.getAllByRole("row").slice(1).map((row) => row.querySelector("td")?.textContent);
    const header = screen.getByRole("columnheader", { name: /TPM/ });
    fireEvent.click(header);
    expect(onConfigChange).toHaveBeenLastCalledWith({ tradeRateDirection: "desc" });
    expect(symbols()).toEqual(["C", "A", "B"]);
    fireEvent.click(header);
    expect(symbols()).toEqual(["A", "C", "B"]);
    act(() => rateStore.apply({ rates: { "US.B": 12 } }));
    expect(symbols()).toEqual(["B", "A", "C"]);
    fireEvent.doubleClick(screen.getByText("B"));
    expect(focus).toHaveBeenCalledWith(expect.anything(), "US.B");
  });

  it("shows rows while their first quote snapshot is pending", () => {
    const { scanner } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "rth",
      payload: { refreshedAt: "", status: "ready", rows: [
        { ...scannerShortInterestDefaults, symbol: "US.WXYZ", changePct: null, last: null, floatShares: 21_000_000, volume: 0, relativeVolume: null },
      ] } }));
    expect(screen.getByText("WXYZ")).toBeTruthy();
    expect(screen.getByText(/quote snapshots pending for visible symbols/i)).toBeTruthy();
  });

  it("renders columns in the compact scanner order", () => {
    const { scanner } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [] } }));
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent?.replace(/[▴▾]/g, "").trim())).toEqual([
      "Symbol", "%", "Last", "Float", "REL VOL", "Vol", "Session Vol", "TPM", "Turnover", "Short Int",
    ]);
  });

  it("hides and reorders metric columns while keeping Session Volume filterable", () => {
    const { scanner, onConfigChange } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket", payload: {
      refreshedAt: "2026-07-08T13:00:00.000Z",
      filters: { mode: "gainers", minChangePct: 0, maxFloatShares: null, minVolume: 0, minSessionVolume: 1_000, minTurnover: 0, minRelativeVolume: 0, minPrice: 0, maxPrice: 0, floatUnit: "M", volumeUnit: "K", sessionVolumeUnit: "K" },
      rows: [{ ...scannerShortInterestDefaults, symbol: "US.A", changePct: 5, last: 1, floatShares: 1, volume: 2_000, sessionVolume: 1_000, relativeVolume: null }],
    } }));
    fireEvent.click(screen.getByRole("button", { name: "columns" }));
    fireEvent.click(screen.getByLabelText("show Session Vol"));
    expect(screen.queryByRole("columnheader", { name: /Session Vol/ })).toBeNull();
    expect(screen.getByText(/session vol ≥ 1k/)).toBeTruthy();
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ scannerColumns: expect.objectContaining({ hidden: ["sessionVol"] }) }));
  });

  it("moves columns with accessible controls and resets the layout", () => {
    const { onConfigChange } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "columns" }));
    fireEvent.click(screen.getByRole("button", { name: "move Session Vol up" }));
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent?.replace(/[▴▾]/g, "").trim())).toEqual([
      "Symbol", "%", "Last", "Float", "REL VOL", "Session Vol", "Vol", "TPM", "Turnover", "Short Int",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Reset columns" }));
    expect(onConfigChange).toHaveBeenLastCalledWith(expect.objectContaining({ scannerColumns: { order: ["changePct", "last", "float", "relVol", "vol", "sessionVol", "tradeRate", "turnover", "shortInterest"], hidden: [] } }));
  });

  it("falls back from a hidden active sort to the mode default", () => {
    const { onConfigChange } = renderPanel({ settings: { sort: { col: "sessionVol", dir: "desc" } } });
    fireEvent.click(screen.getByRole("button", { name: "columns" }));
    fireEvent.click(screen.getByLabelText("show Session Vol"));
    expect(onConfigChange).toHaveBeenCalledWith({ sort: { col: "changePct", dir: "desc" } });
  });

  it("repairs an initially hidden persisted sort", () => {
    const { onConfigChange } = renderPanel({ settings: { sort: { col: "sessionVol", dir: "desc" }, scannerColumns: { hidden: ["sessionVol"] } } });
    expect(onConfigChange).toHaveBeenCalledWith({ sort: { col: "changePct", dir: "desc" } });
  });

  it("falls back to Symbol when the mode default is also hidden", () => {
    const { onConfigChange } = renderPanel({ settings: { sort: { col: "sessionVol", dir: "desc" } } });
    fireEvent.click(screen.getByRole("button", { name: "columns" }));
    fireEvent.click(screen.getByLabelText("show Session Vol"));
    fireEvent.click(screen.getByLabelText("show %"));
    expect(onConfigChange).toHaveBeenLastCalledWith({ sort: { col: "sym", dir: "asc" } });
  });

  it("repairs malformed saved column settings", () => {
    const { scanner } = renderPanel({ settings: { scannerColumns: { order: ["sessionVol", "sessionVol", "unknown", "vol"], hidden: ["sessionVol", "sessionVol", "unknown"] } } });
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket", payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [] } }));
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent?.replace(/[▴▾]/g, "").trim())).toEqual([
      "Symbol", "TPM", "Vol", "%", "Last", "Float", "REL VOL", "Turnover", "Short Int",
    ]);
  });

  it("keeps session in the header and quote freshness in settings", () => {
    const slot = document.body.appendChild(document.createElement("div"));
    const { scanner, container, unmount } = renderPanel({}, undefined, slot, {
      selected: true,
      enabled: true,
      status: { kind: "following", availableCount: 4, targetCount: 4 },
      onSelect: vi.fn(),
      onToggle: vi.fn(),
    });
    try {
      act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
        payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [{ ...scannerShortInterestDefaults, symbol: "US.A", changePct: 1, last: 1, floatShares: 1, volume: 1 }] } }));
      expect(within(slot).getByText("Scanner")).toBeTruthy();
      expect(within(slot).getByText("Pre-market")).toBeTruthy();
      expect(within(slot).queryByText("Sync to Following")).toBeNull();
      expect(within(slot).queryByText("4/4")).toBeNull();
      expect(within(slot).queryByText(/oldest quote/i)).toBeNull();
      expect(within(container).queryByText(/oldest quote/i)).toBeNull();
      const filters = within(slot).getByRole("button", { name: "filters" });
      expect(filters.textContent).toBe("");
      fireEvent.click(filters);
      expect(within(screen.getByRole("dialog", { name: "Scanner filters" })).getByText(/oldest quote/i)).toBeTruthy();
      const sync = within(container).getByTestId("scanner-sync-control");
      const summary = within(container).getByTestId("scanner-filter-summary");
      expect(within(summary).queryByText(/oldest quote/i)).toBeNull();
      const table = within(container).getByRole("table");
      expect(sync.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(summary.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      fireEvent.click(filters);
      expect(within(container).queryByText(/oldest quote/i)).toBeNull();
    } finally {
      unmount();
      slot.remove();
    }
  });

  it("selects Monitoring as the source, then toggles Sync without losing the source", () => {
    const onSelect = vi.fn();
    const onToggle = vi.fn();
    renderPanel({}, undefined, undefined, {
      selected: false,
      enabled: false,
      status: { kind: "disabled", availableCount: 0, targetCount: 4 },
      onSelect,
      onToggle,
    });
    fireEvent.click(screen.getByRole("button", { name: "Use this Scanner as Monitoring Source" }));
    expect(onSelect).toHaveBeenCalledOnce();
    cleanup();

    renderPanel({}, undefined, undefined, {
      selected: true,
      enabled: true,
      status: { kind: "following", availableCount: 4, targetCount: 4 },
      onSelect,
      onToggle,
    });
    expect(screen.getByText("4/4")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Disable Scanner Sync" }));
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it("renders selected Sync as an accessible compact toggle", () => {
    const onToggle = vi.fn();
    renderPanel({}, undefined, undefined, {
      selected: true,
      enabled: true,
      status: { kind: "following", availableCount: 4, targetCount: 4 },
      onSelect: vi.fn(),
      onToggle,
    });
    const label = screen.getByText("Sync to Following");
    expect(label).toBeTruthy();
    expect(screen.getByText("ON")).toBeTruthy();
    expect(screen.getByText("4/4")).toBeTruthy();
    const toggle = screen.getByRole("button", { name: "Disable Scanner Sync" });
    expect(label.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it("renders disabled Sync as OFF without a redundant status", () => {
    renderPanel({}, undefined, undefined, {
      selected: true,
      enabled: false,
      status: { kind: "disabled", availableCount: 0, targetCount: 4 },
      onSelect: vi.fn(),
      onToggle: vi.fn(),
    });
    expect(screen.getByText("OFF")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Enable Scanner Sync" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByText("Sync off")).toBeNull();
  });

  it("renders incomplete coverage as a count without repeating Following", () => {
    renderPanel({}, undefined, undefined, {
      selected: true,
      enabled: true,
      status: { kind: "incomplete", availableCount: 3, targetCount: 6 },
      onSelect: vi.fn(),
      onToggle: vi.fn(),
    });
    expect(screen.getByText("3/6")).toBeTruthy();
    expect(screen.queryByText("Following 3/6")).toBeNull();
  });

  it("renders paused Sync compactly while retaining the detailed reason", () => {
    renderPanel({}, undefined, undefined, {
      selected: true,
      enabled: true,
      status: { kind: "paused", availableCount: 0, targetCount: 0, reason: "targets" },
      onSelect: vi.fn(),
      onToggle: vi.fn(),
    });
    expect(screen.getByText("Paused").getAttribute("title")).toBe("Paused — add a pinned Chart Panel");
    cleanup();

    renderPanel({}, undefined, undefined, {
      selected: true,
      enabled: true,
      status: { kind: "paused", availableCount: 0, targetCount: 6, reason: "rows" },
      onSelect: vi.fn(),
      onToggle: vi.fn(),
    });
    expect(screen.getByText("Paused").getAttribute("title")).toBe("Paused — waiting for Scanner rows");
  });

  it("offers a non-selected Scanner as the Monitoring source without a toggle", () => {
    const onSelect = vi.fn();
    renderPanel({}, undefined, undefined, {
      selected: false,
      enabled: false,
      status: { kind: "disabled", availableCount: 0, targetCount: 4 },
      onSelect,
      onToggle: vi.fn(),
    });
    expect(screen.getByText("Monitoring source")).toBeTruthy();
    expect(screen.getByText("Use this Scanner")).toBeTruthy();
    expect(screen.queryByText("ON")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Use this Scanner as Monitoring Source" }));
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it("renders the symbol column without the US. market prefix", () => {
    const { scanner } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [
        { ...scannerShortInterestDefaults, symbol: "US.KO", changePct: 18.4, last: 62.1, floatShares: 4_300_000_000, volume: 1_250_000, relativeVolume: null },
      ] } }));
    expect(screen.queryByText("US.KO")).toBeNull();
    expect(screen.getByText("KO")).toBeTruthy();
  });

  it("renders the derived SSR marker without decorating row actions", () => {
    const { scanner, focus } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [
        { ...scannerShortInterestDefaults, symbol: "US.NVDA", shortSellRestricted: true, changePct: 12, last: 100, floatShares: 1, volume: 1, relativeVolume: null },
      ] } }));
    expect(screen.getByText("NVDA**")).toBeTruthy();
    fireEvent.doubleClick(screen.getByText("NVDA**"));
    expect(focus).toHaveBeenCalledWith("green", "US.NVDA");
    expect(focus).not.toHaveBeenCalledWith("green", "US.NVDA**");
  });

  it("renders an unrestricted scanner ticker without the marker", () => {
    const { scanner } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [
        { ...scannerShortInterestDefaults, symbol: "US.NVDA", shortSellRestricted: false, changePct: 12, last: 100, floatShares: 1, volume: 1, relativeVolume: null },
      ] } }));
    expect(screen.getByText("NVDA")).toBeTruthy();
    expect(screen.queryByText("NVDA**")).toBeNull();
  });

  it("renders no-print rows as em dash, never 0", () => {
    const { scanner } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [{ ...scannerShortInterestDefaults, symbol: "US.WXYZ", changePct: null, last: null, floatShares: null, volume: 0, relativeVolume: null }] } }));
    const rowCells = screen.getByText("WXYZ").closest("tr")!.querySelectorAll("td");
    expect([...rowCells].map((c) => c.textContent)).toContain("—");
    expect([...rowCells].some((c) => c.textContent === "0%")).toBe(false);
  });

  it("row double-click publishes focus to the panel's linked group", () => {
    const { scanner, focus } = renderPanel({ group: "blue" });
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [{ ...scannerShortInterestDefaults, symbol: "US.KO", changePct: 5, last: 1, floatShares: 1, volume: 1, relativeVolume: null }] } }));
    fireEvent.doubleClick(screen.getByText("KO"));
    expect(focus).toHaveBeenCalledWith("blue", "US.KO");
  });

  it("row double-click focuses main when the Scanner is in a secondary workspace", () => {
    const before = window.location.href;
    window.history.pushState({}, "", "?workspace=window-2");
    const main = { location: { href: `${window.location.origin}/?workspace=main` }, focus: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(main as unknown as Window);
    try {
      const { scanner, focus, commands } = renderPanel({ group: "blue" });
      act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
        payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [{ ...scannerShortInterestDefaults, symbol: "US.KO", changePct: 5, last: 1, floatShares: 1, volume: 1, relativeVolume: null }] } }));
      fireEvent.doubleClick(screen.getByText("KO"));
      expect(focus).toHaveBeenCalledWith("blue", "US.KO");
      expect(commands.sendCommand).toHaveBeenCalledWith("FocusMainWorkspace", {});
      expect(open).not.toHaveBeenCalled();
      expect(main.focus).not.toHaveBeenCalled();
    } finally {
      open.mockRestore();
      window.history.replaceState({}, "", before);
    }
  });

  it("row double-click falls back to green when the panel is pinned (no linked group)", () => {
    const { scanner, focus } = renderPanel({ group: null });
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [{ ...scannerShortInterestDefaults, symbol: "US.KO", changePct: 5, last: 1, floatShares: 1, volume: 1, relativeVolume: null }] } }));
    fireEvent.doubleClick(screen.getByText("KO"));
    expect(focus).toHaveBeenCalledWith("green", "US.KO");
  });

  // config.group is frozen at panel creation (dockview never re-invokes the panel
  // factory with a fresh config after a later swatch re-pick) — PanelFrame threads
  // the live re-picked group through as the `group` prop instead.
  it("row double-click uses the live group prop, not the frozen config.group, after a group re-pick", () => {
    const { scanner, focus } = renderPanel({ group: "green" }, "blue");
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [{ ...scannerShortInterestDefaults, symbol: "US.KO", changePct: 5, last: 1, floatShares: 1, volume: 1, relativeVolume: null }] } }));
    fireEvent.doubleClick(screen.getByText("KO"));
    expect(focus).toHaveBeenCalledWith("blue", "US.KO");
  });

  it.each(["legacy", "main/scanner"])("acknowledges new arrivals only on %s", (scannerId) => {
    const { scanner, focus } = renderPanel({}, undefined, undefined, undefined, scannerId);
    const baseline = { ...scannerShortInterestDefaults, symbol: "US.KO", changePct: 5, last: 1, floatShares: 1, volume: 1, relativeVolume: null };
    const newcomer = { ...baseline, symbol: "US.NEW" };
    const boards = [scannerId, "monitoring/scanner"];
    act(() => {
      for (const id of boards) {
        scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
          payload: { scannerId: id, refreshedAt: "2026-07-08T13:00:00.000Z", rows: [baseline] } });
        scanner.apply({ kind: "delta", topic: "scanner.rank", key: "premarket",
          payload: { scannerId: id, refreshedAt: "2026-07-08T13:00:05.000Z", rows: [baseline, newcomer] } });
      }
    });
    const row = screen.getByText("NEW").closest("tr") as HTMLElement;
    expect(row.style.background).toBe("rgba(154, 106, 27, 0.1)");
    fireEvent.mouseEnter(row);
    fireEvent.click(row);
    expect(scanner.currentView(scannerId).rows.find((r) => r.symbol === "US.NEW")?.isUnseen).toBe(false);
    expect(scanner.currentView("monitoring/scanner").rows.find((r) => r.symbol === "US.NEW")?.isUnseen).toBe(true);
    expect(row.style.fontWeight).toBe("");
    expect(row.style.background).toBe("transparent");
    expect(row.style.boxShadow).toContain("inset 0 0 0 1px");
    expect(focus).not.toHaveBeenCalled();
    act(() => scanner.apply({ kind: "delta", topic: "scanner.rank", key: "premarket",
      payload: { scannerId, refreshedAt: "2026-07-08T13:00:10.000Z", rows: [baseline, newcomer] } }));
    expect(scanner.currentView(scannerId).rows.find((r) => r.symbol === "US.NEW")?.isUnseen).toBe(false);
    expect(row.style.background).toBe("transparent");
    fireEvent.click(screen.getByText("KO"));
    fireEvent.mouseLeave(row);
    expect(row.style.boxShadow).toBe("none");
    expect(row.style.background).toBe("transparent");
  });

  it.each(["double-click", "context-menu"])("acknowledges a named Scanner's new arrival on %s", (gesture) => {
    const scannerId = "main/scanner";
    const { scanner } = renderPanel({}, undefined, undefined, undefined, scannerId);
    const baseline = { ...scannerShortInterestDefaults, symbol: "US.KO", changePct: 5, last: 1, floatShares: 1, volume: 1, relativeVolume: null };
    act(() => {
      scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
        payload: { scannerId, refreshedAt: "2026-07-08T13:00:00.000Z", rows: [baseline] } });
      scanner.apply({ kind: "delta", topic: "scanner.rank", key: "premarket",
        payload: { scannerId, refreshedAt: "2026-07-08T13:00:05.000Z", rows: [baseline, { ...baseline, symbol: "US.NEW" }] } });
    });
    const row = screen.getByText("NEW").closest("tr") as HTMLElement;
    if (gesture === "double-click") fireEvent.doubleClick(row);
    else fireEvent.contextMenu(row);
    expect(scanner.currentView(scannerId).rows.find((r) => r.symbol === "US.NEW")?.isUnseen).toBe(false);
    expect(row.style.background).toBe("transparent");
  });

  it("a single row click only outlines the row — it never loads the symbol into the group", () => {
    const { scanner, focus } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [{ ...scannerShortInterestDefaults, symbol: "US.KO", changePct: 5, last: 1, floatShares: 1, volume: 1, relativeVolume: null }] } }));
    fireEvent.click(screen.getByText("KO"));
    expect(focus).not.toHaveBeenCalled();
    const row = screen.getByText("KO").closest("tr") as HTMLElement;
    expect(row.style.background).toBe("transparent");
    expect(row.style.boxShadow).toContain("inset 0 0 0 1px");
  });

  it("right-click on a row shows an unconditional 'Add ... to watchlist' entry; clicking it sends WatchlistAdd for that row's symbol", () => {
    const { scanner, commands } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [{ ...scannerShortInterestDefaults, symbol: "US.KO", changePct: 5, last: 1, floatShares: 1, volume: 1, relativeVolume: null }] } }));
    const row = screen.getByText("KO").closest("tr") as HTMLElement;
    fireEvent.contextMenu(row, { clientX: 20, clientY: 30 });
    const btn = screen.getByRole("button", { name: "Add KO to watchlist" });
    expect(btn).toBeTruthy();
    fireEvent.click(btn);
    expect(commands.sendCommand).toHaveBeenCalledWith("WatchlistAdd", { symbol: "US.KO" });
  });

  it("hovering a non-selected, non-new-hit row shows the hover tint, cleared on mouse-leave", () => {
    const { scanner } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [{ ...scannerShortInterestDefaults, symbol: "US.KO", changePct: 5, last: 1, floatShares: 1, volume: 1, relativeVolume: null }] } }));
    const row = screen.getByText("KO").closest("tr") as HTMLElement;
    expect(row.style.background).toBe("transparent");
    fireEvent.mouseEnter(row);
    expect(row.style.background).toBe("rgba(154, 106, 27, 0.06)");
    fireEvent.mouseLeave(row);
    expect(row.style.background).toBe("transparent");
  });

  it("hovering a selected row leaves the background transparent", () => {
    const { scanner } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [{ ...scannerShortInterestDefaults, symbol: "US.KO", changePct: 5, last: 1, floatShares: 1, volume: 1, relativeVolume: null }] } }));
    const row = screen.getByText("KO").closest("tr") as HTMLElement;
    fireEvent.click(row);
    expect(row.style.background).toBe("transparent");
    fireEvent.mouseEnter(row);
    expect(row.style.background).toBe("transparent");
  });

  it("hovering a new-hit row leaves the flash background unchanged", () => {
    const { scanner } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [{ ...scannerShortInterestDefaults, symbol: "US.KO", changePct: 5, last: 1, floatShares: 1, volume: 1, relativeVolume: null }] } }));
    act(() => scanner.apply({ kind: "delta", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:05.000Z", rows: [
        { ...scannerShortInterestDefaults, symbol: "US.KO", changePct: 5, last: 1, floatShares: 1, volume: 1, relativeVolume: null },
        { ...scannerShortInterestDefaults, symbol: "US.NEW", changePct: 9, last: 1, floatShares: 1, volume: 1, relativeVolume: null },
      ] } }));
    const row = screen.getByText("NEW").closest("tr") as HTMLElement;
    const newHitBackground = row.style.background;
    expect(newHitBackground).not.toBe("transparent");
    expect(newHitBackground).not.toBe("rgba(154, 106, 27, 0.06)");
    fireEvent.mouseEnter(row);
    expect(row.style.background).toBe(newHitBackground);
  });

  it("has no persistent input row on load; the ⚙ button reveals the filter inputs", () => {
    renderPanel();
    expect(screen.queryByLabelText("min gain %")).toBeNull();
    expect(screen.queryByLabelText("float cap")).toBeNull();
    expect(screen.queryByLabelText("min volume")).toBeNull();
    expect(screen.queryByLabelText("min session volume")).toBeNull();
    expect(screen.queryByLabelText("rel vol ≥")).toBeNull();
    expect(screen.queryByLabelText("price ≥")).toBeNull();
    expect(screen.queryByLabelText("price ≤")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /filters/i }));
    expect(screen.getByLabelText("min gain %")).toBeTruthy();
    expect(screen.getByLabelText("float cap")).toBeTruthy();
    expect(screen.getByLabelText("min volume")).toBeTruthy();
    expect(screen.getByLabelText("min session volume")).toBeTruthy();
    expect(screen.getByLabelText("rel vol ≥")).toBeTruthy();
    expect(screen.getByLabelText("price ≥")).toBeTruthy();
    expect(screen.getByLabelText("price ≤")).toBeTruthy();
  });

  it("the summary line reflects the active thresholds", () => {
    const { scanner } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket", payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [], filters: { mode: "gainers", minChangePct: 10, maxFloatShares: 20_000_000, minVolume: 100_000, minSessionVolume: 250_000, minTurnover: 0, minRelativeVolume: 2.5, minPrice: 1.25, maxPrice: 20, floatUnit: "M", volumeUnit: "K", sessionVolumeUnit: "K" } } }));
    expect(screen.getByText(/change magnitude ≥ 10% · float ≤ 20M · vol ≥ 100k · session vol ≥ 250k · rel vol ≥ 2\.5 · price ≥ \$1\.25 · price ≤ \$20/)).toBeTruthy();
  });

  it("summary line reads 'no filters' when thresholds are off", () => {
    renderPanel();
    expect(screen.getByText(/no filters/)).toBeTruthy();
  });

  it("editing a threshold in the popover and clicking Apply persists via command", () => {
    const { commands } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /filters/i }));
    fireEvent.change(screen.getByLabelText("min gain %"), { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(commands.sendCommand).toHaveBeenCalledWith("SetScannerFilters", { filters: expect.objectContaining({ minChangePct: 7 }) });
  });

  it("routes filter edits to this workspace panel and saves the accepted panel settings", async () => {
    const { commands, onConfigChange } = renderPanel({}, undefined, undefined, undefined, "main/scanner-lowfloat");
    fireEvent.click(screen.getByRole("button", { name: /filters/i }));
    fireEvent.change(screen.getByLabelText("float cap"), { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(commands.sendCommand).toHaveBeenCalledWith("SetScannerFilters", expect.objectContaining({
      workspaceId: "main", panelId: "scanner-lowfloat", filters: expect.objectContaining({ maxFloatShares: 20_000_000 }),
    }));
    await waitFor(() => expect(onConfigChange).toHaveBeenCalledWith({ scannerFilters: expect.objectContaining({ maxFloatShares: 20_000_000 }) }));
  });

  it("Reset defaults clears the draft inputs without persisting until Apply", () => {
    const { onConfigChange } = renderPanel({ settings: { thresholds: { minChangePct: 10, floatCapShares: null, minVolume: 0 } } });
    fireEvent.click(screen.getByRole("button", { name: /filters/i }));
    fireEvent.click(screen.getByRole("button", { name: "Reset defaults" }));
    expect((screen.getByLabelText("min gain %") as HTMLInputElement).value).toBe("0");
    expect((screen.getByLabelText("min turnover") as HTMLInputElement).value).toBe("0");
    expect((screen.getByLabelText("rel vol ≥") as HTMLInputElement).value).toBe("0");
    expect((screen.getByLabelText("price ≥") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("price ≤") as HTMLInputElement).value).toBe("");
    expect(onConfigChange).not.toHaveBeenCalled();
  });

  it("submits the REL VOL threshold", () => {
    const { commands } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /filters/i }));
    fireEvent.change(screen.getByLabelText("rel vol ≥"), { target: { value: "2.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(commands.sendCommand).toHaveBeenCalledWith("SetScannerFilters", { filters: expect.objectContaining({ minRelativeVolume: 2.5 }) });
  });

  it("submits a fractional-million turnover threshold", () => {
    const { commands } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /filters/i }));
    fireEvent.change(screen.getByLabelText("min turnover"), { target: { value: "12.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(commands.sendCommand).toHaveBeenCalledWith("SetScannerFilters", { filters: expect.objectContaining({ minTurnover: 12_500_000 }) });
  });

  it("submits an independent Session Volume unit", () => {
    const { commands } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /filters/i }));
    fireEvent.change(screen.getByLabelText("session volume unit"), { target: { value: "M" } });
    fireEvent.change(screen.getByLabelText("min session volume"), { target: { value: "2.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(commands.sendCommand).toHaveBeenCalledWith("SetScannerFilters", expect.objectContaining({ filters: expect.objectContaining({ minSessionVolume: 2_500_000, volumeUnit: "K", sessionVolumeUnit: "M" }) }));
  });

  it("submits arbitrary decimal price bounds", () => {
    const { commands } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /filters/i }));
    fireEvent.change(screen.getByLabelText("price ≥"), { target: { value: "1.2345" } });
    fireEvent.change(screen.getByLabelText("price ≤"), { target: { value: "20.25" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(commands.sendCommand).toHaveBeenCalledWith("SetScannerFilters", { filters: expect.objectContaining({ minPrice: 1.2345, maxPrice: 20.25 }) });
  });

  it("keeps invalid price ranges open and does not send them", () => {
    const { commands } = renderPanel();
    commands.sendCommand.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /filters/i }));
    fireEvent.change(screen.getByLabelText("price ≥"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("price ≤"), { target: { value: "5" } });
    expect(screen.getByText("Minimum price must be no greater than maximum price")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Apply" })).toHaveProperty("disabled", true);
    expect(commands.sendCommand).not.toHaveBeenCalled();
  });

  it("closes settings outside or on Escape and discards the draft", () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /filters/i }));
    fireEvent.change(screen.getByLabelText("price ≥"), { target: { value: "1.25" } });
    fireEvent.mouseDown(screen.getByTestId("scanner-filter-summary"));
    expect(screen.queryByLabelText("price ≥")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /filters/i }));
    expect((screen.getByLabelText("price ≥") as HTMLInputElement).value).toBe("");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByLabelText("price ≥")).toBeNull();
  });

  it("does not close when clicking inside the settings popover", () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /filters/i }));
    fireEvent.mouseDown(screen.getByLabelText("price ≥"));
    expect(screen.getByLabelText("price ≥")).toBeTruthy();
  });

  it("offers Most active, hides change threshold, persists it, and resets sort to volume descending", () => {
    const { commands, onConfigChange } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /filters/i }));
    fireEvent.change(screen.getByLabelText("rank mode"), { target: { value: "most_active" } });
    expect(screen.queryByLabelText("min gain %")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(commands.sendCommand).toHaveBeenCalledWith("SetScannerFilters", { filters: expect.objectContaining({ mode: "most_active" }) });
    expect(onConfigChange).toHaveBeenCalledWith({ sort: { col: "vol", dir: "desc" } });
  });

  it("offers Session Volume without a price-change floor and explains the candidate cutoff", async () => {
    const { commands, onConfigChange } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /filters/i }));
    fireEvent.change(screen.getByLabelText("rank mode"), { target: { value: "session_volume" } });
    expect(screen.queryByLabelText("min gain %")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(commands.sendCommand).toHaveBeenCalledWith("SetScannerFilters", { filters: expect.objectContaining({ mode: "session_volume" }) });
    expect(onConfigChange).toHaveBeenCalledWith({ sort: { col: "sessionVol", dir: "desc" } });
    await waitFor(() => expect(within(screen.getByTestId("scanner-filter-summary")).getByText(/Session Volume · top 200 candidates/)).toBeTruthy());
  });

  it("labels extended-hours Most active as approximate", () => {
    const { scanner } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "afterhours", payload: {
      refreshedAt: "2026-07-08T21:00:00.000Z", rows: [], filters: { mode: "most_active", minChangePct: 99, maxFloatShares: null, minVolume: 0, minTurnover: 0, minRelativeVolume: 0, minPrice: 0, maxPrice: 0, floatUnit: "M", volumeUnit: "K", sessionVolumeUnit: "K" },
    } }));
    expect(screen.getByText(/Most active · approximate/)).toBeTruthy();
    expect(screen.queryByText(/change/)).toBeNull();
  });

  it("default view sorts by % change descending", () => {
    const { scanner } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [
        { ...scannerShortInterestDefaults, symbol: "US.LOW", changePct: 2, last: 1, floatShares: 1, volume: 1, relativeVolume: null },
        { ...scannerShortInterestDefaults, symbol: "US.HIGH", changePct: 40, last: 1, floatShares: 1, volume: 1, relativeVolume: null },
      ] } }));
    const symbols = [...document.querySelectorAll("tbody tr td:first-child")].map((td) => td.textContent);
    expect(symbols).toEqual(["HIGH", "LOW"]);
  });

  it("clicking the % header toggles sort direction and persists it via onConfigChange", () => {
    const { scanner, onConfigChange } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [
        { ...scannerShortInterestDefaults, symbol: "US.LOW", changePct: 2, last: 1, floatShares: 1, volume: 1, relativeVolume: null },
        { ...scannerShortInterestDefaults, symbol: "US.HIGH", changePct: 40, last: 1, floatShares: 1, volume: 1, relativeVolume: null },
      ] } }));
    fireEvent.click(screen.getByRole("columnheader", { name: /%/ }));
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({
      sort: { col: "changePct", dir: "asc" } }));
    const symbols = [...document.querySelectorAll("tbody tr td:first-child")].map((td) => td.textContent);
    expect(symbols).toEqual(["LOW", "HIGH"]);
  });

  it("sorts by REL VOL with unavailable values last", () => {
    const { scanner, onConfigChange } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [
        { ...scannerShortInterestDefaults, symbol: "US.UNKNOWN", changePct: 2, last: 1, floatShares: 1, volume: 1, relativeVolume: null },
        { ...scannerShortInterestDefaults, symbol: "US.LOW", changePct: 40, last: 1, floatShares: 1, volume: 1, relativeVolume: 1.2 },
        { ...scannerShortInterestDefaults, symbol: "US.HIGH", changePct: 3, last: 1, floatShares: 1, volume: 1, relativeVolume: 8.4 },
      ] } }));
    fireEvent.click(screen.getByRole("columnheader", { name: /REL VOL/ }));
    expect(onConfigChange).toHaveBeenCalledWith({ sort: { col: "relVol", dir: "desc" } });
    const symbols = [...document.querySelectorAll("tbody tr td:first-child")].map((td) => td.textContent);
    expect(symbols).toEqual(["HIGH", "LOW", "UNKNOWN"]);
  });

  it("renders and sorts Turnover with unavailable values last", () => {
    const { scanner, onConfigChange } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [
        { ...scannerShortInterestDefaults, symbol: "US.UNKNOWN", changePct: 2, last: 1, floatShares: 1, volume: 1, turnover: null, relativeVolume: null },
        { ...scannerShortInterestDefaults, symbol: "US.LOW", changePct: 40, last: 1, floatShares: 1, volume: 1, turnover: 850_000, relativeVolume: null },
        { ...scannerShortInterestDefaults, symbol: "US.HIGH", changePct: 3, last: 1, floatShares: 1, volume: 1, turnover: 12_500_000, relativeVolume: null },
      ] } }));
    expect(screen.getByText("850K")).toBeTruthy();
    expect(screen.getByText("12.5M")).toBeTruthy();
    expect(screen.getByText("12.5M").closest("td")?.getAttribute("title")).toBe("Latest reported base daily dollar turnover.");
    fireEvent.click(screen.getByRole("columnheader", { name: /Turnover/ }));
    expect(onConfigChange).toHaveBeenCalledWith({ sort: { col: "turnover", dir: "desc" } });
    expect([...document.querySelectorAll("tbody tr td:first-child")].map((td) => td.textContent)).toEqual(["HIGH", "LOW", "UNKNOWN"]);
    fireEvent.click(screen.getByRole("columnheader", { name: /Turnover/ }));
    expect([...document.querySelectorAll("tbody tr td:first-child")].map((td) => td.textContent)).toEqual(["LOW", "HIGH", "UNKNOWN"]);
  });

  it("renders Reported Short Interest with its report-date-only tooltip", () => {
    const { scanner } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [
        { symbol: "US.XOS", changePct: 5, last: 1, floatShares: 1, volume: 1, sessionVolume: 1, relativeVolume: null, shortInterest: 547_619, shortInterestAsOf: "2026-07-31" },
        { symbol: "US.SGLY", changePct: 4, last: 1, floatShares: 1, volume: 1, sessionVolume: 1, relativeVolume: null, shortInterest: 9_067, shortInterestAsOf: "2026-07-31" },
        { symbol: "US.SXTC", changePct: 3, last: 1, floatShares: 1, volume: 1, sessionVolume: 1, relativeVolume: null, shortInterest: 4_613_535, shortInterestAsOf: "2026-07-31" },
        { symbol: "US.ZERO", changePct: 2, last: 1, floatShares: 1, volume: 1, sessionVolume: 1, relativeVolume: null, shortInterest: 0, shortInterestAsOf: "2026-07-31" },
        { symbol: "US.NONE", changePct: 1, last: 1, floatShares: 1, volume: 1, sessionVolume: 1, relativeVolume: null, shortInterest: null, shortInterestAsOf: null },
      ] } }));
    expect(screen.getByText("547.62K")).toBeTruthy();
    expect(screen.getByText("9.07K")).toBeTruthy();
    expect(screen.getByText("4.61M")).toBeTruthy();
    expect(screen.getByText("ZERO").closest("tr")!.lastElementChild?.textContent).toBe("0");
    expect(screen.getByText("XOS").closest("tr")!.lastElementChild?.getAttribute("title")).toBe("as of 2026-07-31");
    expect(screen.getByText("NONE").closest("tr")!.lastElementChild?.getAttribute("title")).toBeNull();
  });

  it("sorts by Short Int with unavailable values last and persists the source sort", () => {
    const { scanner, onConfigChange } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "premarket",
      payload: { refreshedAt: "2026-07-08T13:00:00.000Z", rows: [
        { symbol: "US.UNKNOWN", changePct: 2, last: 1, floatShares: 1, volume: 1, sessionVolume: null, relativeVolume: null, shortInterest: null, shortInterestAsOf: null },
        { symbol: "US.LOW", changePct: 40, last: 1, floatShares: 1, volume: 1, sessionVolume: 1, relativeVolume: null, shortInterest: 9_067, shortInterestAsOf: "2026-07-31" },
        { symbol: "US.HIGH", changePct: 3, last: 1, floatShares: 1, volume: 1, sessionVolume: 1, relativeVolume: null, shortInterest: 547_619, shortInterestAsOf: "2026-07-31" },
      ] } }));
    fireEvent.click(screen.getByRole("columnheader", { name: /Short Int/ }));
    expect(onConfigChange).toHaveBeenCalledWith({ sort: { col: "shortInterest", dir: "desc" } });
    const symbols = [...document.querySelectorAll("tbody tr td:first-child")].map((td) => td.textContent);
    expect(symbols).toEqual(["HIGH", "LOW", "UNKNOWN"]);
  });

  it("follows the live session label", () => {
    const { scanner } = renderPanel();
    act(() => scanner.apply({ kind: "snapshot", topic: "scanner.rank", key: "afterhours",
      payload: { refreshedAt: "2026-07-08T21:00:00.000Z", rows: [
        { ...scannerShortInterestDefaults, symbol: "US.AH", changePct: 3, last: 1, floatShares: 1, volume: 1, relativeVolume: null }] } }));
    expect(screen.getByText(/after-hours/i)).toBeTruthy();
  });
});
