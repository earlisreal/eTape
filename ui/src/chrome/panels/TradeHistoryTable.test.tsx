// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";
import { ThemeProvider, useTheme } from "../ThemeProvider";
import { usePanelTableSettings } from "./tableColumnLayout";
import { TradeHistoryTable, tradeHistoryColumnLayout } from "./TradeHistoryTable";
import { makeStores } from "../../data/registry";
import { LIGHT } from "../../render/palette";
import type { ClosedTradeRow } from "../../wire/contract";
import type { PanelProps } from "./registry";

// jsdom normalizes inline hex colors to rgb() on the CSSStyleDeclaration.
const hexToRgb = (hex: string): string => {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
};

const row = (o: Partial<ClosedTradeRow>): ClosedTradeRow => ({
  venue: "alpaca-paper", symbol: "US.AAPL", isLong: true, qty: 10,
  entryPrice: 100, exitPrice: 105, realized: 50, openMs: 1000, closeMs: 2000, seq: 1,
  ...o,
});
const snap = (payload: ClosedTradeRow[]) => ({ kind: "snapshot" as const, topic: "exec.trades" as never, payload });

function mkProps(settings: Record<string, unknown> = {}) {
  const stores = makeStores();
  const configChanges: Array<Record<string, unknown>> = [];
  const props = {
    config: { id: "t-tradehistory", panelId: "account", group: null, settings },
    stores, scheduler: {} as never, width: 800, height: 400,
    linkGroups: {} as never,
    commands: { sendCommand: async () => ({ kind: "ack" as const, corrId: "c", status: "accepted" as const }), sendQuery: async () => [] },
    onConfigChange: (s: Record<string, unknown>) => configChanges.push(s),
  } as PanelProps;
  return { props, stores, configChanges };
}

// TradeHistoryTable takes palette as a prop (AccountPanel resolves it once via
// useTheme() and passes it down to every table, same as PositionsTable) — this
// harness mirrors that call site inside a ThemeProvider.
function Harness(props: { stores: PanelProps["stores"]; config: PanelProps["config"]; onConfigChange: PanelProps["onConfigChange"]; venue: string; availableWidth: number }) {
  const { palette } = useTheme();
  const { settings, patch, save } = usePanelTableSettings(props.config.settings, props.onConfigChange);
  const layout = tradeHistoryColumnLayout(settings, save, true);
  return <TradeHistoryTable {...props} config={{ ...props.config, settings }} onConfigChange={patch} palette={palette} layout={layout} showEntryValue />;
}
function renderHarness(props: ReturnType<typeof mkProps>["props"], venue: string) {
  return render(
    <ThemeProvider>
      <Harness stores={props.stores} config={props.config} onConfigChange={props.onConfigChange} venue={venue} availableWidth={props.width} />
    </ThemeProvider>,
  );
}

describe("TradeHistoryTable", () => {
  it("shows the total entry value for a completed short with multiple opening fills", () => {
    const { props, stores } = mkProps();
    stores.trades.apply(snap([row({ isLong: false, qty: 100, entryPrice: 11 })]));
    renderHarness(props, "alpaca-paper");
    expect(screen.getByText("$1,100.00")).toBeTruthy();
  });

  it("rounds displayed quantities to at most four decimal places", () => {
    const { props, stores } = mkProps();
    stores.trades.apply(snap([
      row({ seq: 1, qty: 2.083333339 }),
      row({ seq: 2, qty: 1.818181818 }),
      row({ seq: 3, qty: 30 }),
    ]));
    renderHarness(props, "alpaca-paper");

    expect(screen.getByText("2.0833")).toBeTruthy();
    expect(screen.getByText("1.8182")).toBeTruthy();
    expect(screen.getByText("30")).toBeTruthy();
  });

  it("preserves sub-dollar Entry, Exit and signed Diff precision without changing total P&L", () => {
    const { props, stores } = mkProps();
    stores.trades.apply(snap([
      row({ seq: 1, entryPrice: 0.1234, exitPrice: 0.1259, realized: 0.025 }),
      row({ seq: 2, entryPrice: 0.5, exitPrice: 0.4975, realized: -0.025 }),
      row({ seq: 3, entryPrice: 1, exitPrice: 1, realized: 0 }),
      row({ seq: 4, entryPrice: 2.5, exitPrice: 1.25, realized: -12.5 }),
      row({ seq: 5, entryPrice: 0, exitPrice: 0.99996, realized: 10 }),
    ]));
    renderHarness(props, "alpaca-paper");
    const expected = [
      ["0.1234", "0.1259", "0.0025", "0.03"],
      ["0.5000", "0.4975", "-0.0025", "-0.03"],
      ["1.00", "1.00", "0.00", "0.00"],
      ["2.50", "1.25", "-1.25", "-12.50"],
      ["0.00", "1.0000", "1.0000", "10.00"],
    ];
    expected.forEach((values, i) => {
      const tr = screen.getByTestId(`trade-${i + 1}`);
      expect(["entryPrice", "exitPrice", "diff", "realized"].map((col) => tr.querySelector(`[data-column="${col}"]`)?.textContent)).toEqual(values);
    });
    fireEvent.click(screen.getByTestId("trade-history-table").querySelector('th[data-column="entryPrice"]')!);
    expect([...document.querySelectorAll("tbody tr")].map((tr) => tr.getAttribute("data-testid"))).toEqual(["trade-4", "trade-3", "trade-2", "trade-1", "trade-5"]);
  });
  it("shows Diff as Exit minus Entry immediately after Exit and removes Venue", () => {
    const { props, stores } = mkProps();
    act(() => stores.trades.apply(snap([row({ seq: 1, entryPrice: 100, exitPrice: 104.5 })])));
    renderHarness(props, "alpaca-paper");
    const table = screen.getByTestId("trade-history-table");

    expect([...table.querySelectorAll("thead th")].map((th) => th.getAttribute("data-column"))).toEqual([
      "symbol", "qty", "entryPrice", "entryValue", "exitPrice", "diff", "realized", "openMs", "closeMs", "duration",
    ]);
    expect(table.querySelector("[data-column='venue']")).toBeNull();
    expect(table.querySelector("tbody tr [data-column='diff']")?.textContent).toBe("4.50");
  });

  it("renders rows sorted by closeMs descending by default", () => {
    const { props, stores } = mkProps();
    act(() => {
      stores.trades.apply(snap([
        row({ seq: 1, symbol: "US.AAPL", closeMs: 1000 }),
        row({ seq: 2, symbol: "US.MSFT", closeMs: 3000 }),
        row({ seq: 3, symbol: "US.TSLA", closeMs: 2000 }),
      ]));
    });
    renderHarness(props, "alpaca-paper");
    const rows = screen.getAllByRole("row").slice(1); // drop header row
    expect(rows[0].textContent).toContain("MSFT");
    expect(rows[1].textContent).toContain("TSLA");
    expect(rows[2].textContent).toContain("AAPL");
  });

  it("colors a winning trade's Realized cell with palette.up and a losing trade's with palette.down", () => {
    const { props, stores } = mkProps();
    act(() => {
      stores.trades.apply(snap([
        row({ seq: 1, symbol: "US.AAPL", realized: 50, closeMs: 1000 }),
        row({ seq: 2, symbol: "US.MSFT", realized: -30, closeMs: 2000 }),
      ]));
    });
    renderHarness(props, "alpaca-paper");
    // Row-level Realized mirrors PositionsTable's unrealizedPnl cell (AccountPanel.tsx:182):
    // plain formatPrice, no $ sign, ASCII hyphen-minus from toFixed (not money()'s unicode minus).
    const winCell = screen.getByText("50.00");
    const lossCell = screen.getByText("-30.00");
    expect(winCell.style.color).toBe(hexToRgb(LIGHT.up));
    expect(lossCell.style.color).toBe(hexToRgb(LIGHT.down));
  });

  it("filters rows to the selected venue", () => {
    const { props, stores } = mkProps();
    act(() => {
      stores.trades.apply(snap([
        row({ seq: 1, venue: "alpaca-paper", symbol: "US.AAPL", closeMs: 1000 }),
        row({ seq: 2, venue: "tradezero-live", symbol: "US.MSFT", closeMs: 2000 }),
      ]));
    });
    renderHarness(props, "alpaca-paper");
    expect(screen.getByText("AAPL")).toBeTruthy();
    expect(screen.queryByText("MSFT")).toBeNull();
  });

  it("clicking a sortable header sorts and persists under settings.tradesSort (not the generic sort key)", () => {
    const { props, stores, configChanges } = mkProps();
    act(() => {
      stores.trades.apply(snap([
        row({ seq: 1, symbol: "US.AAPL", qty: 10, closeMs: 1000 }),
        row({ seq: 2, symbol: "US.MSFT", qty: 300, closeMs: 2000 }),
      ]));
    });
    renderHarness(props, "alpaca-paper");
    fireEvent.click(screen.getByText("Qty"));
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0].textContent).toContain("MSFT"); // desc by qty: 300 before 10
    expect(configChanges.at(-1)).toEqual({ tradesSort: { col: "qty", dir: "desc" } });
  });

  it("restores a persisted tradesSort setting across a re-mount", () => {
    const { props, stores } = mkProps({ tradesSort: { col: "qty", dir: "asc" } });
    act(() => {
      stores.trades.apply(snap([
        row({ seq: 1, symbol: "US.AAPL", qty: 300, closeMs: 1000 }),
        row({ seq: 2, symbol: "US.MSFT", qty: 10, closeMs: 2000 }),
      ]));
    });
    renderHarness(props, "alpaca-paper");
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0].textContent).toContain("MSFT"); // asc by qty: 10 before 300
    expect(rows[1].textContent).toContain("AAPL");
  });

  it("renders Opened/Closed/Duration via formatClock/formatDuration", () => {
    const { props, stores } = mkProps();
    const openMs = Date.parse("2026-07-06T13:30:00Z");
    const closeMs = openMs + 192000; // +3m12s
    act(() => {
      stores.trades.apply(snap([row({ seq: 1, symbol: "US.AAPL", openMs, closeMs })]));
    });
    renderHarness(props, "alpaca-paper");
    expect(screen.getByText("09:30:00")).toBeTruthy();
    expect(screen.getByText("09:33:12")).toBeTruthy();
    expect(screen.getByText("03m 12s")).toBeTruthy();
  });
});
