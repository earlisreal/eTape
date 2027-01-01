// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen, act, fireEvent, waitFor } from "@testing-library/react";
import { ThemeProvider } from "../ThemeProvider";
import { ToastProvider } from "../Toast";
import { OrderConfigProvider } from "../exec/useOrderConfig";
import { AccountPanel } from "./AccountPanel";
import { makeStores } from "../../data/registry";
import { LinkGroups } from "../linkGroups";
import { FakeBus, FakeBusHub } from "../../../test/fakes";
import type { AckMsg, AccountRow, ClosedOrder, ClosedTradeRow, ExecStatus, Order, PositionRow, SubmitOrderArgs } from "../../wire/contract";
import type { PanelProps } from "./registry";
import type { LinkGroup } from "../linkGroups";
import { newTrailConfig } from "../exec/trailing";

function mkProps(group: LinkGroup = "green", groupProp?: LinkGroup) {
  const stores = makeStores();
  const sent: Array<{ name: string; args: unknown }> = [];
  const configChanges: Array<Record<string, unknown>> = [];
  const commands = {
    sendCommand: vi.fn(async (name: string, args: unknown): Promise<AckMsg> => { sent.push({ name, args }); return { kind: "ack", corrId: "c", status: "accepted" }; }),
    sendQuery: vi.fn(async () => []),
  };
  const linkGroups = new LinkGroups(new FakeBus(new FakeBusHub()), () => {});
  const selectedGroup = groupProp === undefined ? group : groupProp;
  if (selectedGroup !== null) linkGroups.focusVenue(selectedGroup, "alpaca-paper");
  const focus = vi.fn();
  vi.spyOn(linkGroups, "focus").mockImplementation(focus);
  const props = {
    config: { id: "t-account", panelId: "account", group, settings: {} },
    stores, scheduler: {} as never, width: 800, height: 400, linkGroups, commands,
    group: groupProp,
    onConfigChange: (s: Record<string, unknown>) => configChanges.push(s),
  } as PanelProps;
  return { props, stores, sent, configChanges, linkGroups, focus };
}
const acct = (venue: string, o: Partial<AccountRow> = {}): AccountRow => ({ venue, equity: 100, buyingPower: 400, availableCash: 50, sodEquity: 100, realized: 0, dayPnl: 0, leverage: 4, tsMs: 1, cycleStartMs: 0, cycleRealized: 0, ...o });
const status = (masterArmed: boolean, ...venueIds: string[]): ExecStatus => ({
  masterArmed, global: { maxDayLoss: 0, maxSymbolPositionValue: 0, maxSymbolPositionShares: 0 },
  venues: (venueIds.length ? venueIds : ["alpaca-paper"]).map((venue) => ({
    venue, broker: "alpaca", connected: true, reconcilePending: false, positionDataReady: true, flattenPending: false,
    note: "", lastReconcileMs: null, gate: { maxOrderValue: 0, maxPositionValue: 0, maxPositionShares: 0, maxOpenOrders: 0 },
  })),
});
const pos = (o: Partial<PositionRow>): PositionRow => ({ venue: "alpaca-paper", symbol: "US.AAPL", qty: 300, avgPrice: 3.4, unrealizedPnl: 30, dayBasis: 3.4, openedMs: 0, ...o });

function wrap(props: PanelProps) {
  return render(
    <ThemeProvider><ToastProvider><OrderConfigProvider commands={props.commands}>
      <AccountPanel {...props} />
    </OrderConfigProvider></ToastProvider></ThemeProvider>,
  );
}

describe("AccountPanel", () => {
  it("edits an inactive Account table through the gear and resets only that table", () => {
    const { props, stores } = mkProps();
    stores.exec.apply({ kind: "snapshot", topic: "exec.status", payload: status(false) });
    wrap(props);
    fireEvent.click(screen.getByRole("button", { name: "Account settings" }));
    const table = screen.getByRole("combobox", { name: "Table" });
    expect((table as HTMLSelectElement).value).toBe("positions");
    fireEvent.click(screen.getByRole("checkbox", { name: "Avg" }));
    fireEvent.change(table, { target: { value: "fills" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Order ID" }));
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Fills" }));
    expect(screen.queryByRole("columnheader", { name: "Order ID" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Account settings" }));
    expect((screen.getByRole("combobox", { name: "Table" }) as HTMLSelectElement).value).toBe("fills");
    fireEvent.click(screen.getByRole("button", { name: "Reset columns" }));
    expect(screen.getByRole("columnheader", { name: "Order ID" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Positions/ }));
    expect(screen.queryByRole("columnheader", { name: "Avg" })).toBeNull();
  });

  it("sorts open stock entry values numerically and updates them after a partial exit", () => {
    const { props, stores } = mkProps();
    stores.exec.apply({ kind: "snapshot", topic: "exec.status", payload: status(false) });
    props.config.settings.posColumnWidths = { qty: 120 };
    props.width = 500;
    const positions = [
      pos({ symbol: "US.LONG", qty: 20, avgPrice: 195.25 }),
      pos({ symbol: "US.SHORT", qty: -2.5, avgPrice: 100 }),
      pos({ symbol: "US.UNKNOWN", qty: 5, avgPrice: 0 }),
    ];
    const publish = () => stores.exec.apply({ kind: "snapshot", topic: "exec.positions", payload: positions });
    publish();
    wrap(props);
    const header = screen.getByRole("columnheader", { name: /^Entry Value/ });
    expect(header.previousElementSibling?.textContent?.trim()).toBe("Avg");
    expect(screen.getByTestId("positions-resize-qty").getAttribute("aria-valuenow")).toBe("120");
    fireEvent.click(header);
    const values = () => Array.from(header.closest("table")!.querySelectorAll('tbody [data-column="entryValue"]'), (cell) => cell.textContent);
    expect(values()).toEqual(["$3,905.00", "$250.00", "—"]);
    fireEvent.click(header);
    expect(values()).toEqual(["$250.00", "$3,905.00", "—"]);
    act(() => {
      positions[0] = { ...positions[0], qty: 10 };
      publish();
    });
    expect(values()).toEqual(["$250.00", "$1,952.50", "—"]);
  });

  it("shows since-reset Simulator trades as plain symbols in a saved History tab", async () => {
    const { props, stores, linkGroups } = mkProps();
    props.config.settings = { tab: "history", tradesSort: { col: "symbol", dir: "asc" } };
    const st = status(false, "sim");
    st.venues[0].broker = "sim";
    stores.exec.apply({ kind: "snapshot", topic: "exec.status", payload: st });
    linkGroups.focusVenue("green", "sim");
    const account = (period: string) => stores.exec.apply({ kind: "snapshot", topic: "exec.account", payload: acct("sim", {
      paper: { period, startedMs: 1, funding: 100, total: 0, realized: 0, unrealized: 0 },
    }) });
    account("before");
    const trades: ClosedTradeRow[] = [{
      seq: 1, venue: "sim", symbol: "US.TEST", isLong: true, qty: 1, entryPrice: 5, exitPrice: 6,
      realized: 1, openMs: 1, closeMs: 2, paperCycle: "cycle", paperPeriod: "before",
    }];
    props.commands.sendQuery = vi.fn(async (_name, args) => {
      const query = args as { period?: string; before?: number };
      if (query.period !== "before") return { trades: [], fills: [] };
      if (query.before === 1) {
        return { trades: [{ ...trades[0], seq: 0, symbol: "US.OLDER", qty: 100, entryPrice: 11 }], fills: [] };
      }
      return { trades, fills: [], before: 1 };
    });
    wrap(props);
    expect(await screen.findByText("TEST")).toBeTruthy();
    expect(screen.getByText("$5.00", { exact: true })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "TEST" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Trading period" })).toBeNull();
    expect(props.commands.sendQuery).toHaveBeenCalledWith("QueryPaperHistory", {
      venue: "sim", period: "before", before: 0, fills: false,
    });
    fireEvent.click(screen.getByRole("button", { name: "Load older" }));
    expect(await screen.findByText("$1,100.00", { exact: true })).toBeTruthy();
    expect(screen.getByText("$5.00", { exact: true })).toBeTruthy();
    act(() => account("after"));
    await waitFor(() => expect(screen.getByText("0 closed trades")).toBeTruthy());
    expect(screen.queryByText("TEST")).toBeNull();
  });

  it("keeps the selected group's environment through canceled/accepted switches and metadata updates", () => {
    const { props, stores, linkGroups } = mkProps();
    const st = status(false, "alpaca-paper", "other");
    st.venues[0].env = "paper";
    st.venues[1].env = "live";
    st.venues[1].connected = false;
    stores.exec.apply({ kind: "snapshot", topic: "exec.status", payload: st });
    wrap(props);
    expect(screen.getByTestId("venue-environment-badge").textContent).toBe("PAPER");
    act(() => linkGroups.focusVenue("blue", "other"));
    expect(screen.getByTestId("venue-environment-badge").textContent).toBe("PAPER");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    try {
      fireEvent.change(screen.getByTestId("acct-venue"), { target: { value: "other" } });
      expect(confirm).toHaveBeenCalledOnce();
      expect(linkGroups.venueFor("green")).toBe("alpaca-paper");
      expect(screen.getByTestId("venue-environment-badge").textContent).toBe("PAPER");
      confirm.mockReturnValue(true);
      fireEvent.change(screen.getByTestId("acct-venue"), { target: { value: "other" } });
      expect(linkGroups.venueFor("green")).toBe("other");
      expect(screen.getByTestId("venue-environment-badge").textContent).toBe("LIVE");
      act(() => stores.exec.apply({ kind: "delta", topic: "exec.status", payload: {
        ...st, venues: [st.venues[0], { ...st.venues[1], env: "paper", broker: "sim" }],
      } }));
      expect(screen.getByTestId("venue-environment-badge").textContent).toBe("SIM");
      act(() => stores.exec.apply({ kind: "delta", topic: "exec.status", payload: { ...st, venues: [st.venues[0]] } }));
      expect(screen.queryByTestId("venue-environment-badge")).toBeNull();
    } finally {
      confirm.mockRestore();
    }
  });

  it("shows no venue environment for a pinned panel", () => {
    const { props, stores } = mkProps(null);
    const st = status(false);
    st.venues[0].env = "live";
    stores.exec.apply({ kind: "snapshot", topic: "exec.status", payload: st });
    wrap(props);
    expect(screen.queryByTestId("venue-environment-badge")).toBeNull();
  });

  it.each([["BUY", "SELL", 0.123456, 0], ["SHORT", "COVER", 62300, 2]] as const)(
    "shows a separate pending stop for a %s entry and removes it when the IOC settles",
    (side, closeSide, stopPrice, filled) => {
      const { props, stores, linkGroups } = mkProps();
      const venue = "mexc-live";
      const symbol = "PERP.MEXC.BTC_USDT";
      const st = status(true, venue);
      st.venues[0].broker = "mexc";
      st.venues[0].env = "live";
      stores.exec.apply({ kind: "snapshot", topic: "exec.status", payload: st });
      linkGroups.hydrate({ green: symbol });
      linkGroups.focusVenue("green", venue);
      const entry: Order = { venue, symbol, id: "waiting-risk", side, type: "STOP_LIMIT", tif: "IOC", session: "AUTO",
        qty: 6, limitPrice: 62882, stopPrice: 62259.7, pendingProtectionPrice: stopPrice,
        status: "SUBMITTED", executedQty: 0, leavesQty: 6, avgFillPrice: 0, rejectReason: "", replacesId: "",
        createdMs: 1, updatedMs: 1, held: { phase: "WAITING", deadlineMs: 2 } };
      stores.exec.apply({ kind: "snapshot", topic: "exec.orders", payload: [entry] });
      wrap(props);
      const table = screen.getByTestId("open-orders-table");
      const column = (key: string) => Array.from(table.querySelectorAll(`tbody td[data-column="${key}"]`), cell => cell.textContent);
      expect(column("side")).toEqual([side, closeSide]);
      expect(column("stopPrice")).toEqual(["62259.700", stopPrice === 62300 ? "62300.000" : "0.123456"]);
      expect(column("qty")).toEqual(["6", "—"]);
      expect(column("state")).toEqual(["Submitted", "Pending fill"]);
      expect(column("actions")).toEqual(["Cancel", ""]);
      expect(screen.getByText("Open Orders (2)")).toBeTruthy();

      act(() => {
        stores.exec.apply({ kind: "delta", topic: "exec.orders", payload: { ...entry, status: "CANCELED", executedQty: filled, leavesQty: entry.qty - filled } });
        if (filled) {
          const stop: Order = { ...entry, id: "active-stop", side: closeSide, type: "STOP", limitPrice: 0, stopPrice,
            status: "SUBMITTED", qty: filled, leavesQty: filled };
          delete stop.pendingProtectionPrice;
          stores.exec.apply({ kind: "delta", topic: "exec.orders", payload: stop });
        }
      });
      expect(screen.queryByText("Pending fill")).toBeNull();
      expect(column("side")).toEqual(filled ? [closeSide] : []);
      expect(column("qty")).toEqual(filled ? [String(filled)] : []);
      expect(screen.getByText(`Open Orders (${filled ? 1 : 0})`)).toBeTruthy();
    },
  );

  it("formats sub-dollar prices and fractional fill quantities while keeping P&L at two decimals", () => {
    const { props, stores } = mkProps();
    stores.exec.apply({ kind: "snapshot", topic: "exec.status", payload: status(true) });
    stores.exec.apply({ kind: "snapshot", topic: "exec.account", key: "alpaca-paper", payload: acct("alpaca-paper", { equity: 0.1234 }) });
    const prices = [0.1234, 0.5, 1, 0];
    stores.exec.apply({ kind: "snapshot", topic: "exec.positions", payload: prices.map((avgPrice, i) => pos({ symbol: `US.P${i}`, avgPrice, unrealizedPnl: 0.1234 })) });
    const quantities = [0.294117648, 735, 0.588235293, 1470];
    stores.fills.ingest(prices.map((price, i) => ({ venue: "alpaca-paper", orderId: `fill-${i}`, symbol: `US.P${i}`, side: "BUY", qty: quantities[i], price, tsMs: i + 1 })));
    wrap(props);
    expect(screen.getByTestId("acct-equity").textContent).toBe("$0.12");
    for (const [i, want] of ["0.1234", "0.5000", "1.00", "0.00"].entries()) {
      const tr = screen.getByTestId(`flatten-alpaca-paper-US.P${i}`).closest("tr")!;
      expect(tr.querySelector('[data-column="avgPrice"]')?.textContent).toBe(want);
      expect(tr.querySelector('[data-column="unrealizedPnl"]')?.textContent).toBe("0.12");
    }
    fireEvent.click(screen.getByRole("button", { name: "Fills" }));
    const table = screen.getByTestId("fills-table");
    expect([...table.querySelectorAll('tbody [data-column="price"]')].map((cell) => cell.textContent))
      .toEqual(["0.00", "1.00", "0.5000", "0.1234"]);
    expect([...table.querySelectorAll('tbody [data-column="qty"]')].map((cell) => cell.textContent))
      .toEqual(["1,470", "0.5882", "735", "0.2941"]);
  });
  it("shows and sorts signed closing fill differences after an older fill is enriched", async () => {
    const { props, stores } = mkProps();
    stores.exec.apply({ kind: "snapshot", topic: "exec.status", payload: status(true) });
    const fill = { venue: "alpaca-paper", symbol: "US.AAPL", qty: 1, side: "SELL" as const, price: 10 };
    const cover = { ...fill, orderId: "cover", tsMs: 2, side: "COVER" as const };
    stores.fills.ingest([
      { ...fill, orderId: "loss", tsMs: 1, entryPrice: 11 },
      cover,
      { ...fill, orderId: "flat", tsMs: 3, entryPrice: 10 },
      { ...fill, orderId: "legacy", tsMs: 4 },
    ]);
    wrap(props);
    fireEvent.click(screen.getByRole("button", { name: "Fills" }));
    const table = screen.getByTestId("fills-table");
    const cells = () => [...table.querySelectorAll('tbody [data-column="diff"]')];
    expect(cells().map((cell) => cell.textContent)).toEqual(["—", "0.00", "—", "−1.00"]);
    await act(async () => { stores.fills.ingest([{ ...cover, entryPrice: 10.15 }]); });
    fireEvent.click(screen.getByRole("columnheader", { name: /^Diff\b/ }));
    expect(cells().map((cell) => cell.textContent)).toEqual(["+0.1500", "0.00", "−1.00", "—"]);
    expect(cells()[0].getAttribute("title")).toBe("Average entry price: 10.15");
  });

  it("shows verified protection warnings once in the selected Account across tabs", () => {
    const { props, stores, linkGroups } = mkProps();
    const st = status(false, "alpaca-paper", "alpaca-live");
    st.venues[0].protectionWarnings = [{ symbol:"US.AAPL", qty:2, reason:"Protection interrupted", state:"open" }];
    st.venues[1].protectionWarnings = [{ symbol:"US.MSFT", qty:1, reason:"Protection canceled", state:"open" }];
    stores.exec.apply({kind:"snapshot",topic:"exec.status",payload:st});
    wrap(props);
    expect(screen.getAllByTestId("account-protection-warning")).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toContain("AAPL · 2 shares open");
    fireEvent.click(screen.getByText("Trade History"));
    expect(screen.getByRole("alert").textContent).toContain("Protection interrupted");
    act(() => linkGroups.focusVenue("green", "alpaca-live"));
    expect(screen.getByRole("alert").textContent).toContain("MSFT · 1 shares open");
    act(() => stores.exec.apply({kind:"delta",topic:"exec.status",payload:status(false,"alpaca-paper","alpaca-live")}));
    expect(screen.queryByTestId("account-protection-warning")).toBeNull();
  });

  it("keeps failed verification and unavailable position counts visibly unknown", () => {
    const { props, stores } = mkProps();
    const st = status(false);
    st.venues[0].positionDataReady = false;
    st.venues[0].protectionWarnings = [{ symbol:"US.AAPL", qty:3, reason:"Protection interrupted", state:"unverified" }];
    stores.exec.apply({kind:"snapshot",topic:"exec.status",payload:st});
    wrap(props);
    expect(screen.getByText("Positions (?)")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Position unverified; retrying automatically");
    expect(screen.getByRole("alert").textContent).not.toContain("3 shares open");
    expect(screen.queryByRole("button", {name:/refresh/i})).toBeNull();
  });
  // --- ported from AccountBarPanel.test.tsx ---
  it("shows — for equity before any account snapshot arrives", () => {
    const { props } = mkProps();
    wrap(props);
    expect(screen.getByTestId("acct-equity").textContent).toBe("—");
    expect(screen.getByTestId("acct-cash").textContent).toBe("—");
  });
  // --- new: venue dropdown scopes stats/positions (Task 10) ---
  it("scopes stats to the selected venue", () => {
    const { props, stores, linkGroups } = mkProps("green");
    act(() => {
      stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(false, "alpaca-paper", "alpaca-live") });
      stores.exec.apply({ kind: "snapshot", topic: "exec.account" as never, key: "alpaca-paper", payload: acct("alpaca-paper", { equity: 99 }) });
      stores.exec.apply({ kind: "delta", topic: "exec.account" as never, key: "alpaca-live", payload: acct("alpaca-live", { equity: 12, availableCash: 22 }) });
      linkGroups.focusVenue("green", "alpaca-live");
    });
    wrap(props);
    expect(screen.getByTestId("acct-equity").textContent).toContain("12.00");
    expect(screen.getByTestId("acct-cash").textContent).toContain("22.00");
    fireEvent.change(screen.getByTestId("acct-venue"), { target: { value: "alpaca-paper" } });
    expect(screen.getByTestId("acct-equity").textContent).toContain("99.00");
    expect(screen.getByTestId("acct-cash").textContent).toContain("50.00");
  });

  // --- new: Equity/BP freeze while a position is open (Task 6) ---
  describe("freezes Equity/BP while a position is open", () => {
    it("keeps updating Equity/BP live while flat (baseline)", () => {
      const { props, stores, linkGroups } = mkProps("green");
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(false, "alpaca-paper") });
        linkGroups.focusVenue("green", "alpaca-paper");
      });
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.account" as never, key: "alpaca-paper", payload: acct("alpaca-paper", { equity: 100, buyingPower: 400 }) });
      });
      expect(screen.getByTestId("acct-equity").textContent).toContain("100.00");
      expect(screen.getByTestId("acct-bp").textContent).toContain("400.00");

      act(() => {
        stores.exec.apply({ kind: "delta", topic: "exec.account" as never, key: "alpaca-paper", payload: acct("alpaca-paper", { equity: 120, buyingPower: 450, availableCash: 125 }) });
      });
      expect(screen.getByTestId("acct-equity").textContent).toContain("120.00");
      expect(screen.getByTestId("acct-cash").textContent).toContain("125.00");
      expect(screen.getByTestId("acct-bp").textContent).toContain("450.00");
    });

    it("freezes Equity/BP at the last flat snapshot once a position opens, while Day P&L keeps updating", () => {
      const { props, stores, linkGroups } = mkProps("green");
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(false, "alpaca-paper") });
        linkGroups.focusVenue("green", "alpaca-paper");
      });
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.account" as never, key: "alpaca-paper", payload: acct("alpaca-paper", { equity: 100, buyingPower: 400, availableCash: 100, dayPnl: 0 }) });
      });
      expect(screen.getByTestId("acct-equity").textContent).toContain("100.00");
      expect(screen.getByTestId("acct-cash").textContent).toContain("100.00");

      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [pos({ venue: "alpaca-paper", symbol: "US.AAPL", qty: 300 })] });
        stores.exec.apply({ kind: "delta", topic: "exec.account" as never, key: "alpaca-paper", payload: acct("alpaca-paper", { equity: 250, buyingPower: 900, availableCash: 120, dayPnl: 55 }) });
      });
      // Equity/BP stay pinned to the pre-open (last-flat) snapshot...
      expect(screen.getByTestId("acct-equity").textContent).toContain("100.00");
      expect(screen.getByTestId("acct-bp").textContent).toContain("400.00");
      expect(screen.getByTestId("acct-cash").textContent).toContain("120.00");
      // ...but Day P&L is not frozen — it tracks the new snapshot.
      expect(screen.getByTestId("acct-daypnl").textContent).toContain("55.00");
    });

    it("resumes live Equity/BP updates once the position goes back to flat", () => {
      const { props, stores, linkGroups } = mkProps("green");
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(false, "alpaca-paper") });
        linkGroups.focusVenue("green", "alpaca-paper");
      });
      wrap(props);
      act(() => {
        // Flat snapshot must land as its own render — this is what seeds the
        // held ref — before the position-open + new-equity batch below.
        stores.exec.apply({ kind: "snapshot", topic: "exec.account" as never, key: "alpaca-paper", payload: acct("alpaca-paper", { equity: 100, buyingPower: 400 }) });
      });
      expect(screen.getByTestId("acct-equity").textContent).toContain("100.00");

      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [pos({ venue: "alpaca-paper", symbol: "US.AAPL", qty: 300 })] });
        stores.exec.apply({ kind: "delta", topic: "exec.account" as never, key: "alpaca-paper", payload: acct("alpaca-paper", { equity: 250, buyingPower: 900 }) });
      });
      expect(screen.getByTestId("acct-equity").textContent).toContain("100.00"); // still frozen while open

      act(() => {
        // Position closes: qty back to 0 (also covers "row removed" — the
        // panel's own filter drops qty===0 rows from the open-position check).
        stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [pos({ venue: "alpaca-paper", symbol: "US.AAPL", qty: 0 })] });
        stores.exec.apply({ kind: "delta", topic: "exec.account" as never, key: "alpaca-paper", payload: acct("alpaca-paper", { equity: 260, buyingPower: 950 }) });
      });
      expect(screen.getByTestId("acct-equity").textContent).toContain("260.00");
      expect(screen.getByTestId("acct-bp").textContent).toContain("950.00");
    });

    it("does not leak a held value across venues when the venue selector changes", () => {
      const { props, stores, linkGroups } = mkProps("green");
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(false, "alpaca-paper", "alpaca-live") });
        linkGroups.focusVenue("green", "alpaca-paper");
      });
      wrap(props);
      act(() => {
        // Venue A (alpaca-paper): flat snapshot lands first, as its own render,
        // so the held ref actually captures 100/400 before the position opens.
        stores.exec.apply({ kind: "snapshot", topic: "exec.account" as never, key: "alpaca-paper", payload: acct("alpaca-paper", { equity: 100, buyingPower: 400 }) });
      });
      act(() => {
        // Position opens, then a new account update arrives that must freeze
        // at the held (100/400) pair captured above.
        stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [pos({ venue: "alpaca-paper", symbol: "US.AAPL", qty: 300 })] });
        stores.exec.apply({ kind: "delta", topic: "exec.account" as never, key: "alpaca-paper", payload: acct("alpaca-paper", { equity: 999, buyingPower: 999, availableCash: 120 }) });
        // Venue B (alpaca-live): flat, its own distinct live value — no position seeded for it.
        stores.exec.apply({ kind: "snapshot", topic: "exec.account" as never, key: "alpaca-live", payload: acct("alpaca-live", { equity: 55, buyingPower: 66 }) });
      });
      expect(screen.getByTestId("acct-equity").textContent).toContain("100.00"); // venue A frozen at its held value
      expect(screen.getByTestId("acct-cash").textContent).toContain("120.00"); // cash stays live while open

      fireEvent.change(screen.getByTestId("acct-venue"), { target: { value: "alpaca-live" } });
      // Venue B is flat and must show its own live value, not venue A's held 100/400.
      expect(screen.getByTestId("acct-equity").textContent).toContain("55.00");
      expect(screen.getByTestId("acct-bp").textContent).toContain("66.00");

      fireEvent.change(screen.getByTestId("acct-venue"), { target: { value: "alpaca-paper" } });
      // Switching back to venue A: still open, still shows the held value (not venue B's).
      expect(screen.getByTestId("acct-equity").textContent).toContain("100.00");
      expect(screen.getByTestId("acct-bp").textContent).toContain("400.00");
    });
  });

  it("filters positions to the selected venue and drops NET rows", () => {
    const { props, stores, linkGroups } = mkProps("green");
    act(() => {
      stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(false, "alpaca-paper", "alpaca-live") });
      stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [
        pos({ venue: "alpaca-paper", symbol: "US.AAPL" }),
        pos({ venue: "alpaca-live", symbol: "US.MSFT" }),
        pos({ venue: null, symbol: "US.AAPL" }), // NET aggregate
      ] });
      linkGroups.focusVenue("green", "alpaca-paper");
    });
    wrap(props);
    expect(screen.queryByTestId("pos-net")).toBeNull();
    expect(screen.getByText("AAPL")).toBeTruthy();
    expect(screen.queryByText("MSFT")).toBeNull();
  });

  it("renders Opened after unrealized P&L", () => {
    const { props, stores, linkGroups } = mkProps("green");
    act(() => {
      stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(false, "alpaca-paper") });
      stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [
        pos({ openedMs: Date.parse("2026-08-15T13:31:42Z") }),
        pos({ symbol: "US.MSFT", openedMs: 0 }),
      ] });
      linkGroups.focusVenue("green", "alpaca-paper");
    });
    wrap(props);
    expect(screen.getByTestId("positions-resize-openedMs").parentElement?.textContent).toContain("Opened");
    expect(screen.getByTestId("positions-resize-openedMs").parentElement?.textContent).not.toContain("Opened Date Time");
    const row = screen.getByTestId("pos-row-alpaca-paper-US.AAPL");
    expect(Array.from(row.querySelectorAll("[data-column]")).map((cell) => cell.getAttribute("data-column"))).toEqual([
      "symbol", "qty", "avgPrice", "entryValue", "unrealizedPnl", "openedMs", "flatten",
    ]);
    expect(row.querySelector('[data-column="openedMs"]')?.textContent).toBe("08/15 09:31:42");
    expect(screen.getByTestId("pos-row-alpaca-paper-US.MSFT").querySelector('[data-column="openedMs"]')?.textContent).toBe("—");
  });

  it("drops flat (0-qty) positions from the table and its count", () => {
    const { props, stores, linkGroups } = mkProps("green");
    act(() => {
      stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(false, "alpaca-paper") });
      stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [
        pos({ venue: "alpaca-paper", symbol: "US.AAPL" }),
        pos({ venue: "alpaca-paper", symbol: "US.MSFT", qty: 0 }),
      ] });
      linkGroups.focusVenue("green", "alpaca-paper");
    });
    wrap(props);
    expect(screen.getByText("AAPL")).toBeTruthy();
    expect(screen.queryByText("MSFT")).toBeNull();
    expect(screen.getByText("Positions (1)")).toBeTruthy();
  });

  it("selects positions on click and focuses their full symbol on double-click", () => {
    const { props, stores, focus, linkGroups } = mkProps("blue");
    act(() => {
      stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(false) });
      linkGroups.focusVenue("blue", "alpaca-paper");
    });
    wrap(props);
    act(() => stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [pos({ symbol: "US.AAPL" }), pos({ symbol: "US.MSFT" })] }));
    const aapl = screen.getByTestId("pos-row-alpaca-paper-US.AAPL");
    fireEvent.click(aapl);
    expect(aapl.getAttribute("aria-selected")).toBe("true");
    expect(focus).not.toHaveBeenCalled();
    fireEvent.doubleClick(screen.getByTestId("pos-row-alpaca-paper-US.MSFT"));
    expect(focus).toHaveBeenCalledWith("blue", "US.MSFT");
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("uses the live group prop instead of frozen config group", () => {
    const { props, stores, focus, linkGroups } = mkProps("green", "blue");
    act(() => {
      stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(false) });
      linkGroups.focusVenue("blue", "alpaca-paper");
    });
    wrap(props);
    act(() => stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [pos({})] }));
    fireEvent.doubleClick(screen.getByTestId("pos-row-alpaca-paper-US.AAPL"));
    expect(focus).toHaveBeenCalledWith("blue", "US.AAPL");
  });

  it("keeps an ungrouped panel unassigned", () => {
    const { props, stores, focus, linkGroups } = mkProps(null);
    act(() => {
      stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(false) });
      linkGroups.focusVenue("green", "alpaca-paper");
    });
    wrap(props);
    act(() => stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [pos({})] }));
    expect(screen.queryByTestId("pos-row-alpaca-paper-US.AAPL")).toBeNull();
    expect(screen.getByTestId("acct-venue").hasAttribute("disabled")).toBe(true);
    expect(focus).not.toHaveBeenCalled();
  });

  it("keeps a panel unassigned after its group is set to null", () => {
    const { props, stores, focus, linkGroups } = mkProps("blue", null);
    act(() => {
      stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(false) });
      linkGroups.focusVenue("green", "alpaca-paper");
    });
    wrap(props);
    act(() => stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [pos({})] }));
    expect(screen.queryByTestId("pos-row-alpaca-paper-US.AAPL")).toBeNull();
    expect(screen.getByTestId("acct-venue").hasAttribute("disabled")).toBe(true);
    expect(focus).not.toHaveBeenCalled();
  });

  // --- ported from PositionsPanel.test.tsx ---
  it("flatten on a long row submits a SELL for the full qty (priced from the quote)", () => {
    const { props, stores, sent, focus } = mkProps();
    wrap(props);
    act(() => {
      stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
      stores.quote.apply({ kind: "snapshot", topic: "md.quote" as never, payload: { symbol: "US.AAPL", bid: 3.5, ask: 3.51, last: 3.5, ts: "" } });
      stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [pos({ qty: 300 })] });
    });
    fireEvent.click(screen.getByTestId("flatten-alpaca-paper-US.AAPL"));
    const submit = sent.find((s) => s.name === "SubmitOrder");
    const args = submit?.args as SubmitOrderArgs;
    expect(args.side).toBe("SELL");
    expect(args.qty).toBe(300);
    expect(args.venue).toBe("alpaca-paper");
    expect(focus).not.toHaveBeenCalled();
  });
  it("annotates Flatten with master's armed state but keeps it clickable when disarmed", () => {
    const { props, stores, sent } = mkProps();
    wrap(props);
    act(() => {
      stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: {
        masterArmed: false, global: { maxDayLoss: 0, maxSymbolPositionValue: 0, maxSymbolPositionShares: 0 },
        venues: [{ venue: "alpaca-paper", broker: "alpaca", connected: true, reconcilePending: false, positionDataReady: true, flattenPending: false, note: "", lastReconcileMs: null, gate: { maxOrderValue: 0, maxPositionValue: 0, maxPositionShares: 0, maxOpenOrders: 0 } }],
      } });
      stores.quote.apply({ kind: "snapshot", topic: "md.quote" as never, payload: { symbol: "US.AAPL", bid: 3.5, ask: 3.51, last: 3.5, ts: "" } });
      stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [pos({ qty: 300 })] });
    });
    const btn = screen.getByTestId("flatten-alpaca-paper-US.AAPL") as HTMLButtonElement;
    expect(btn.getAttribute("data-armed")).toBe("false");
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    expect(sent.some((s) => s.name === "SubmitOrder")).toBe(true);
  });

  // --- new: sortable positions table (Task 16 sortColumns), default unrealizedPnl desc ---
  it("defaults to sorting positions by unrealized P&L descending", () => {
    const { props, stores } = mkProps();
    wrap(props);
    act(() => {
      stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
      stores.exec.apply({
        kind: "snapshot", topic: "exec.positions" as never,
        payload: [
          pos({ symbol: "US.AAPL", unrealizedPnl: 5 }),
          pos({ symbol: "US.MSFT", unrealizedPnl: 50 }),
          pos({ symbol: "US.TSLA", unrealizedPnl: -10 }),
        ],
      });
    });
    // Task 7: the panel now renders OrdersTable's (empty) table above the tab
    // body, adding its own header row — drop both header rows, not just one.
    const rows = screen.getAllByRole("row").slice(2);
    expect(rows[0].textContent).toContain("MSFT");
    expect(rows[1].textContent).toContain("AAPL");
    expect(rows[2].textContent).toContain("TSLA");
  });
  it("clicking the Qty column header sorts by qty and persists the sort via onConfigChange", () => {
    const { props, stores, configChanges } = mkProps();
    wrap(props);
    act(() => {
      stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
      stores.exec.apply({
        kind: "snapshot", topic: "exec.positions" as never,
        payload: [
          pos({ symbol: "US.AAPL", qty: 10, unrealizedPnl: 1 }),
          pos({ symbol: "US.MSFT", qty: 300, unrealizedPnl: 2 }),
        ],
      });
    });
    fireEvent.click(screen.getByTestId("positions-resize-qty").parentElement!);
    const rows = screen.getAllByRole("row").slice(2); // drop OrdersTable's + PositionsTable's header rows
    expect(rows[0].textContent).toContain("MSFT"); // desc by qty: 300 before 10
    // Task 7 renamed PositionsTable's persisted sort key to posSort (avoids
    // colliding with OrdersTable's ordersSort now that both live in one panel).
    expect(configChanges.at(-1)).toEqual({ posSort: { col: "qty", dir: "desc" } });
  });

  // --- Task 7: OrdersTable always visible, tab body (Positions/Trade History), resize handle ---
  describe("restructured layout (Task 7)", () => {
    const order = (o: Partial<Order> = {}): Order => ({
      venue: "alpaca-paper", id: "o1", symbol: "US.AAPL", side: "BUY", type: "LIMIT", tif: "DAY", session: "AUTO",
      qty: 100, limitPrice: 3.5, stopPrice: 0, status: "SUBMITTED", executedQty: 0, leavesQty: 100,
      avgFillPrice: 0, rejectReason: "", replacesId: "", createdMs: 1000, updatedMs: 1000, ...o,
    });
    const trade = (o: Partial<ClosedTradeRow> = {}): ClosedTradeRow => ({
      venue: "alpaca-paper", symbol: "US.MSFT", isLong: true, qty: 10,
      entryPrice: 100, exitPrice: 105, realized: 50, openMs: 1000, closeMs: 2000, seq: 1, ...o,
    });

    it("keeps Open Orders visible regardless of the active tab", () => {
      const { props, stores } = mkProps();
      wrap(props);
      act(() => {
        // Resolve the panel onto a real venue ("alpaca-paper", the sole venue
        // here) so OrdersTable/TradeHistoryTable's venue-scoping filter keeps
        // (rather than drops) the seeded rows below.
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: [order()] });
        stores.trades.apply({ kind: "snapshot", topic: "exec.trades" as never, payload: [trade()] });
      });
      expect(screen.getByText("Open Orders (1)")).toBeTruthy();
      fireEvent.click(screen.getByText("Trade History"));
      expect(screen.getByText("Open Orders (1)")).toBeTruthy();
      expect(screen.getByText(/MSFT/)).toBeTruthy(); // now on the Trade History tab
    });

    it("defaults to the Positions tab and swaps body content on tab click", () => {
      const { props, stores } = mkProps();
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [pos({ symbol: "US.AAPL" })] });
        stores.trades.apply({ kind: "snapshot", topic: "exec.trades" as never, payload: [trade({ symbol: "US.MSFT" })] });
      });
      expect(screen.getByTestId("flatten-alpaca-paper-US.AAPL")).toBeTruthy(); // PositionsTable content
      expect(screen.queryByText("MSFT")).toBeNull();

      fireEvent.click(screen.getByText("Trade History"));
      expect(screen.queryByTestId("flatten-alpaca-paper-US.AAPL")).toBeNull();
      expect(screen.getByText("MSFT")).toBeTruthy(); // TradeHistoryTable content

      fireEvent.click(screen.getByText(/^Positions/));
      expect(screen.getByTestId("flatten-alpaca-paper-US.AAPL")).toBeTruthy();
    });

    it("persists the active tab via onConfigChange and restores it on mount", () => {
      const { props, configChanges } = mkProps();
      wrap(props);
      fireEvent.click(screen.getByText("Trade History"));
      expect(configChanges.at(-1)).toEqual({ tab: "history" });

      const { props: props2 } = mkProps();
      props2.config.settings.tab = "history";
      wrap(props2);
      expect(screen.getAllByText("Trade History")[0]).toBeTruthy();
      // Positions body content (the "N open positions" strip) should be absent
      // since the history tab opened by default.
      expect(screen.queryByText(/open position/)).toBeNull();
    });

    it("clamps the resize handle drag at the lower bound (80px)", () => {
      const { props, configChanges } = mkProps();
      wrap(props);
      const handle = screen.getByTestId("orders-resize-handle");
      act(() => {
        fireEvent.mouseDown(handle, { clientY: 300 });
        fireEvent.mouseMove(window, { clientY: -5000 }); // drag far up — should clamp to 80
        fireEvent.mouseUp(window);
      });
      expect(configChanges.at(-1)).toEqual({ ordersHeight: 80 });
    });

    it("clamps the resize handle drag at the upper bound (height - 120)", () => {
      const { props, configChanges } = mkProps(); // props.height === 400 -> upper bound 280
      wrap(props);
      const handle = screen.getByTestId("orders-resize-handle");
      act(() => {
        fireEvent.mouseDown(handle, { clientY: 300 });
        fireEvent.mouseMove(window, { clientY: 5000 }); // drag far down — should clamp to height-120
        fireEvent.mouseUp(window);
      });
      expect(configChanges.at(-1)).toEqual({ ordersHeight: 280 });
    });

    it("does not leak mousemove/mouseup listeners after a drag completes", () => {
      const { props, configChanges } = mkProps();
      wrap(props);
      const handle = screen.getByTestId("orders-resize-handle");
      act(() => {
        fireEvent.mouseDown(handle, { clientY: 300 });
        fireEvent.mouseMove(window, { clientY: 350 });
        fireEvent.mouseUp(window);
      });
      const afterFirstDrag = configChanges.length;
      // A move/up dispatched with no active drag must not call onConfigChange again.
      act(() => {
        fireEvent.mouseMove(window, { clientY: 900 });
        fireEvent.mouseUp(window);
      });
      expect(configChanges.length).toBe(afterFirstDrag);
    });

    it("scopes OrdersTable rows to the selected venue", () => {
      const { props, stores, linkGroups } = mkProps("green");
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(false, "alpaca-paper", "alpaca-live") });
        stores.exec.apply({
          kind: "snapshot", topic: "exec.orders" as never,
          payload: [order({ id: "o1", venue: "alpaca-paper", symbol: "US.AAPL" }), order({ id: "o2", venue: "alpaca-live", symbol: "US.MSFT" })],
        });
        linkGroups.focusVenue("green", "alpaca-paper");
      });
      wrap(props);
      expect(screen.getByText("Open Orders (1)")).toBeTruthy();
      expect(screen.getByText("AAPL")).toBeTruthy();
      expect(screen.queryByText("MSFT")).toBeNull();
    });

    it("uses distinct persisted sort keys for Positions (posSort) and Orders (ordersSort)", () => {
      const { props, stores, configChanges } = mkProps();
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [pos({ symbol: "US.AAPL" })] });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: [order()] });
      });
      // toggleSort lands on "desc" the first time a different column is clicked.
      fireEvent.click(screen.getByTestId("open-orders-table").querySelector('th[data-column="symbol"]')!);
      expect(configChanges.at(-1)).toEqual({ ordersSort: { col: "symbol", dir: "desc" } });

      fireEvent.click(screen.getByTestId("positions-resize-qty").parentElement!);
      expect(configChanges.at(-1)).toEqual({ posSort: { col: "qty", dir: "desc" } });
    });
  });

  // --- ported from OpenOrdersPanel.test.tsx (Task 10; OpenOrdersPanel retired,
  // its table folded into AccountPanel's always-visible OrdersTable in Task 7).
  // Every test seeds exec.status with a venue before seeding orders — OrdersTable
  // filters stores.exec.orders() by the panel's resolved venue, and with no
  // exec.status seeded the panel resolves to no venue, so every order (including
  // optimistic ones, which carry the venue from their submit args) would be
  // filtered out.
  describe("orders section (ported from OpenOrdersPanel)", () => {
    const order = (id: string, o: Partial<Order> = {}): Order => ({
      venue: "alpaca-paper", id, symbol: "US.AAPL", side: "BUY", type: "LIMIT", tif: "DAY", session: "AUTO",
      qty: 10, limitPrice: 3.5, stopPrice: 0, status: "ACCEPTED", executedQty: 0, leavesQty: 10,
      avgFillPrice: 0, rejectReason: "", replacesId: "", createdMs: 1, updatedMs: 1, ...o,
    });
    const closed = (o: Partial<ClosedOrder> = {}): ClosedOrder => ({
      venue: "alpaca-paper", id: "closed-1", symbol: "US.AAPL", side: "BUY", type: "LIMIT", tif: "DAY", session: "AUTO",
      qty: 10, limitPrice: 3.5, stopPrice: 0, status: "CANCELED", executedQty: 0, leavesQty: 10,
      avgFillPrice: 0, rejectReason: "", replacesId: "", createdMs: 1, updatedMs: 1, ...o,
    });
    const statusReconciling = (): ExecStatus => ({
      masterArmed: true, global: { maxDayLoss: 0, maxSymbolPositionValue: 0, maxSymbolPositionShares: 0 },
      venues: [{ venue: "alpaca-paper", broker: "alpaca", connected: true, reconcilePending: true, positionDataReady: false, flattenPending: false, note: "", lastReconcileMs: null, gate: { maxOrderValue: 0, maxPositionValue: 0, maxPositionShares: 0, maxOpenOrders: 0 } }],
    });

    it("shows unresolved percentage sizing, eTape custody and its deadline", () => {
      const { props, stores } = mkProps();
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: [order("ET-stop", {
          side: "SELL", type: "STOP_LIMIT", qty: 0, leavesQty: 0, deferredPositionPct: 100,
          held: { phase: "WAITING", deadlineMs: Date.parse("2026-09-30T13:30:00Z") },
        })] });
      });
      wrap(props);
      const row = screen.getByTestId("open-orders-table").querySelector("tbody tr")!;
      expect(row.querySelector('[data-column="qty"]')?.textContent).toBe("100% position");
      expect(row.querySelector('[data-column="state"]')?.textContent).toContain("eTape-held · expires");
      expect(row.querySelector('[data-column="state"]')?.textContent).toContain("09:30:00 ET");
    });

    it("shows fixed-size LIT custody, phase, action state and deadline", () => {
      const { props, stores } = mkProps();
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: [order("ET-lit", {
          type: "LIMIT_IF_TOUCHED", qty: 10, leavesQty: 10, limitPrice: 3.3, stopPrice: 3.4,
          held: { phase: "WAITING", deadlineMs: Date.parse("2026-09-30T13:30:00Z") },
          action: { kind: "CANCEL", phase: "UNKNOWN" },
        })] });
      });
      wrap(props);
      const row = screen.getByTestId("open-orders-table").querySelector("tbody tr")!;
      const state = row.querySelector('[data-column="state"]')?.textContent ?? "";
      expect(state).toContain("eTape LIT · WAITING");
      expect(state).toContain("CANCEL UNKNOWN");
      expect(state).toContain("09:30:00 ET");
    });

    it("retains LIT custody, terminal phase, action and deadline in Closed Orders", () => {
      const { props, stores } = mkProps();
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.closedOrders" as never, payload: [closed({
          id: "ET-lit-history", type: "LIMIT_IF_TOUCHED", stopPrice: 3.4, limitPrice: 3.3,
          held: { phase: "CANCELED", deadlineMs: Date.parse("2026-09-30T13:30:00Z") },
          action: { kind: "CANCEL", phase: "CONFIRMED" },
        })] });
      });
      wrap(props);
      fireEvent.click(screen.getByTestId("closed-orders-tab"));
      const state = screen.getByTestId("closed-orders-table").querySelector('tbody [data-column="state"]')?.textContent ?? "";
      expect(state).toContain("eTape LIT · CANCELED");
      expect(state).toContain("CANCEL CONFIRMED");
      expect(state).toContain("expires");
      expect(state).toContain("ET");
    });

    it("formats sub-dollar instruction and average fill prices in both order tables, preserving placeholders", () => {
      const { props, stores } = mkProps();
      const orders = [
        order("penny", { type: "STOP_LIMIT", limitPrice: 0.1234, stopPrice: 0.12, executedQty: 1, avgFillPrice: 0.1205 }),
        order("dollar", { type: "STOP_LIMIT", limitPrice: 1, stopPrice: 1.25, executedQty: 1, avgFillPrice: 1 }),
        order("no-fill", { type: "MARKET", limitPrice: 999, stopPrice: 999 }),
        order("zero", { limitPrice: 0, executedQty: 1, avgFillPrice: 0 }),
      ];
      stores.exec.apply({ kind: "snapshot", topic: "exec.status", payload: status(true) });
      stores.exec.apply({ kind: "snapshot", topic: "exec.orders", payload: orders });
      stores.exec.apply({ kind: "snapshot", topic: "exec.closedOrders", payload: orders.map((o) => closed({ ...o, status: "CANCELED" })) });
      wrap(props);
      for (const tab of ["open", "closed"]) {
        fireEvent.click(screen.getByTestId(`${tab}-orders-tab`));
        const rows = [...screen.getByTestId(`${tab}-orders-table`).querySelectorAll("tbody tr")];
        const instruction = rows.map((tr) => ["price", "stopPrice"].map((col) => tr.querySelector(`[data-column="${col}"]`)?.textContent));
        expect(instruction).toEqual([["0.1234", "0.1200"], ["1.000", "1.250"], ["—", "—"], ["0.000", "—"]]);
        if (tab === "closed") expect(rows.map((tr) => tr.querySelector('[data-column="avgFillPrice"]')?.textContent)).toEqual(["0.1205", "1.000", "—", "0.000"]);
      }
    });

    it("merges limit prices under compact headers and sorts unused prices last in both tables", () => {
      const { props, stores, configChanges } = mkProps();
      const orders = [
        order("market", { type: "MARKET", limitPrice: 999, stopPrice: 999 }),
        order("limit-low", { limitPrice: 3 }), order("limit-high", { limitPrice: 12 }),
        order("stop-low", { type: "STOP", stopPrice: 3 }), order("stop-high", { type: "STOP", stopPrice: 12 }),
        order("stop-limit-low", { type: "STOP_LIMIT", stopPrice: 3, limitPrice: 4, qty: 10, leavesQty: 6, executedQty: 4 }),
        order("stop-limit-high", { type: "STOP_LIMIT", stopPrice: 12, limitPrice: 13 }),
      ];
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: orders });
        stores.exec.apply({ kind: "snapshot", topic: "exec.closedOrders" as never, payload: orders.map((o) => closed({ ...o, status: "CANCELED" })) });
      });
      for (const tab of ["open", "closed"] as const) {
        fireEvent.click(screen.getByTestId(`${tab}-orders-tab`));
        const table = screen.getByTestId(`${tab}-orders-table`);
        const cells = (column: string) => [...table.querySelectorAll(`tbody [data-column="${column}"]`)].map((cell) => cell.textContent);
        expect([...table.querySelectorAll("thead [data-column]")].map((cell) => cell.getAttribute("data-column"))).toEqual(tab === "open"
          ? ["createdMs", "symbol", "side", "qty", "price", "stopPrice", "type", "state", "actions"]
          : ["updatedMs", "symbol", "side", "qty", "executedQty", "price", "stopPrice", "type", "avgFillPrice", "state", "reason"]);
        expect([...table.querySelectorAll("thead th")].map((cell) => cell.textContent?.trim())).toEqual(tab === "open"
          ? ["TIME", "SYM", "SIDE", "QTY", "PRICE", "STOP", "TYPE", "STATE", ""]
          : ["TIME", "SYM", "SIDE", "QTY", "FILLED", "PRICE", "STOP", "TYPE", "AVG FILL", "STATE", "REASON"]);
        expect(table.querySelector("th")?.getAttribute("title")).toBe(tab === "open" ? "Submitted (US Eastern)" : "Closed (US Eastern)");
        expect(table.querySelector('th[data-column="stopPrice"]')?.getAttribute("title")).toBe("Stop trigger price");
        expect(table.querySelector('[data-column="stopLimitPrice"]')).toBeNull();
        const stopLimitRow = [...table.querySelectorAll("tbody tr")].find((row) => row.querySelector('[data-column="price"]')?.textContent === "4.000")!;
        expect(stopLimitRow.querySelector('[data-column="price"]')?.textContent).toBe("4.000");
        expect(stopLimitRow.querySelector('[data-column="stopPrice"]')?.textContent).toBe("3.000");
        expect(stopLimitRow.querySelector('[data-column="type"]')?.textContent).toBe("STPLMT");
        expect(stopLimitRow.querySelector('[data-column="qty"]')?.textContent).toBe(tab === "open" ? "6" : "10");
        for (const [column, descending] of [
          ["price", ["13.000", "12.000", "4.000", "3.000", "—", "—", "—"]],
          ["stopPrice", ["12.000", "12.000", "3.000", "3.000", "—", "—", "—"]],
        ] as const) {
          fireEvent.click(table.querySelector(`th[data-column="${column}"]`)!);
          expect(cells(column)).toEqual(descending);
          expect(configChanges.at(-1)).toEqual({ [tab === "open" ? "ordersSort" : "closedOrdersSort"]: { col: column, dir: "desc" } });
          fireEvent.click(table.querySelector(`th[data-column="${column}"]`)!);
          expect(cells(column)).toEqual([...descending.filter((value) => value !== "—").reverse(), ...descending.filter((value) => value === "—")]);
        }
        fireEvent.click(table.querySelector('th[data-column="type"]')!);
        expect(cells("type")).toEqual(["STPLMT", "STPLMT", "STP", "STP", "MKT", "LMT", "LMT"]);
      }
    });

    it.each(["asc", "desc"] as const)("restores the removed Stop Limit sort as PRICE %s in both tables", (dir) => {
      const { props, stores, configChanges } = mkProps();
      props.config.settings = { ordersSort: { col: "stopLimitPrice", dir }, closedOrdersSort: { col: "stopLimitPrice", dir } };
      const orders = [order("high", { type: "STOP_LIMIT", limitPrice: 12 }), order("market", { type: "MARKET" }), order("low", { limitPrice: 3 })];
      stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
      stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: orders });
      stores.exec.apply({ kind: "snapshot", topic: "exec.closedOrders" as never, payload: orders.map((o) => closed({ ...o, status: "CANCELED" })) });
      wrap(props);
      for (const tab of ["open", "closed"] as const) {
        fireEvent.click(screen.getByTestId(`${tab}-orders-tab`));
        const table = screen.getByTestId(`${tab}-orders-table`);
        const header = table.querySelector('th[data-column="price"]')!;
        expect(header.className).toContain("sort-active");
        expect([...table.querySelectorAll('tbody [data-column="price"]')].map((cell) => cell.textContent))
          .toEqual(dir === "asc" ? ["3.000", "12.000", "—"] : ["12.000", "3.000", "—"]);
        fireEvent.click(header);
        expect(configChanges.at(-1)).toEqual({ [tab === "open" ? "ordersSort" : "closedOrdersSort"]: { col: "price", dir: dir === "asc" ? "desc" : "asc" } });
      }
    });

    it("preserves surviving saved order widths and ignores the removed Stop Limit width", () => {
      const { props } = mkProps();
      props.width = 360;
      props.config.settings = {
        openOrdersColumnWidths: { price: 137, stopPrice: 114, stopLimitPrice: 999 },
        closedOrdersColumnWidths: { price: 153, stopPrice: 126, stopLimitPrice: 999 },
      };
      wrap(props);
      for (const [tab, price, stop] of [["open", "137", "114"], ["closed", "153", "126"]] as const) {
        fireEvent.click(screen.getByTestId(`${tab}-orders-tab`));
        expect(screen.getByTestId(`${tab}-orders-resize-price`).getAttribute("aria-valuenow")).toBe(price);
        expect(screen.getByTestId(`${tab}-orders-resize-stopPrice`).getAttribute("aria-valuenow")).toBe(stop);
        expect(screen.queryByTestId(`${tab}-orders-resize-stopLimitPrice`)).toBeNull();
        expect(Number.parseFloat(screen.getByTestId(`${tab}-orders-table`).style.minWidth)).toBeLessThan(999);
      }
    });

    it.each([
      ["2026-09-30T03:59:59.500Z", "09/29 23:59:59"],
      ["2026-01-01T04:59:59.500Z", "12/31 23:59:59"],
      ["2026-03-09T03:59:59.500Z", "03/08 23:59:59"],
      ["2026-11-02T04:59:59.500Z", "11/01 23:59:59"],
    ])("restores dates and widens saved columns across ET midnight at %s without order updates", async (iso, datedTime) => {
      vi.useFakeTimers();
      vi.setSystemTime(Date.parse(iso));
      const { props, stores } = mkProps();
      props.width = 490;
      props.config.settings = { openOrdersColumnWidths: { createdMs: 88 }, closedOrdersColumnWidths: { updatedMs: 88 } };
      stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
      stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: [order("today", { createdMs: Date.now() })] });
      stores.exec.apply({ kind: "snapshot", topic: "exec.closedOrders" as never, payload: [closed({ updatedMs: Date.now() })] });
      const view = wrap(props);
      try {
        const submitted = screen.getByTestId("open-orders-table").querySelector('tbody [data-column="createdMs"]')!;
        expect(submitted.textContent).toBe("23:59:59");
        expect(submitted.getAttribute("title")).toBe(datedTime);
        expect(screen.getByTestId("open-orders-resize-createdMs").getAttribute("aria-valuenow")).toBe("88");
        fireEvent.click(screen.getByTestId("closed-orders-tab"));
        expect(screen.getByTestId("closed-orders-table").querySelector('tbody [data-column="updatedMs"]')?.textContent).toBe("23:59:59");
        fireEvent.click(screen.getByTestId("open-orders-tab"));
        await act(async () => { await vi.advanceTimersByTimeAsync(500); });
        expect(screen.getByTestId("open-orders-table").querySelector('tbody [data-column="createdMs"]')?.textContent).toBe(datedTime);
        expect(screen.getByTestId("open-orders-resize-createdMs").getAttribute("aria-valuenow")).toBe("128");
        fireEvent.click(screen.getByTestId("closed-orders-tab"));
        expect(screen.getByTestId("closed-orders-table").querySelector('tbody [data-column="updatedMs"]')?.textContent).toBe(datedTime);
        expect(screen.getByTestId("closed-orders-resize-updatedMs").getAttribute("aria-valuenow")).toBe("128");
      } finally {
        view.unmount();
        expect(vi.getTimerCount()).toBe(0);
        vi.useRealTimers();
      }
    });

    it("shows an optimistic order as a Pending chip (bronze .chip-pending)", () => {
      const { props, stores } = mkProps();
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.addOptimistic({ args: { venue: "alpaca-paper", symbol: "US.AAPL", side: "BUY", type: "LIMIT", tif: "DAY", session: "AUTO", qty: 10, limitPrice: 3.5, stopPrice: 0 }, id: "ET9", createdMs: 100 });
      });
      const chip = screen.getByText("Pending");
      expect(chip.className).toContain("chip-pending");
      expect(chip.getAttribute("data-chip")).toBe("pending");
    });

    it("shows a working order as a Submitted/Accepted chip (green outline .chip-working)", () => {
      const { props, stores } = mkProps();
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: [order("ET1", { status: "ACCEPTED" }), order("ET2", { status: "SUBMITTED", createdMs: 2 })] });
      });
      const accepted = screen.getByText("Accepted");
      expect(accepted.className).toContain("chip-working");
      expect(accepted.getAttribute("data-chip")).toBe("working");
      const submitted = screen.getAllByText("Submitted").find((el) => el.getAttribute("data-chip") === "working");
      expect(submitted).toBeTruthy();
      expect(submitted!.className).toContain("chip-working");
    });

    it("shows a reject reason verbatim, a rejected chip, and no cancel button on a terminal row", () => {
      const { props, stores } = mkProps();
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.closedOrders" as never, payload: [closed({ id: "ET1", status: "REJECTED", rejectReason: "R78: market order in extended hours" })] });
      });
      fireEvent.click(screen.getByTestId("closed-orders-tab"));
      expect(screen.getByText(/R78: market order in extended hours/)).toBeTruthy();
      const chip = screen.getByText("Rejected");
      expect(chip.className).toContain("chip-rejected");
      expect(chip.getAttribute("data-chip")).toBe("rejected");
      expect(screen.queryByTestId("cancel-ET1")).toBeNull();
    });

    it("shows a terminal, non-rejected status as plain muted text (no chip)", () => {
      const { props, stores } = mkProps();
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.closedOrders" as never, payload: [closed({ id: "ET1", status: "CANCELED" })] });
      });
      fireEvent.click(screen.getByTestId("closed-orders-tab"));
      const canceled = screen.getByText("Canceled");
      expect(canceled.className).not.toContain("chip");
    });

    it("drops FILLED orders from the Open Orders table", () => {
      const { props, stores } = mkProps();
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: [order("ET1", { status: "FILLED" }), order("ET2", { status: "ACCEPTED" })] });
      });
      expect(screen.getByText("Open Orders (1)")).toBeTruthy();
      expect(screen.queryByText("Filled")).toBeNull();
    });
    it("edits a waiting candle trail before it has a chart price",async()=>{
      const {props,stores,sent}=mkProps();wrap(props);
      const config={...newTrailConfig(),mode:"CANDLE",timeframe:"1m"};
      act(()=>{stores.exec.apply({kind:"snapshot",topic:"exec.status",payload:status(true)});stores.exec.apply({kind:"snapshot",topic:"exec.orders",payload:[order("waiting-trail",{type:"TRAILING_STOP",side:"SELL",stopPrice:0,limitPrice:0,held:{phase:"WAITING",deadlineMs:9999999999999,trail:{config,watermark:0,stop:0,limit:0}}})]});});
      fireEvent.click(screen.getByRole("button",{name:"Edit trail"}));
      expect((screen.getByLabelText("Trail mode") as HTMLSelectElement).disabled).toBe(true);
      fireEvent.change(screen.getByLabelText("Trail timeframe"),{target:{value:"5m"}});
      fireEvent.click(screen.getByRole("button",{name:"Apply trail"}));
      await waitFor(()=>expect(sent).toContainEqual({name:"EditTrail",args:{venue:"alpaca-paper",orderId:"waiting-trail",expectedHeldPhase:"WAITING",expectedStop:0,config:{...config,timeframe:"5m"}}}));
    });
    it("shows a trail waiting reason and permits scoped Resume even before a stop line exists",async()=>{
      const {props,stores,sent}=mkProps();wrap(props);
      act(()=>{stores.exec.apply({kind:"snapshot",topic:"exec.status",payload:status(true)});stores.exec.apply({kind:"snapshot",topic:"exec.orders",payload:[order("trail",{type:"TRAILING_STOP",side:"SELL",stopPrice:0,limitPrice:0,held:{phase:"PAUSED",pausedReason:"eligible-print gap; resume manually",deadlineMs:9999999999999,trail:{config:{mode:"PRICE",value:.3,sessions:{pre:true,rth:true,post:true},pricing:"CUSHION",cushion:{value:0,unit:"$"},offset:{value:0,unit:"$"},buffer:{value:0,unit:"$"}},watermark:0,stop:0,limit:0}}})]});});
      expect(screen.getByText(/eligible-print gap; resume manually/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button",{name:"Resume trail"}));
      await waitFor(()=>expect(sent).toContainEqual({name:"ResumeHeldOrder",args:{venue:"alpaca-paper",orderId:"trail"}}));
    });

    it("cancel on a working row sends CancelOrder; Cancel All cancels every working order", () => {
      const { props, stores, sent } = mkProps();
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: [order("ET1"), order("ET2", { status: "SUBMITTED" }), order("ET3", { status: "FILLED" })] });
      });
      fireEvent.click(screen.getByTestId("cancel-ET1"));
      expect(sent.at(-1)).toEqual({ name: "CancelOrder", args: { venue: "alpaca-paper", orderId: "ET1" } });
      fireEvent.click(screen.getByTestId("cancel-all"));
      expect(sent.filter((s) => s.name === "CancelOrder").map((s) => (s.args as { orderId: string }).orderId).sort()).toEqual(["ET1", "ET1", "ET2"]);
    });

    it("shows the stream-gap reconcile badge, bronze, with the exact copy", () => {
      const { props, stores } = mkProps();
      wrap(props);
      act(() => stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: statusReconciling() }));
      const badge = screen.getByTestId("reconcile-badge");
      expect(badge.textContent).toBe("stream gap — reconciled, verify");
      expect(badge.className).toContain("chip-pending");
    });

    it("defaults to created-time descending with no sort-active header", () => {
      const { props, stores } = mkProps();
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: [
          order("ET1", { symbol: "US.AAPL", createdMs: 1 }),
          order("ET2", { symbol: "US.MSFT", createdMs: 3 }),
          order("ET3", { symbol: "US.TSLA", createdMs: 2 }),
        ] });
      });
      const symbols = [...screen.getByTestId("orders-table").querySelectorAll("tbody tr td:nth-child(2)")].map((td) => td.textContent);
      expect(symbols).toEqual(["MSFT", "TSLA", "AAPL"]); // createdMs desc: ET2(3), ET3(2), ET1(1)
      // PositionsTable's headers never carry a sort-active class (only OrdersTable
      // applies one), so this stays unscoped and unambiguous.
      expect(document.querySelectorAll("thead .sort-active").length).toBe(0);
    });

    it("clicking the Symbol header sorts by symbol and persists it via onConfigChange", () => {
      const { props, stores, configChanges } = mkProps();
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: [
          order("ET1", { symbol: "US.AAPL", createdMs: 1 }),
          order("ET2", { symbol: "US.MSFT", createdMs: 3 }),
          order("ET3", { symbol: "US.TSLA", createdMs: 2 }),
        ] });
      });
      // OrdersTable renders first in the DOM (above the tab body), so index 0 is
      // its "Symbol" header, not PositionsTable's.
      fireEvent.click(screen.getAllByRole("columnheader", { name: /Symbol/ })[0]);
      expect(configChanges.at(-1)).toEqual({ ordersSort: { col: "symbol", dir: "desc" } });
      const symbols = [...screen.getByTestId("orders-table").querySelectorAll("tbody tr td:nth-child(2)")].map((td) => td.textContent);
      expect(symbols).toEqual(["TSLA", "MSFT", "AAPL"]);
    });

    it("restores a persisted sort from settings", () => {
      const { props, stores } = mkProps();
      props.config.settings.ordersSort = { col: "symbol", dir: "asc" };
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: [
          order("ET1", { symbol: "US.AAPL", createdMs: 1 }),
          order("ET2", { symbol: "US.MSFT", createdMs: 3 }),
          order("ET3", { symbol: "US.TSLA", createdMs: 2 }),
        ] });
      });
      const symbols = [...screen.getByTestId("orders-table").querySelectorAll("tbody tr td:nth-child(2)")].map((td) => td.textContent);
      expect(symbols).toEqual(["AAPL", "MSFT", "TSLA"]);
      expect(screen.getAllByRole("columnheader", { name: /Symbol/ })[0].className).toContain("sort-active");
    });

    it("keeps only canonical working statuses open and puts every terminal status in Closed", () => {
      const { props, stores } = mkProps();
      wrap(props);
      const working = ["SUBMITTED", "ACCEPTED", "PARTIALLY_FILLED"] as const;
      const terminal = ["FILLED", "CANCELED", "REJECTED", "EXPIRED", "BLOCKED", "REPLACED"] as const;
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: [...working, ...terminal].map((state) => order(state, { status: state, symbol: `US.${state}` })) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.closedOrders" as never, payload: terminal.map((state) => closed({ id: `closed-${state}`, status: state, symbol: `US.${state}` })) });
      });
      expect(screen.getByTestId("open-orders-tab").textContent).toBe("Open Orders (3)");
      expect(screen.getByTestId("open-orders-table").querySelectorAll("tbody tr")).toHaveLength(3);
      fireEvent.click(screen.getByTestId("closed-orders-tab"));
      expect(screen.getByTestId("closed-orders-tab").textContent).toBe("Closed Orders (6)");
      expect(screen.getByTestId("closed-orders-table").querySelectorAll("tbody tr")).toHaveLength(6);
    });

    it("keeps a protective exit open until the broker confirms its cancellation", () => {
      const { props, stores } = mkProps();
      const stop = order("ET-stop", {
        side: "SELL", type: "STOP_LIMIT", stopPrice: 3.6, riskEntryId: "ET-entry",
        held: { phase: "CANCEL_REQUESTED", deadlineMs: 60_000, cancelRequested: true },
      });
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status", payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders", payload: [stop] });
      });
      expect(screen.getByTestId("open-orders-tab").textContent).toBe("Open Orders (1)");
      expect(screen.getByTestId("closed-orders-tab").textContent).toBe("Closed Orders (0)");
      act(() => {
        stores.exec.apply({ kind: "delta", topic: "exec.orders", payload: { ...stop, status: "CANCELED", updatedMs: 2 } });
        stores.exec.apply({ kind: "delta", topic: "exec.closedOrders", payload: closed({ ...stop, status: "CANCELED", updatedMs: 2 }) });
      });
      expect(screen.getByTestId("open-orders-tab").textContent).toBe("Open Orders (0)");
      expect(screen.getByTestId("closed-orders-tab").textContent).toBe("Closed Orders (1)");
    });

    it("keeps the selected upper tab while a working order becomes terminal", () => {
      const { props, stores } = mkProps();
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: [order("ET1")] });
        stores.exec.apply({ kind: "snapshot", topic: "exec.closedOrders" as never, payload: [] });
      });
      fireEvent.click(screen.getByTestId("closed-orders-tab"));
      act(() => {
        stores.exec.apply({ kind: "delta", topic: "exec.orders" as never, payload: order("ET1", { status: "CANCELED", updatedMs: 2 }) });
        stores.exec.apply({ kind: "delta", topic: "exec.closedOrders" as never, payload: closed({ id: "ET1", status: "CANCELED", updatedMs: 2 }) });
      });
      expect(screen.queryByTestId("open-orders-table")).toBeNull();
      expect(screen.getByTestId("closed-orders-tab").textContent).toBe("Closed Orders (1)");
      expect(screen.getByTestId("closed-orders-table").querySelectorAll("tbody tr")).toHaveLength(1);
    });

    it("scopes both counts and rows by venue without switching the upper tab", () => {
      const { props, stores, linkGroups } = mkProps("green");
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true, "alpaca-paper", "alpaca-live") });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: [
          order("paper-open", { venue: "alpaca-paper", symbol: "US.AAPL" }),
          order("live-open", { venue: "alpaca-live", symbol: "US.MSFT" }),
        ] });
        stores.exec.apply({ kind: "snapshot", topic: "exec.closedOrders" as never, payload: [
          closed({ id: "paper-closed", venue: "alpaca-paper", symbol: "US.AAPL" }),
          closed({ id: "live-closed", venue: "alpaca-live", symbol: "US.MSFT" }),
        ] });
        linkGroups.focusVenue("green", "alpaca-paper");
      });
      wrap(props);
      fireEvent.click(screen.getByTestId("closed-orders-tab"));
      expect(screen.getByTestId("closed-orders-tab").textContent).toBe("Closed Orders (1)");
      fireEvent.change(screen.getByTestId("acct-venue"), { target: { value: "alpaca-live" } });
      expect(screen.getByTestId("closed-orders-tab").textContent).toBe("Closed Orders (1)");
      expect(screen.getByTestId("closed-orders-table").textContent).toContain("MSFT");
      expect(screen.getByTestId("closed-orders-table").textContent).not.toContain("AAPL");
    });

    it("resets the upper tab to Open when the panel remounts", () => {
      const { props, stores } = mkProps();
      const first = wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.closedOrders" as never, payload: [closed()] });
      });
      fireEvent.click(screen.getByTestId("closed-orders-tab"));
      expect(screen.getByTestId("closed-orders-table")).toBeTruthy();
      first.unmount();
      wrap(props);
      expect(screen.getByTestId("open-orders-table")).toBeTruthy();
      expect(screen.queryByTestId("closed-orders-table")).toBeNull();
    });

    it("persists open and closed sorts separately and keeps the closed sort for new rows", () => {
      const { props, stores, configChanges } = mkProps();
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: [order("open")] });
        stores.exec.apply({ kind: "snapshot", topic: "exec.closedOrders" as never, payload: [
          closed({ id: "a", symbol: "US.AAPL", updatedMs: 1 }),
          closed({ id: "m", symbol: "US.MSFT", updatedMs: 2 }),
        ] });
      });
      fireEvent.click(screen.getAllByRole("columnheader", { name: /Symbol/ })[0]);
      expect(configChanges.at(-1)).toEqual({ ordersSort: { col: "symbol", dir: "desc" } });
      fireEvent.click(screen.getByTestId("closed-orders-tab"));
      fireEvent.click(screen.getAllByRole("columnheader", { name: /Symbol/ })[0]);
      expect(configChanges.at(-1)).toEqual({ closedOrdersSort: { col: "symbol", dir: "desc" } });
      act(() => stores.exec.apply({ kind: "delta", topic: "exec.closedOrders" as never, payload: closed({ id: "t", symbol: "US.TSLA", updatedMs: 3 }) }));
      const symbols = [...screen.getByTestId("closed-orders-table").querySelectorAll("tbody tr td:nth-child(2)")].map((td) => td.textContent);
      expect(symbols).toEqual(["TSLA", "MSFT", "AAPL"]);
    });

    it.each(["venue", "actions", "reason"])("falls back from an unavailable saved %s sort in both tables", (col) => {
      const { props, stores, linkGroups } = mkProps("green");
      props.config.settings = { ordersSort: { col, dir: "asc" }, closedOrdersSort: { col, dir: "asc" } };
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.orders" as never, payload: [
          order("a", { symbol: "US.AAPL", createdMs: 1 }), order("m", { symbol: "US.MSFT", createdMs: 2 }),
        ] });
        stores.exec.apply({ kind: "snapshot", topic: "exec.closedOrders" as never, payload: [
          closed({ id: "a", symbol: "US.AAPL", updatedMs: 1 }),
          closed({ id: "m", symbol: "US.MSFT", updatedMs: 2 }),
        ] });
        linkGroups.focusVenue("green", "alpaca-paper");
      });
      wrap(props);
      for (const tab of ["open", "closed"] as const) {
        fireEvent.click(screen.getByTestId(`${tab}-orders-tab`));
        const table = screen.getByTestId(`${tab}-orders-table`);
        expect(table.querySelector(".sort-active")).toBeNull();
        expect([...table.querySelectorAll('tbody [data-column="symbol"]')].map((td) => td.textContent)).toEqual(["MSFT", "AAPL"]);
      }
    });

    it("renders the closed columns, ET timestamp, instruction prices, reasons, and read-only state", () => {
      const { props, stores } = mkProps();
      props.width = 490;
      wrap(props);
      const reason = "R78: market order in extended hours with a long explanation";
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.closedOrders" as never, payload: [
          closed({ id: "market", type: "MARKET", updatedMs: Date.parse("2026-08-15T13:31:42Z"), rejectReason: reason }),
          closed({ id: "stop", type: "STOP", stopPrice: 2.5, status: "REJECTED", rejectReason: reason }),
          closed({ id: "stop-limit", type: "STOP_LIMIT", stopPrice: 2.5, limitPrice: 2.45,
            status: "FILLED", qty: 1470.588235293, executedQty: 1470.588235293, avgFillPrice: 2.123 }),
        ] });
      });
      fireEvent.click(screen.getByTestId("closed-orders-tab"));
      const table = screen.getByTestId("closed-orders-table");
      expect(table.querySelector('[data-column="venue"]')).toBeNull();
      expect(Number.parseFloat(table.style.minWidth)).toBeGreaterThan(props.width);
      expect((table.querySelector("th") as HTMLElement).style.position).toBe("sticky");
      expect(table.textContent).toContain("08/15 09:31:42");
      expect(table.textContent).toContain("MKT");
      const stopLimitRow = [...table.querySelectorAll("tbody tr")].find((row) => row.querySelector('[data-column="type"]')?.textContent === "STPLMT")!;
      expect(stopLimitRow.querySelector('[data-column="stopPrice"]')?.textContent).toBe("2.500");
      expect(stopLimitRow.querySelector('[data-column="price"]')?.textContent).toBe("2.450");
      expect(stopLimitRow.querySelector('[data-column="qty"]')?.textContent).toBe("1,470.5882");
      expect(stopLimitRow.querySelector('[data-column="executedQty"]')?.textContent).toBe("1,470.5882");
      expect(table.textContent).toContain("2.123");
      expect(table.textContent).toContain("—");
      expect(screen.getAllByText("Rejected").some((el) => el.className.includes("chip-rejected"))).toBe(true);
      expect(screen.queryByTestId("cancel-market")).toBeNull();
      expect(screen.getAllByTitle(reason)).toHaveLength(2);
    });

    it("keeps closed headers visible with no empty-state row", () => {
      const { props, stores } = mkProps();
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.closedOrders" as never, payload: [] });
      });
      fireEvent.click(screen.getByTestId("closed-orders-tab"));
      expect(screen.getByTestId("closed-orders-table").querySelectorAll("thead th")).toHaveLength(11);
      expect(screen.getByTestId("closed-orders-table").querySelectorAll("tbody tr")).toHaveLength(0);
      expect(screen.getByTestId("closed-orders-tab").textContent).toBe("Closed Orders (0)");
    });
  });

  describe("live Unrl P&L from quote", () => {
    it("updates Unrl P&L from live quote bid, not stale exec snapshot", async () => {
      const { props, stores } = mkProps();
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [pos({ unrealizedPnl: 30 })] });
      });
      act(() => {
        stores.quote.apply({ kind: "delta", topic: "md.quote" as never, payload: { symbol: "US.AAPL", bid: 4.0, ask: 4.01, last: 3.95, ts: "t" } });
      });
      // Computed: (4.0 - 3.4) * 300 = 180.00
      await waitFor(() => {
        const row = screen.getByRole("row", { name: /AAPL/ });
        expect(row.querySelector('[data-column="unrealizedPnl"]')?.textContent).toBe("180.00");
      });
    });

    it("short position uses ask for mark price", async () => {
      const { props, stores } = mkProps();
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [pos({ qty: -300, avgPrice: 3.4, unrealizedPnl: 30 })] });
      });
      act(() => {
        stores.quote.apply({ kind: "delta", topic: "md.quote" as never, payload: { symbol: "US.AAPL", bid: 3.3, ask: 3.5, last: 3.45, ts: "t" } });
      });
      // Short: mark = ask = 3.5 → (3.5 - 3.4) * (-300) = -30.00
      await waitFor(() => {
        const row = screen.getByRole("row", { name: /AAPL/ });
        expect(row.querySelector('[data-column="unrealizedPnl"]')?.textContent).toBe("-30.00");
      });
    });

    it("falls back to last when side quote is zero", async () => {
      const { props, stores } = mkProps();
      wrap(props);
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(true) });
        stores.exec.apply({ kind: "snapshot", topic: "exec.positions" as never, payload: [pos({ unrealizedPnl: 42 })] });
      });
      act(() => {
        stores.quote.apply({ kind: "delta", topic: "md.quote" as never, payload: { symbol: "US.AAPL", bid: 0, ask: 0, last: 3.95, ts: "t" } });
      });
      // Fallback: last = 3.95 → (3.95 - 3.4) * 300 = 165.00
      await waitFor(() => {
        const row = screen.getByRole("row", { name: /AAPL/ });
        expect(row.querySelector('[data-column="unrealizedPnl"]')?.textContent).toBe("165.00");
      });
    });
  });

  describe("adjustable account columns", () => {
    it("exposes resize handles on every account table", () => {
      const { props } = mkProps();
      wrap(props);

      expect(screen.getByTestId("open-orders-resize-symbol")).toBeTruthy();
      expect(screen.getByTestId("positions-resize-symbol")).toBeTruthy();

      fireEvent.click(screen.getByTestId("closed-orders-tab"));
      expect(screen.getByTestId("closed-orders-resize-symbol")).toBeTruthy();

      fireEvent.click(screen.getByText("Trade History"));
      expect(screen.getByTestId("trades-resize-symbol")).toBeTruthy();

      fireEvent.click(screen.getByText("Fills"));
      expect(screen.getByTestId("fills-resize-symbol")).toBeTruthy();
    });
  });

  describe("Export trades (Task 7 wiring)", () => {
    beforeEach(() => {
      (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = vi.fn(() => "blob:mock");
      (URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = vi.fn();
    });

    it("opens the Export popover from the Trade History tab row and downloads for the panel's selected venue", async () => {
      const { props, stores, linkGroups } = mkProps("green");
      const calls: Array<{ name: string; args: unknown }> = [];
      props.commands.sendQuery = vi.fn(async (name: string, args: unknown) => {
        calls.push({ name, args });
        return { csv: "datetime,symbol,action,price,shares,fees,externalId\n2026-07-10T09:31:05,NVDA,BUY,120.5,100,0,etape:alpaca-paper:1\n", count: 1 };
      });
      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
      act(() => {
        stores.exec.apply({ kind: "snapshot", topic: "exec.status" as never, payload: status(false, "alpaca-paper") });
        linkGroups.focusVenue("green", "alpaca-paper");
      });
      wrap(props);
      fireEvent.click(screen.getByText("Trade History")); // Export lives in the Trade History tab row

      expect(screen.queryByTestId("export-download")).toBeNull(); // popover closed by default
      fireEvent.click(screen.getByTestId("acct-export"));
      expect(screen.getByTestId("export-download")).toBeTruthy(); // popover opened

      fireEvent.click(screen.getByTestId("export-download"));
      await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
      expect(calls).toContainEqual({ name: "ExportFills", args: { venue: "alpaca-paper", preset: "all", from: "", to: "" } });
      clickSpy.mockRestore();
    });

    it("hides the Export button on the Positions tab and re-hides it after switching back from Trade History", () => {
      const { props } = mkProps();
      wrap(props);
      expect(screen.queryByTestId("acct-export")).toBeNull(); // default Positions tab — Export is gated to history

      fireEvent.click(screen.getByText("Trade History"));
      expect(screen.getByTestId("acct-export")).toBeTruthy(); // History tab shows Export

      fireEvent.click(screen.getByText(/^Positions/));
      expect(screen.queryByTestId("acct-export")).toBeNull(); // back on Positions — Export disappears again
    });
  });
});
