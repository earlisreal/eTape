import { describe, it, expect, vi } from "vitest";
import { OrderCommands, type CommandAdapter } from "./commands";
import { ExecStore } from "../../data/ExecStore";
import { fireTemplate } from "./fireTemplate";
import type { AckMsg, Order, SubmitOrderArgs } from "../../wire/contract";
import type { SoundApi } from "../../sound/SoundEngine";

function soundSpy(): SoundApi & { placed: string[]; rejected: number } {
  const s = {
    placed: [] as string[], rejected: 0,
    orderPlaced: (side: string) => { s.placed.push(side); },
    orderRejected: () => { s.rejected += 1; },
  };
  return s as SoundApi & { placed: string[]; rejected: number };
}

function fakes(ack: Partial<AckMsg> | ((orderId: string) => Partial<AckMsg>) = {}) {
  const sent: Array<{ name: string; args: unknown }> = [];
  const cmd: CommandAdapter = { sendCommand: vi.fn(async (name, args) => {
    sent.push({ name, args });
    const extra = typeof ack === "function" ? ack((args as { orderId?: string }).orderId ?? "") : ack;
    return { kind: "ack", corrId: "c1", status: "accepted", ...extra } as AckMsg;
  }) };
  const exec = new ExecStore();
  const pushed: Array<{ level: string; text: string }> = [];
  const toast = { push: (t: { level: string; text: string }) => pushed.push(t), dismiss: () => {} };
  const oc = new OrderCommands({ cmd, exec, toast: toast as never, now: () => 100 });
  return { sent, cmd, exec, pushed, oc };
}
const args: SubmitOrderArgs = { venue: "alpaca-paper", symbol: "US.AAPL", side: "BUY", type: "LIMIT", tif: "DAY", session: "AUTO", qty: 10, limitPrice: 3.5, stopPrice: 0 };
const snap = (payload: Order[]) => ({ kind: "snapshot" as const, topic: "exec.orders" as never, payload });
const order = (id: string, over: Partial<Order> = {}): Order => ({ venue: "alpaca-paper", id, symbol: "US.AAPL", side: "BUY", type: "LIMIT", tif: "DAY", session: "AUTO", qty: 10, limitPrice: 3.5, stopPrice: 0, status: "ACCEPTED", executedQty: 0, leavesQty: 10, avgFillPrice: 0, rejectReason: "", replacesId: "", createdMs: 1, updatedMs: 1, ...over });

describe("OrderCommands", () => {
  it("fires a reducing trail hotkey without requiring a display quote or unlocked entry trading", async () => {
    const {oc,sent,pushed}=fakes();
    fireTemplate({kind:"place",id:"trail",label:"Trail",type:"TRAILING_STOP",side:"SELL",tif:"DAY",priceSource:"Bid",priceOffset:0,sizing:{mode:"PositionFraction",pct:50},
      trail:{mode:"PRICE",value:.3,sessions:{pre:false,rth:true,post:false},pricing:"QUOTE",quoteSide:"BID",offset:{value:0,unit:"$"},cushion:{value:0,unit:"$"},buffer:{value:0,unit:"$"}}},
      {venue:"sim",symbol:"US.AAPL",buyingPower:0,availableCash:0,positionQty:100,armed:false,nowMs:100,extHoursMarketBufferPct:1},oc,{push:(t)=>pushed.push(t),dismiss:()=>{}},{gateArm:true});
    await Promise.resolve();
    expect(sent[0]).toMatchObject({name:"SubmitTrail",args:{venue:"sim",side:"SELL",positionPct:50,config:{mode:"PRICE",value:.3,quoteSide:"BID"}}});
  });
  it("submit accepted → registers optimistic row + info flash", async () => {
    const { sent, exec, pushed, oc } = fakes({ orderId: "ET7" });
    await oc.submit(args, "BUY 10 AAPL @ 3.50 LMT");
    expect(sent[0]).toEqual({ name: "SubmitOrder", args });
    expect(exec.orders().find((v) => v.order.id === "ET7")?.optimistic).toBe(true);
    expect(pushed).toContainEqual({ level: "info", text: "BUY 10 AAPL @ 3.50 LMT" });
  });
  it("ignores an accepted Simulator order that returns after reset", async () => {
    const exec = new ExecStore();
    const account = (period: string) => exec.apply({ kind: "snapshot", topic: "exec.account", payload: {
      venue: "sim", paper: { period },
    } });
    let finish!: (ack: AckMsg) => void;
    const response = new Promise<AckMsg>((resolve) => { finish = resolve; });
    const cmd = { sendCommand: vi.fn(() => response) };
    const toast = { push: vi.fn(), dismiss: vi.fn() };
    const oc = new OrderCommands({ cmd, exec, toast, now: () => 100 });
    account("old");

    const submit = oc.submit({ ...args, venue: "sim" }, "BUY");
    expect(cmd.sendCommand).toHaveBeenCalledWith("SubmitOrder", { ...args, venue: "sim", paperPeriod: "old" });
    account("new");
    finish({ kind: "ack", corrId: "c", status: "accepted", orderId: "retired" });
    await submit;
    expect(exec.orders()).toEqual([]);
    expect(toast.push).not.toHaveBeenCalled();
  });
  it("preflights stop-limit custody and makes local protection explicit", async () => {
    const { sent, cmd, pushed, oc } = fakes({ orderId: "ET-held" });
    cmd.sendQuery = vi.fn(async () => ({ route: "ENGINE_HELD", effectiveSession: "EXTENDED", phase: "PRE", deadlineMs: 1 }));
    await oc.submit({ ...args, type: "STOP_LIMIT", session: "EXTENDED", stopPrice: 3.5 }, "BUY 10 AAPL @ 3.50 STP LMT");
    expect(cmd.sendQuery).toHaveBeenCalledWith("QueryStopLimitRoute", { tif: "DAY", session: "EXTENDED", symbol: "US.AAPL", deferredPositionSizing: false });
    expect(sent[0]).toMatchObject({ name: "SubmitOrder", args: { routeExpected: "ENGINE_HELD", type: "STOP_LIMIT" } });
    expect(pushed.at(-1)?.text).toContain("Held by eTape — no broker protection");
  });
  it("previews LIT segment deadlines and retains them through submit", async () => {
    const { sent, cmd, pushed, oc } = fakes({ orderId: "ET-lit" });
    cmd.sendQuery = vi.fn(async () => ({ route: "ENGINE_HELD", effectiveSession: "EXTENDED", phase: "PRE", deadlineMs: 1234 }));
    await oc.submit({ ...args, type: "LIMIT_IF_TOUCHED", session: "EXTENDED", stopPrice: 3.4, limitPrice: 3.3 }, "BUY 10 AAPL @ 3.40→3.30 LIT");
    expect(cmd.sendQuery).toHaveBeenCalledWith("QueryStopLimitRoute", {
      tif: "DAY", session: "EXTENDED", symbol: "US.AAPL", deferredPositionSizing: false, type: "LIMIT_IF_TOUCHED",
    });
    expect(sent[0]).toMatchObject({ name: "SubmitOrder", args: {
      type: "LIMIT_IF_TOUCHED", routeExpected: "ENGINE_HELD", routeDeadlineMs: 1234,
    } });
    expect(pushed.at(-1)?.text).toContain("LIT held by eTape — no broker order before trigger");
  });
  it("warns that an already-touched LIT will activate before sending", async () => {
    const { sent, cmd, pushed, oc } = fakes({ orderId: "ET-lit-now" });
    cmd.sendQuery = vi.fn(async () => ({ route: "ENGINE_HELD", effectiveSession: "EXTENDED", phase: "PRE", deadlineMs: 1234,
      hasTrustedEligiblePrint: true, lastEligiblePrice: 3.4 }));
    await oc.submit({ ...args, type: "LIMIT_IF_TOUCHED", stopPrice: 3.5, limitPrice: 3.3 }, "BUY 10 AAPL @ 3.50→3.30 LIT");
    expect(pushed[0]?.text).toContain("Will trigger now");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.name).toBe("SubmitOrder");
  });
  it("routes percentage SELL stop-limits through deferred engine custody", async () => {
    const { sent, cmd, pushed, oc } = fakes({ orderId: "ET-deferred" });
    cmd.sendQuery = vi.fn(async () => ({ route: "ENGINE_HELD", effectiveSession: "RTH", phase: "RTH", deadlineMs: 1_800_000_000_000 }));
    const deferred = { ...args, side: "SELL" as const, type: "STOP_LIMIT" as const, qty: 0, stopPrice: 3.5,
      deferredPositionPct: 100 };
    await oc.submit(deferred, "SELL 100% position AAPL @ 3.50 STPLMT");
    expect(cmd.sendQuery).toHaveBeenCalledWith("QueryStopLimitRoute", {
      tif: "DAY", session: "AUTO", symbol: "US.AAPL", deferredPositionSizing: true,
    });
    expect(sent[0]).toMatchObject({ name: "SubmitOrder", args: {
      side: "SELL", qty: 0, deferredPositionPct: 100, routeExpected: "ENGINE_HELD",
    } });
    expect(pushed.at(-1)?.text).toContain("Held by eTape — no broker protection");
  });
  it("does not submit a stop-limit without a route preview", async () => {
    const { sent, pushed, oc } = fakes();
    const unavailable = { ...args, type: "STOP_LIMIT" as const, stopPrice: 3.5 };
    await oc.submit(unavailable, "flash");
    expect(sent).toEqual([]);
    expect(pushed.at(-1)?.text).toBe("Stop-limit route preview unavailable — order not sent.");
  });
  it("submit blocked → danger toast names the venue, verbatim reason when unmapped, no optimistic row", async () => {
    const { exec, pushed, oc } = fakes({ status: "blocked", reason: "venue disarmed" });
    await oc.submit(args, "flash");
    expect(exec.orders()).toHaveLength(0);
    expect(pushed).toContainEqual({ level: "danger", text: "Blocked (alpaca-paper): venue disarmed" });
  });
  it("submit blocked with 'no gate config for venue' → toast names the venue and humanizes the reason", async () => {
    const { pushed, oc } = fakes({ status: "blocked", reason: "no gate config for venue" });
    await oc.submit(args, "flash");
    expect(pushed).toContainEqual({
      level: "danger",
      text: "Blocked (alpaca-paper): no risk limits configured — set them in Settings › Venues",
    });
  });
  it("submit blocked with 'master disarmed' → toast names the venue and humanizes the reason", async () => {
    const { pushed, oc } = fakes({ status: "blocked", reason: "master disarmed" });
    await oc.submit(args, "flash");
    expect(pushed).toContainEqual({
      level: "danger",
      text: "Blocked (alpaca-paper): trading is locked — unlock it in the top bar",
    });
  });
  it("cancel / arm / disarm / kill send the right command + args", async () => {
    const { sent, oc } = fakes();
    await oc.cancel("alpaca-paper", "ET7");
    await oc.arm(); await oc.disarm(); await oc.kill();
    expect(sent.map((s) => s.name)).toEqual(["CancelOrder", "Arm", "Disarm", "KillSwitch"]);
    expect(sent[0].args).toEqual({ venue: "alpaca-paper", orderId: "ET7" });
    expect(sent[1].args).toEqual({});                       // Arm master-only
    expect(sent[2].args).toEqual({});                       // Disarm master-only
    expect(sent[3].args).toEqual({});                       // KillSwitch all
  });
  it("cancelLast cancels the newest working order; cancelAll(focused) cancels only that symbol's working orders", async () => {
    const { sent, exec, oc } = fakes();
    exec.apply(snap([order("ET1", { createdMs: 1 }), order("ET2", { createdMs: 2 }), order("ET3", { symbol: "US.NVDA", venue: "alpaca-paper", createdMs: 3 })]));
    await oc.cancelLast("US.AAPL");
    expect(sent.at(-1)?.args).toEqual({ venue: "alpaca-paper", orderId: "ET2" }); // newest AAPL working
    sent.length = 0;
    await oc.cancelAll("focused", "US.AAPL");
    expect(sent.map((s) => (s.args as { orderId: string }).orderId).sort()).toEqual(["ET1", "ET2"]);
  });
  it("action Cancel Last acknowledges immediately and stays silent after an accepted ACK", async () => {
    const { cmd, exec, pushed, oc } = fakes();
    exec.apply(snap([order("ET1", { createdMs: 2 })]));
    let resolveAck!: (ack: AckMsg) => void;
    vi.mocked(cmd.sendCommand).mockImplementation(() => new Promise<AckMsg>((resolve) => { resolveAck = resolve; }));

    const pending = oc.cancelLast("US.AAPL", { feedback: "action", venue: "alpaca-paper" });
    expect(pushed).toEqual([{ level: "info", text: "Cancel Last requested — AAPL" }]);

    resolveAck({ kind: "ack", corrId: "c1", status: "accepted" });
    await pending;
    expect(pushed).toHaveLength(1);
  });
  it("action Cancel Last reports an empty working set without sending", async () => {
    const { sent, pushed, oc } = fakes();
    await oc.cancelLast("US.AAPL", { feedback: "action", venue: "alpaca-paper" });
    expect(sent).toHaveLength(0);
    expect(pushed).toEqual([{ level: "info", text: "Cancel Last — no working order" }]);
  });
  it("action Cancel Last reports blocked and ambiguous outcomes once", async () => {
    const blocked = fakes({ status: "blocked", reason: "master disarmed" });
    blocked.exec.apply(snap([order("ET1")]));
    await blocked.oc.cancelLast("US.AAPL", { feedback: "action", venue: "alpaca-paper" });
    expect(blocked.pushed).toEqual([
      { level: "info", text: "Cancel Last requested — AAPL" },
      { level: "danger", text: "Cancel failed (alpaca-paper): master disarmed" },
    ]);

    const ambiguous = fakes({ ambiguous: true });
    ambiguous.exec.apply(snap([order("ET2")]));
    await ambiguous.oc.cancelLast("US.AAPL", { feedback: "action", venue: "alpaca-paper" });
    expect(ambiguous.pushed).toEqual([
      { level: "info", text: "Cancel Last requested — AAPL" },
      { level: "warn", text: "Cancel outcome uncertain — AAPL" },
    ]);
  });
  it("action Cancel Last refuses to guess a symbol when one is missing", async () => {
    const { sent, exec, pushed, oc } = fakes();
    exec.apply(snap([
      order("ET1", { symbol: "US.AAPL", createdMs: 10 }),
      order("ET2", { symbol: "US.TSLA", createdMs: 20 }),
    ]));
    await oc.cancelLast("", { feedback: "action", venue: "alpaca-paper" });
    expect(sent).toHaveLength(0);
    expect(pushed[0]).toEqual({ level: "info", text: "Cancel Last — choose a Link Group venue and symbol" });
  });
});

describe("OrderCommands action Cancel All feedback", () => {
  it("reports empty, focused, everything, singular, and plural scopes", async () => {
    const empty = fakes();
    await empty.oc.cancelAll("everything", undefined, { feedback: "action" });
    expect(empty.sent).toHaveLength(0);
    expect(empty.pushed).toEqual([{ level: "info", text: "Cancel All — no working orders" }]);

    const plural = fakes();
    plural.exec.apply(snap([order("ET1", { createdMs: 1 }), order("ET2", { createdMs: 2 })]));
    await plural.oc.cancelAll("focused", "US.AAPL", { feedback: "action", venue: "alpaca-paper" });
    expect(plural.pushed[0]).toEqual({ level: "info", text: "Cancel All requested — AAPL (2 orders)" });
    plural.pushed.length = 0;
    await plural.oc.cancelAll("everything", undefined, { feedback: "action" });
    expect(plural.pushed[0]).toEqual({ level: "info", text: "Cancel All requested — 2 orders" });
    plural.pushed.length = 0;
    await plural.oc.cancelAll("focused", "", { feedback: "action", venue: "alpaca-paper" });
    expect(plural.pushed[0]).toEqual({ level: "info", text: "Cancel All — choose a Link Group venue and symbol" });

    const singular = fakes();
    singular.exec.apply(snap([order("ET3")]));
    await singular.oc.cancelAll("focused", "US.AAPL", { feedback: "action", venue: "alpaca-paper" });
    expect(singular.pushed[0]).toEqual({ level: "info", text: "Cancel All requested — AAPL (1 order)" });
  });
  it("freezes the target count before requests complete", async () => {
    const sent: Array<{ name: string; args: unknown }> = [];
    const resolvers: Array<(ack: AckMsg) => void> = [];
    const cmd: CommandAdapter = { sendCommand: vi.fn(async (name, args) => {
      sent.push({ name, args });
      return new Promise<AckMsg>((resolve) => { resolvers.push(resolve); });
    }) };
    const exec = new ExecStore();
    const pushed: Array<{ level: string; text: string }> = [];
    const oc = new OrderCommands({ cmd, exec, toast: { push: (t: { level: string; text: string }) => pushed.push(t), dismiss: () => {} } as never, now: () => 100 });
    exec.apply(snap([order("ET1", { createdMs: 1 }), order("ET2", { createdMs: 2 })]));

    const pending = oc.cancelAll("everything", undefined, { feedback: "action" });
    expect(pushed).toEqual([{ level: "info", text: "Cancel All requested — 2 orders" }]);
    expect(sent.map((s) => (s.args as { orderId: string }).orderId).sort()).toEqual(["ET1", "ET2"]);
    exec.apply(snap([]));
    resolvers[0]({ kind: "ack", corrId: "c1", status: "blocked", reason: "master disarmed" });
    resolvers[1]({ kind: "ack", corrId: "c2", status: "accepted" });
    await pending;
    expect(pushed).toEqual([
      { level: "info", text: "Cancel All requested — 2 orders" },
      { level: "danger", text: "Cancel All incomplete — 1 of 2 failed: master disarmed" },
    ]);
  });
  it("aggregates accepted, ambiguous, and blocked outcomes without per-order toast spam", async () => {
    const ambiguous = fakes(() => ({ ambiguous: true }));
    ambiguous.exec.apply(snap([order("ET1"), order("ET2"), order("ET3")]));
    await ambiguous.oc.cancelAll("everything", undefined, { feedback: "action" });
    expect(ambiguous.pushed).toEqual([
      { level: "info", text: "Cancel All requested — 3 orders" },
      { level: "warn", text: "Cancel All outcome uncertain — 3 of 3 requests could not be confirmed" },
    ]);

    const mixed = fakes((id) => id === "ET1"
      ? { status: "blocked", reason: "master disarmed" }
      : id === "ET2" ? { ambiguous: true } : {});
    mixed.exec.apply(snap([order("ET1"), order("ET2"), order("ET3")]));
    await mixed.oc.cancelAll("everything", undefined, { feedback: "action" });
    expect(mixed.pushed).toEqual([
      { level: "info", text: "Cancel All requested — 3 orders" },
      { level: "danger", text: "Cancel All incomplete — 1 failed, 1 uncertain of 3: master disarmed" },
    ]);
  });
  it("includes a common failure reason but omits different reasons", async () => {
    const common = fakes((id) => id === "ET1" || id === "ET2" ? { status: "blocked", reason: "master disarmed" } : {});
    common.exec.apply(snap([order("ET1"), order("ET2"), order("ET3")]));
    await common.oc.cancelAll("everything", undefined, { feedback: "action" });
    expect(common.pushed.at(-1)).toEqual({ level: "danger", text: "Cancel All incomplete — 2 of 3 failed: master disarmed" });

    const different = fakes((id) => id === "ET1"
      ? { status: "blocked", reason: "master disarmed" }
      : id === "ET2" ? { status: "blocked", reason: "venue disconnected" } : {});
    different.exec.apply(snap([order("ET1"), order("ET2"), order("ET3")]));
    await different.oc.cancelAll("everything", undefined, { feedback: "action" });
    expect(different.pushed.at(-1)).toEqual({ level: "danger", text: "Cancel All incomplete — 2 of 3 failed" });
  });
});

describe("OrderCommands sound triggers", () => {
  it("submit accepted -> orderPlaced(side); blocked -> orderRejected", async () => {
    const sound = soundSpy();
    const okCmd: CommandAdapter = { sendCommand: vi.fn(async () => ({ kind: "ack", corrId: "c", status: "accepted", orderId: "x" }) as AckMsg) };
    const oc = new OrderCommands({ cmd: okCmd, exec: new ExecStore(), toast: { push: vi.fn() } as never, now: () => 0, sound });
    await oc.submit({ venue: "alpaca-paper", symbol: "US.AAPL", side: "SELL", type: "LIMIT", tif: "DAY", session: "AUTO", qty: 1, limitPrice: 1, stopPrice: 0 }, "flash");
    expect(sound.placed).toEqual(["SELL"]);

    const blockCmd: CommandAdapter = { sendCommand: vi.fn(async () => ({ kind: "ack", corrId: "c", status: "blocked", reason: "disarmed" }) as AckMsg) };
    const oc2 = new OrderCommands({ cmd: blockCmd, exec: new ExecStore(), toast: { push: vi.fn() } as never, now: () => 0, sound });
    await oc2.submit({ venue: "alpaca-paper", symbol: "US.AAPL", side: "BUY", type: "LIMIT", tif: "DAY", session: "AUTO", qty: 1, limitPrice: 1, stopPrice: 0 }, "flash");
    expect(sound.rejected).toBe(1);
  });

  it("flatten accepted -> orderPlaced('SELL'); cancel/replace blocked -> orderRejected", async () => {
    const sound = soundSpy();
    const okCmd: CommandAdapter = { sendCommand: vi.fn(async () => ({ kind: "ack", corrId: "c", status: "accepted" }) as AckMsg) };
    const oc = new OrderCommands({ cmd: okCmd, exec: {} as never, toast: { push: vi.fn() } as never, now: () => 0, sound });
    await oc.flatten("alpaca-paper");
    expect(sound.placed).toEqual(["SELL"]);

    const blockCmd: CommandAdapter = { sendCommand: vi.fn(async () => ({ kind: "ack", corrId: "c", status: "blocked" }) as AckMsg) };
    const oc2 = new OrderCommands({ cmd: blockCmd, exec: {} as never, toast: { push: vi.fn() } as never, now: () => 0, sound });
    await oc2.cancel("alpaca-paper", "o1");
    await oc2.replace({ venue: "alpaca-paper", orderId: "o1", qty: 1, limitPrice: 1, stopPrice: 0 });
    expect(sound.rejected).toBe(2);
  });
  it("action Cancel All keeps per-request rejection sounds for blocked cancellations", async () => {
    const sound = soundSpy();
    const cmd: CommandAdapter = { sendCommand: vi.fn(async () => ({ kind: "ack", corrId: "c", status: "blocked", reason: "master disarmed" }) as AckMsg) };
    const exec = new ExecStore();
    exec.apply(snap([order("ET1"), order("ET2")]));
    const oc = new OrderCommands({ cmd, exec, toast: { push: vi.fn() } as never, now: () => 0, sound });
    await oc.cancelAll("everything", undefined, { feedback: "action" });
    expect(sound.rejected).toBe(2);
  });

  it("ambiguous execution ACKs warn without rejection or placement feedback", async () => {
    const sound = soundSpy();
    const push = vi.fn();
    const cmd: CommandAdapter = { sendCommand: vi.fn(async () => ({ kind: "ack", corrId: "c", status: "blocked", reason: "websocket disconnected", ambiguous: true }) as AckMsg) };
    const oc = new OrderCommands({ cmd, exec: new ExecStore(), toast: { push } as never, now: () => 0, sound });

    await oc.submit(args, "flash");
    await oc.cancel("alpaca-paper", "o1");
    await oc.replace({ venue: "alpaca-paper", orderId: "o1", qty: 1, limitPrice: 1, stopPrice: 0 });
    await oc.flatten("alpaca-paper");

    expect(sound.rejected).toBe(0);
    expect(sound.placed).toEqual([]);
    expect(push).toHaveBeenCalledTimes(4);
    expect(push).toHaveBeenCalledWith({
      level: "warn",
      text: "Outcome unknown (alpaca-paper) — connection was lost after the request was sent. Verify Open Orders / position before submitting again.",
    });
  });

  it("Kill Switch reports initiated, blocked, and ambiguous outcomes", async () => {
    const run = async (ack: Partial<AckMsg>) => {
      const push = vi.fn();
      const cmd: CommandAdapter = { sendCommand: vi.fn(async () => ({ kind: "ack", corrId: "c", status: "accepted", ...ack }) as AckMsg) };
      const oc = new OrderCommands({ cmd, exec: {} as never, toast: { push } as never, now: () => 0 });
      await oc.kill();
      return push;
    };

    expect(await run({})).toHaveBeenCalledWith({ level: "warn", text: "KILL initiated — trading locked; cancel-all requested. Verify Open Orders." });
    expect(await run({ status: "blocked", reason: "master disarmed" })).toHaveBeenCalledWith({ level: "danger", text: "Kill Switch failed: master disarmed" });
    expect(await run({ status: "blocked", ambiguous: true, reason: "websocket disconnected" })).toHaveBeenCalledWith({
      level: "warn",
      text: "KILL outcome unknown — connection was lost. Verify open orders and positions immediately.",
    });
  });
});
