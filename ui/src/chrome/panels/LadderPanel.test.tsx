// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, cleanup, screen } from "@testing-library/react";
import { ThemeProvider } from "../ThemeProvider";
import { LadderPanel } from "./LadderPanel";
import { makeStores } from "../../data/registry";
import { Scheduler } from "../../render/Scheduler";
import { browserRaf, type Surface } from "../../render/surface";
import { LinkGroups, BroadcastChannelBus, type LinkGroup } from "../linkGroups";
import type { AckMsg, Order, PositionRow } from "../../wire/contract";

const paintedLadders = vi.hoisted(() => ({ states: [] as unknown[] }));
vi.mock("../../render/ladder/paintLadder", () => ({
  paintLadder: (_ctx: unknown, state: unknown) => {
    paintedLadders.states.push(state);
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  paintedLadders.states.length = 0;
  cleanup();
});

function renderLadder(settings: Record<string, unknown> = { symbol: "US.AAPL" }, height = 480, group: LinkGroup = "green") {
  const stores = makeStores();
  const scheduler = new Scheduler(browserRaf, () => {});
  let surface: Surface | undefined;
  const off = vi.fn();
  const onConfigChange = vi.fn();
  vi.spyOn(scheduler, "register").mockImplementation((s: Surface) => {
    surface = s;
    return off;
  });
  const linkGroups = new LinkGroups(new BroadcastChannelBus(), () => {});
  const config = { id: "t-ladder", panelId: "ladder", group, settings };
  const renderPanel = (panelHeight: number) => (
    <ThemeProvider>
      <LadderPanel config={config} stores={stores} scheduler={scheduler} width={300} height={panelHeight}
        linkGroups={linkGroups} commands={{ sendCommand: vi.fn(async (): Promise<AckMsg> => ({ kind: "ack", corrId: "c", status: "accepted" })), sendQuery: vi.fn(async () => []) }}
        onConfigChange={onConfigChange} />
    </ThemeProvider>
  );
  const utils = render(renderPanel(height));
  return { ...utils, stores, linkGroups, surface: () => surface!, off, onConfigChange,
    resize: (panelHeight: number) => utils.rerender(renderPanel(panelHeight)) };
}

function applyEntryBook(stores: ReturnType<typeof makeStores>): void {
  stores.book.apply({
    kind: "snapshot", topic: "md.book",
    payload: {
      symbol: "US.AAPL", bids: [{ price: 3.49, size: 300 }], asks: [{ price: 3.51, size: 400 }], ts: "t",
    },
  });
}

function position(overrides: Partial<PositionRow> = {}): PositionRow {
  return { venue: "alpaca-paper", symbol: "US.AAPL", qty: 100, avgPrice: 3.49, unrealizedPnl: 0, dayBasis: 0, openedMs: 0, ...overrides };
}

function publishPositions(stores: ReturnType<typeof makeStores>, rows: PositionRow[]): void {
  stores.exec.apply({ kind: "snapshot", topic: "exec.positions", payload: rows });
}

function applyDeepBook(stores: ReturnType<typeof makeStores>, symbol = "US.AAPL"): void {
  const bids = Array.from({ length: 60 }, (_, i) => ({ price: 3.49 - i * 0.01, size: 100 }));
  const asks = bids.map((row) => ({ ...row, price: 3.51 + (3.49 - row.price) }));
  stores.book.apply({
    kind: "snapshot", topic: "md.book",
    payload: { symbol, bids, asks, ts: "t" },
  });
}

function wheel(container: HTMLElement, deltaY: number): WheelEvent {
  const event = new WheelEvent("wheel", { deltaY, cancelable: true });
  container.querySelector("canvas")!.dispatchEvent(event);
  return event;
}

function lastPaintedOffset(): number {
  return (paintedLadders.states[paintedLadders.states.length - 1] as { rowOffset: number }).rowOffset;
}

describe("LadderPanel", () => {
  it("shows an honest unassigned state without mounting a data surface", () => {
    const { surface } = renderLadder({});
    expect(screen.getByTestId("ladder-empty-state").textContent).toContain("Type a symbol");
    expect(surface()).toBeUndefined();
  });

  it("persists the level setting as a patch from the header gear", () => {
    const { onConfigChange } = renderLadder({ symbol: "US.AAPL", levels: 35 });
    fireEvent.click(screen.getByLabelText("ladder settings"));
    fireEvent.change(screen.getByLabelText("depth levels"), { target: { value: "60" } });
    fireEvent.click(screen.getByRole("button", { name: "Ok" }));
    expect(onConfigChange).toHaveBeenCalledWith({ levels: 60 });
  }, 15_000); // The first 2D canvas setup can exceed five seconds on Windows CI.

  it("scrolls a deep book without allowing the page to scroll", () => {
    const { stores, surface, container } = renderLadder({ symbol: "US.AAPL", levels: 60 }, 256);
    applyDeepBook(stores);
    surface().paint();
    surface().isDirty();
    const event = wheel(container, 220);
    expect(event.defaultPrevented).toBe(true);
    expect(surface().isDirty()).toBe(true);
    surface().paint();
    expect(lastPaintedOffset()).toBeGreaterThan(0);
  });

  it("resets the painted row offset when switching symbols after a deep scroll", () => {
    const { stores, surface, linkGroups, container } = renderLadder({ symbol: "US.AAPL", levels: 60 }, 256);
    applyDeepBook(stores, "US.AAPL");
    surface().paint();
    wheel(container, 660);
    surface().paint();
    expect(lastPaintedOffset()).toBeGreaterThan(0);

    linkGroups.focus("green", "US.NVDA");
    applyDeepBook(stores, "US.NVDA");
    surface().paint();
    expect(lastPaintedOffset()).toBe(0);
  });

  it("clamps the painted row offset when reducing configured depth", () => {
    const { stores, surface, container } = renderLadder({ symbol: "US.AAPL", levels: 60 }, 256);
    applyDeepBook(stores);
    surface().paint();
    wheel(container, 660);
    surface().paint();
    expect(lastPaintedOffset()).toBeGreaterThan(0);

    fireEvent.click(screen.getByLabelText("ladder settings"));
    fireEvent.change(screen.getByLabelText("depth levels"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Ok" }));
    surface().paint();
    expect(lastPaintedOffset()).toBe(0);
  });

  it("clamps the painted row offset when enlarging the panel", () => {
    const { stores, surface, container, resize } = renderLadder({ symbol: "US.AAPL", levels: 60 }, 256);
    applyDeepBook(stores);
    surface().paint();
    wheel(container, 660);
    surface().paint();
    expect(lastPaintedOffset()).toBe(30);

    resize(36 + 40 * 22);
    surface().paint();
    expect(lastPaintedOffset()).toBe(20);
  });

  it("does not create a scroll range when the configured rows fit", () => {
    const { stores, surface, container } = renderLadder({ symbol: "US.AAPL" }, 256);
    const rows = Array.from({ length: 60 }, (_, i) => ({ price: 3.49 - i * 0.01, size: 100 }));
    stores.book.apply({
      kind: "snapshot", topic: "md.book",
      payload: { symbol: "US.AAPL", bids: rows, asks: [], ts: "t" },
    });
    surface().isDirty();
    const event = new WheelEvent("wheel", { deltaY: 220, cancelable: true });
    container.querySelector("canvas")!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(surface().isDirty()).toBe(false);
  });

  it("registers one surface and unregisters it on unmount", () => {
    const { surface, off, unmount } = renderLadder();
    expect(surface().id).toBe("ladder:t-ladder");
    unmount();
    expect(off).toHaveBeenCalledTimes(1);
  });

  it("is dirty after a book update and paints without throwing", () => {
    const { stores, surface } = renderLadder();
    surface().isDirty(); // baseline the rev cursors
    stores.book.apply({
      kind: "snapshot", topic: "md.book",
      payload: { symbol: "US.AAPL", bids: [{ price: 3.49, size: 300 }], asks: [{ price: 3.51, size: 400 }], ts: "t" },
    });
    expect(surface().isDirty()).toBe(true);
    expect(() => surface().paint()).not.toThrow();
  });

  it("publishes Estimated LULD state through the canvas accessible name", () => {
    const { stores, surface, container } = renderLadder();
    stores.book.apply({
      kind: "snapshot", topic: "md.book",
      payload: {
        symbol: "US.AAPL", bids: [{ price: 99, size: 10 }], asks: [{ price: 101, size: 20 }], ts: "t",
        estimatedLuld: { lower: 95, upper: 105, reference: 100, tier: "T1", state: "estimated", reason: "", registryAsOf: "2026-07-01" },
      },
    });
    surface().paint();
    expect(container.querySelector("canvas")?.getAttribute("aria-label")).toContain("values 95.000–105.000");
    expect(container.querySelector("canvas")?.getAttribute("aria-label")).toContain("tier T1");
    expect(container.querySelector("canvas")?.getAttribute("aria-label")).toContain("registry as of 2026-07-01");
  });

  it("publishes mixed-price LULD bounds without a latest trade", () => {
    const { stores, surface, container } = renderLadder();
    stores.book.apply({ kind: "snapshot", topic: "md.book", payload: {
      symbol: "US.AAPL", bids: [{ price: 0.9999, size: 10 }], asks: [{ price: 1, size: 20 }], ts: "t",
      estimatedLuld: { lower: 0.9998, upper: 1.25, reference: 1, tier: "T1", state: "estimated", reason: "", registryAsOf: "2026-07-01" },
    } });
    surface().paint();
    expect(container.querySelector("canvas")?.getAttribute("aria-label")).toContain("values 0.9998–1.250");
  });

  it("repaints and labels both held prices as the engine updates the order", () => {
    const { stores, surface, linkGroups } = renderLadder();
    linkGroups.focusVenue("green", "alpaca-paper");
    applyEntryBook(stores);
    const order: Order = {
      venue: "sim", id: "held", symbol: "US.AAPL", side: "BUY", type: "STOP_LIMIT", tif: "DAY", session: "EXTENDED",
      qty: 100, stopPrice: 3.49, limitPrice: 3.51, status: "SUBMITTED", executedQty: 0, leavesQty: 100,
      avgFillPrice: 0, rejectReason: "", replacesId: "", createdMs: 1, updatedMs: 1,
      held: { phase: "WAITING", deadlineMs: 2 },
    };
    const accessibleName = () => screen.getByRole("img").getAttribute("aria-label");
    surface().isDirty();
    stores.exec.apply({ kind: "snapshot", topic: "exec.orders", payload: [order] });
    expect(surface().isDirty()).toBe(true);
    surface().paint();
    expect(accessibleName()).toContain("Engine-Held Stop-Limit stop 3.490, planned limit 3.510");

    for (const [phase, label] of [
      ["PAUSED", "stop 3.490 (paused), planned limit 3.510 (paused)"],
      ["ARMED", "stop 3.490, planned limit 3.510"],
    ]) {
      stores.exec.apply({ kind: "delta", topic: "exec.orders", payload: { ...order, held: { phase, deadlineMs: 2 } } });
      expect(surface().isDirty()).toBe(true);
      surface().paint();
      expect(accessibleName()).toContain(label);
    }

    const child: Order = { ...order, status: "ACCEPTED", held: { phase: "WORKING", deadlineMs: 2, childClientId: order.id } };
    stores.exec.apply({ kind: "delta", topic: "exec.orders", payload: child });
    expect(surface().isDirty()).toBe(true);
    surface().paint();
    expect(accessibleName()).toBe("DOM ladder US.AAPL");
    expect(paintedLadders.states.at(-1)).toMatchObject({ orderMarks: new Map([[3.51, { working: true }]]) });
  });

  it("publishes the selected venue's Average-Entry Row state and accessible name", () => {
    const { stores, surface, linkGroups, container } = renderLadder();
    linkGroups.focusVenue("green", "alpaca-paper");
    applyEntryBook(stores);
    publishPositions(stores, [position()]);

    surface().paint();
    const state = paintedLadders.states.at(-1) as { averageEntryPrice: number | null; averageEntryRowVisible: boolean };
    expect(state.averageEntryPrice).toBe(3.49);
    expect(state.averageEntryRowVisible).toBe(true);
    expect(container.querySelector("canvas")?.getAttribute("aria-label")).toContain("Average-Entry Row visible");
  });

  it("ignores an unrelated venue and a pinned panel", () => {
    const grouped = renderLadder();
    grouped.linkGroups.focusVenue("green", "alpaca-paper");
    applyEntryBook(grouped.stores);
    publishPositions(grouped.stores, [position({ venue: "tradezero" })]);
    grouped.surface().paint();
    expect((paintedLadders.states.at(-1) as { averageEntryPrice: number | null }).averageEntryPrice).toBeNull();
    expect(grouped.container.querySelector("canvas")?.getAttribute("aria-label")).not.toContain("Average-Entry Row");

    cleanup();
    paintedLadders.states.length = 0;
    const pinned = renderLadder({ symbol: "US.AAPL" }, 480, null);
    applyEntryBook(pinned.stores);
    publishPositions(pinned.stores, [position()]);
    pinned.surface().paint();
    expect((paintedLadders.states.at(-1) as { averageEntryPrice: number | null }).averageEntryPrice).toBeNull();
    expect(pinned.container.querySelector("canvas")?.getAttribute("aria-label")).not.toContain("Average-Entry Row");
  });

  it("removes the cue after flattening or switching the Link Group venue", () => {
    const { stores, surface, linkGroups, container } = renderLadder();
    linkGroups.focusVenue("green", "alpaca-paper");
    applyEntryBook(stores);
    publishPositions(stores, [position({ qty: -10, avgPrice: 3.51 })]);
    surface().paint();
    expect((paintedLadders.states.at(-1) as { averageEntryPrice: number | null }).averageEntryPrice).toBe(3.51);
    expect(container.querySelector("canvas")?.getAttribute("aria-label")).toContain("Average-Entry Row visible");

    publishPositions(stores, [position({ qty: 0, avgPrice: 3.51 })]);
    surface().paint();
    expect((paintedLadders.states.at(-1) as { averageEntryPrice: number | null }).averageEntryPrice).toBeNull();
    expect(container.querySelector("canvas")?.getAttribute("aria-label")).not.toContain("Average-Entry Row");

    publishPositions(stores, [position({ venue: "tradezero", qty: 10, avgPrice: 3.49 })]);
    linkGroups.focusVenue("green", "tradezero");
    surface().paint();
    expect((paintedLadders.states.at(-1) as { averageEntryPrice: number | null }).averageEntryPrice).toBe(3.49);

    linkGroups.focusVenue("green", "alpaca-paper");
    surface().paint();
    expect((paintedLadders.states.at(-1) as { averageEntryPrice: number | null }).averageEntryPrice).toBeNull();
  });

  it("uses side-specific boundary rows and keeps the BBO spread state", () => {
    const { stores, surface } = renderLadder();
    stores.book.apply({
      kind: "snapshot", topic: "md.book",
      payload: {
        symbol: "US.AAPL", bids: [{ price: 99, size: 10 }], asks: [{ price: 101, size: 20 }], ts: "t",
        estimatedLuld: { lower: 95, upper: 105, reference: 100, tier: "T1", state: "estimated", reason: "", registryAsOf: "2026-07-01" },
      },
    });
    surface().paint();
    const state = paintedLadders.states.at(-1) as { bids: Array<{ kind?: string; price: number }>; asks: Array<{ kind?: string; price: number }>; spread: number };
    expect(state.spread).toBe(2);
    expect(state.bids.at(-1)).toMatchObject({ kind: "luld", price: 95 });
    expect(state.asks.at(-1)).toMatchObject({ kind: "luld", price: 105 });
  });

  it("qualifies frozen rows and removes them when the state warms", () => {
    const { stores, surface, container } = renderLadder();
    const payload = {
      symbol: "US.AAPL", bids: [{ price: 99, size: 10 }], asks: [{ price: 101, size: 20 }], ts: "t",
      estimatedLuld: { lower: 95, upper: 105, reference: 100, tier: "T1", state: "frozen", reason: "provider_status", registryAsOf: "2026-07-01" },
    };
    stores.book.apply({ kind: "snapshot", topic: "md.book", payload });
    surface().paint();
    const frozen = paintedLadders.states.at(-1) as { bids: Array<{ kind?: string; frozen?: boolean }> };
    expect(frozen.bids.at(-1)).toMatchObject({ kind: "luld", frozen: true });
    expect(container.querySelector("canvas")?.getAttribute("aria-label")).toContain("state frozen");

    stores.book.apply({ kind: "snapshot", topic: "md.book", payload: { ...payload, estimatedLuld: { ...payload.estimatedLuld, lower: 0, upper: 0, state: "warming", reason: "warming" } } });
    surface().paint();
    const warming = paintedLadders.states.at(-1) as { bids: Array<{ kind?: string }> };
    expect(warming.bids.some((row) => row.kind === "luld")).toBe(false);
    expect(container.querySelector("canvas")?.getAttribute("aria-label")).toContain("state warming");
  });

  it("paints the no-entitlement state for non-US symbols without throwing", () => {
    const { surface, linkGroups } = renderLadder();
    linkGroups.focus("green", "HK.00700");
    expect(surface().isDirty()).toBe(true);
    expect(() => surface().paint()).not.toThrow();
  });

  it("repaints when exec orders change (marks are display-only but live)", () => {
    const { stores, surface } = renderLadder();
    surface().isDirty();
    stores.exec.apply({ kind: "snapshot", topic: "exec.orders",
      payload: [{ symbol: "US.AAPL", price: 3.49, side: "Buy", qty: 100, status: "New" }] });
    expect(surface().isDirty()).toBe(true);
  });

  it("isDirty reacts only to its own pinned symbol's book/tape revisions, not another symbol's (the per-symbol scoping this migration exists to add)", () => {
    const { stores, surface } = renderLadder(); // pinned to US.AAPL via settings.symbol
    surface().isDirty(); // baseline the rev cursors

    // A different symbol's book delta must NOT dirty a panel pinned to US.AAPL —
    // this is the actual bug this task fixes (isDirty used to read a global rev).
    stores.book.apply({
      kind: "snapshot", topic: "md.book",
      payload: { symbol: "US.NVDA", bids: [{ price: 400, size: 10 }], asks: [{ price: 401, size: 10 }], ts: "t" },
    });
    expect(surface().isDirty()).toBe(false);

    // Nor must a different symbol's tape delta.
    stores.tape.apply({ kind: "delta", topic: "md.tape",
      payload: [{ symbol: "US.NVDA", price: 400.5, size: 50, direction: "BUY", ts: "t" }] });
    expect(surface().isDirty()).toBe(false);

    // The pinned symbol's own book delta must dirty it.
    stores.book.apply({
      kind: "snapshot", topic: "md.book",
      payload: { symbol: "US.AAPL", bids: [{ price: 3.49, size: 300 }], asks: [{ price: 3.51, size: 400 }], ts: "t" },
    });
    expect(surface().isDirty()).toBe(true);
    surface().isDirty(); // consume, re-baseline

    // The pinned symbol's own tape delta must also dirty it.
    stores.tape.apply({ kind: "delta", topic: "md.tape",
      payload: [{ symbol: "US.AAPL", price: 3.5, size: 100, direction: "SELL", ts: "t" }] });
    expect(surface().isDirty()).toBe(true);
  });

  // Regression guard for reseedForGroup's `tapeGen = stores.tape.generation(symbol)`
  // line (LadderPanel.tsx). Without it, tapeGen stays pinned to the OLD symbol's
  // generation after a group re-pick, so paint()'s reconnect-detection branch
  // (`if (tapeGen !== stores.tape.generation(symbol))`) misfires for the new
  // symbol on its very first live tick — re-seeding as if THAT tick were history
  // instead of flashing it as a live print. Distinguishing observable: the
  // reconnect branch's own `seedLast()` call consumes the just-applied tick's seq
  // as the new baseline, so the normal tick-walk loop below it sees no new ticks
  // to flash — `flash` stays null and the flash-driven isDirty() persistence
  // (`flashAlpha(flash, now) > 0`) never kicks in, even though `last` still looks
  // correct. `last` alone can't tell correct from buggy here; only the flash can.
  it("refreshes tapeGen to the new symbol on a group switch, so the new symbol's first live tick flashes normally instead of misfiring the reconnect re-seed", () => {
    const { stores, surface, linkGroups } = renderLadder(); // pinned to US.AAPL via settings.symbol
    surface().isDirty(); // baseline the rev cursors

    // Give the OLD symbol (US.AAPL) a non-zero generation via a genuine reconnect
    // (a snapshot frame), and let the panel catch up to it via a real paint() —
    // this is legitimate, correct behavior, and it's what makes the OLD symbol's
    // tapeGen non-zero so a later "stuck at the old value" bug is observable
    // (both symbols defaulting to generation 0 would hide the bug).
    stores.tape.apply({
      kind: "snapshot", topic: "md.tape",
      payload: [{ symbol: "US.AAPL", price: 190, size: 10, direction: "BUY", ts: "t1" }],
    });
    expect(surface().isDirty()).toBe(true);
    expect(() => surface().paint()).not.toThrow();
    expect(surface().isDirty()).toBe(false); // quiescent again: no lingering flash/dirty state

    // Group re-pick: switch the panel from US.AAPL to US.NVDA, a symbol that has
    // never been snapshotted (generation 0) — the scenario reseedForGroup must
    // handle by refreshing tapeGen to the new symbol's own generation.
    linkGroups.focus("green", "US.NVDA");
    expect(surface().isDirty()).toBe(true); // reseed force-bumped the surface

    // A genuine live tick for the NEW symbol, exactly like a real print arriving
    // right after the switch — this is what a correctly-reseeded tapeGen must
    // treat as a normal update, not a stale-reconnect misfire.
    stores.tape.apply({
      kind: "delta", topic: "md.tape",
      payload: [{ symbol: "US.NVDA", price: 401.25, size: 50, direction: "SELL", ts: "t2" }],
    });
    expect(surface().isDirty()).toBe(true);
    expect(() => surface().paint()).not.toThrow();

    // The critical assertion: a correctly-reseeded tapeGen matches US.NVDA's
    // (unchanged) generation, so paint() takes the normal tick-walk path and sets
    // a fresh flash for the new tick — isDirty() reports true purely from that
    // flash's decay window, with no other store revision having changed since
    // the previous isDirty() call. A stale tapeGen (bug reintroduced) instead
    // trips the reconnect branch, whose own seedLast() call swallows the tick's
    // seq before the tick-walk loop can flash it, leaving isDirty() false here.
    expect(surface().isDirty()).toBe(true);
  });
});
