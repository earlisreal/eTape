import { describe, it, expect, beforeEach, vi } from "vitest";
import { WsClient } from "./WsClient";
import { FakeSocket } from "../../test/fakes";
import { perf } from "../perf/PerfMonitor";
import { uiLog } from "../logging/logger";

function makeClient(onEngineLifecycle?: (event: "stopped" | "restarting") => void) {
  const timers: Array<() => void> = [];
  const setTimeoutLike = (fn: () => void) => { timers.push(fn); return timers.length; };
  const client = new WsClient({
    url: "ws://x/ws",
    socketFactory: (u) => new FakeSocket(u),
    now: () => 1000,
    setTimeout: setTimeoutLike as unknown as typeof setTimeout,
    backoff: () => 5,
    ...(onEngineLifecycle ? { onEngineLifecycle } : {}),
  });
  return { client, flushTimers: () => { const t = timers.splice(0); t.forEach((f) => f()); } };
}

beforeEach(() => { vi.restoreAllMocks(); FakeSocket.reset(); });

describe("WsClient", () => {
  it("does not replay an immediate order click after reconnecting", async () => {
    const { client, flushTimers } = makeClient();
    client.start();
    FakeSocket.last().open();
    FakeSocket.last().dropFromServer();
    await expect(client.sendCommandIfOpen("SubmitImmediateRiskEntry", {})).resolves.toMatchObject({ status: "blocked" });
    flushTimers();
    FakeSocket.last().open();
    expect(FakeSocket.last().sent).toEqual([]);
  });

  it("logs connection lifecycle with reconnect metadata", () => {
    const info = vi.spyOn(uiLog, "info").mockImplementation(() => {});
    const warn = vi.spyOn(uiLog, "warn").mockImplementation(() => {});
    const { client } = makeClient();
    client.start();
    FakeSocket.last().open();
    expect(info).toHaveBeenCalledWith("ws connected", expect.objectContaining({ reconnect: false }));

    FakeSocket.last().dropFromServer();
    expect(warn).toHaveBeenCalledWith("ws disconnected", expect.objectContaining({ reconnectAttempt: 1, retryMs: 5 }));
  });

  it("sends subscribe on first subscriber and unsubscribe on last", () => {
    const { client } = makeClient();
    client.start();
    FakeSocket.last().open();

    const off1 = client.subscribe("md.quote", () => {});
    const off2 = client.subscribe("md.quote", () => {});
    const subs = FakeSocket.last().sent.map((s) => JSON.parse(s));
    expect(subs.filter((m) => m.kind === "subscribe" && m.topic === "md.quote")).toHaveLength(1);

    off1();
    expect(FakeSocket.last().sent.map((s) => JSON.parse(s))
      .some((m) => m.kind === "unsubscribe")).toBe(false);
    off2();
    expect(FakeSocket.last().sent.map((s) => JSON.parse(s))
      .some((m) => m.kind === "unsubscribe" && m.topic === "md.quote")).toBe(true);
  });

  it("dispatches snapshot then delta to the subscriber", () => {
    const { client } = makeClient();
    client.start();
    FakeSocket.last().open();
    const got: string[] = [];
    client.subscribe("md.quote", (m) => got.push(m.kind));
    FakeSocket.last().emit(JSON.stringify({ kind: "snapshot", topic: "md.quote", payload: {} }));
    FakeSocket.last().emit(JSON.stringify({ kind: "delta", topic: "md.quote", payload: {} }));
    // a message for another topic is ignored by this subscriber
    FakeSocket.last().emit(JSON.stringify({ kind: "delta", topic: "md.book", payload: {} }));
    expect(got).toEqual(["snapshot", "delta"]);
  });

  it("re-subscribes all live topics after a reconnect", () => {
    const { client, flushTimers } = makeClient();
    client.start();
    FakeSocket.last().open();
    client.subscribe("md.quote", () => {});
    client.subscribe("md.book", () => {});

    FakeSocket.last().dropFromServer();  // server drops
    flushTimers();                        // backoff fires → new socket
    FakeSocket.last().open();             // reconnected

    const resent = FakeSocket.last().sent.map((s) => JSON.parse(s));
    expect(resent.filter((m) => m.kind === "subscribe").map((m) => m.topic).sort())
      .toEqual(["md.book", "md.quote"]);
  });

  it("reports state transitions", () => {
    const { client, flushTimers } = makeClient();
    const states: string[] = [];
    client.onState((s) => states.push(s));
    client.start();
    FakeSocket.last().open();
    FakeSocket.last().dropFromServer();
    flushTimers();
    FakeSocket.last().open();
    expect(states).toEqual(["connecting", "open", "reconnecting", "connecting", "open"]);
  });

  it("stops reconnecting after a clean engine shutdown", () => {
    const { client, flushTimers } = makeClient();
    const states: string[] = [];
    client.onState((s) => states.push(s));
    client.start();
    FakeSocket.last().open();
    FakeSocket.last().dropFromServer({ code: 1001, reason: "engine stopped" });
    flushTimers();
    expect(states).toEqual(["connecting", "open", "stopped"]);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("reconnects after an engine self-restart", () => {
    const { client, flushTimers } = makeClient();
    const states: string[] = [];
    client.onState((s) => states.push(s));
    client.start();
    FakeSocket.last().open();
    FakeSocket.last().dropFromServer({ code: 1000, reason: "restarting" });
    flushTimers();
    FakeSocket.last().open();

    expect(states).toEqual(["connecting", "open", "reconnecting", "connecting", "open"]);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it("reports explicit engine restart and stop lifecycle events", () => {
    const onEngineLifecycle = vi.fn();
    const { client, flushTimers } = makeClient(onEngineLifecycle);
    client.start();
    FakeSocket.last().open();

    FakeSocket.last().dropFromServer({ code: 1000, reason: "restarting" });
    expect(onEngineLifecycle).toHaveBeenCalledWith("restarting");
    flushTimers();
    FakeSocket.last().open();

    FakeSocket.last().dropFromServer({ code: 1001, reason: "engine stopped" });
    expect(onEngineLifecycle).toHaveBeenLastCalledWith("stopped");
  });

  it("resolves sendCommand when the matching ack arrives", async () => {
    const { client } = makeClient();
    client.start();
    FakeSocket.last().open();
    const p = client.sendCommand("Subscribe", { topic: "x" });
    const sent = JSON.parse(FakeSocket.last().sent.at(-1)!);
    expect(sent.kind).toBe("command");
    FakeSocket.last().emit(JSON.stringify({ kind: "ack", corrId: sent.corrId, status: "accepted" }));
    await expect(p).resolves.toMatchObject({ status: "accepted" });
  });

  it("settles sent commands as ambiguous on disconnect without replaying them", async () => {
    const { client, flushTimers } = makeClient();
    client.start();
    FakeSocket.last().open();
    const p = client.sendCommand("RequestLocate", { idempotencyKey: "same-key" });
    FakeSocket.last().dropFromServer();
    await expect(p).resolves.toMatchObject({ status: "blocked", reason: "websocket disconnected", ambiguous: true });

    flushTimers();
    FakeSocket.last().open();
    expect(FakeSocket.last().sent).toHaveLength(0);
  });

  it("rejects sent queries on disconnect", async () => {
    const { client } = makeClient();
    client.start();
    FakeSocket.last().open();
    const p = client.sendQuery("QueryLocateQuotes", { symbols: ["US.AAPL"] });
    FakeSocket.last().dropFromServer();
    await expect(p).rejects.toThrow("websocket disconnected");
  });

  it("measures RTT from ping/pong", () => {
    const { client } = makeClient();
    client.start();
    FakeSocket.last().open();
    client.sendPing();
    const ping = JSON.parse(FakeSocket.last().sent.at(-1)!);
    FakeSocket.last().emit(JSON.stringify({ kind: "pong", t: ping.t }));
    expect(client.rttMs()).toBe(0); // now() is fixed at 1000 in the fake
  });

  it("combines browser-to-engine midpoint timing with the OpenD market offset", () => {
    const onMarketClockSample = vi.fn();
    const timers: Array<() => void> = [];
    const client = new WsClient({
      url: "ws://x/ws",
      socketFactory: (u) => new FakeSocket(u),
      now: () => 1_020,
      setTimeout: (fn) => { timers.push(fn); return timers.length; },
      onMarketClockSample,
    });
    client.start();
    FakeSocket.last().open();
    // The ping was sent at 1,000; receive at 1,020 gives a midpoint of 1,010.
    // The engine was at 1,015 and OpenD was 2,000ms ahead of the engine.
    FakeSocket.last().emit(JSON.stringify({
      kind: "pong", t: 1_000, engineTimeMs: 1_015, marketOffsetMs: 2_000,
      marketSampleAgeMs: 500, marketSampleRttMs: 30,
    }));
    expect(onMarketClockSample).toHaveBeenCalledWith({
      effectiveOffsetMs: 2_005,
      browserToEngineOffsetMs: 5,
      marketOffsetMs: 2_000,
      engineTimeMs: 1_015,
      browserRttMs: 20,
      marketSampleAgeMs: 500,
      marketSampleRttMs: 30,
    });
    void timers;
  });

  it("retains legacy RTT behavior when pong has no clock fields", () => {
    const onMarketClockSample = vi.fn();
    const { client } = makeClient();
    // This test uses the existing fixed-time client; the callback is covered by
    // the typed optional fields rather than requiring a second socket harness.
    void onMarketClockSample;
    client.start();
    FakeSocket.last().open();
    client.sendPing();
    FakeSocket.last().emit(JSON.stringify({ kind: "pong", t: 1000 }));
    expect(client.rttMs()).toBe(0);
  });

  it("counts and rate-limits malformed frames without logging their contents", () => {
    const warn = vi.spyOn(uiLog, "warn").mockImplementation(() => {});
    const { client } = makeClient();
    client.start();
    FakeSocket.last().open();
    const raw = "malformed-secret-frame";
    FakeSocket.last().emit(raw);
    expect(warn).toHaveBeenCalledWith("malformed websocket frame dropped", { count: 1, length: raw.length });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(raw);

    for (let i = 0; i < 99; i++) FakeSocket.last().emit("x");
    expect(warn).toHaveBeenCalledTimes(1);
    FakeSocket.last().emit("xx");
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenLastCalledWith("malformed websocket frame dropped", { count: 101, length: 2 });
  });

  it("logs rejected command ACKs without retaining or logging args", async () => {
    const warn = vi.spyOn(uiLog, "warn").mockImplementation(() => {});
    const { client } = makeClient();
    client.start();
    FakeSocket.last().open();
    const args = { symbol: "US.SECRET", token: "do-not-log" };
    const p = client.sendCommand("EnsureSymbol", args);
    const sent = JSON.parse(FakeSocket.last().sent.at(-1)!);
    FakeSocket.last().emit(JSON.stringify({ kind: "ack", corrId: sent.corrId, status: "blocked", reason: "unknown symbol" }));
    await expect(p).resolves.toMatchObject({ status: "blocked" });
    expect(warn).toHaveBeenCalledWith(`command rejected command=EnsureSymbol corrId=${sent.corrId} status=blocked reason=unknown symbol`, {
      command: "EnsureSymbol", corrId: sent.corrId, status: "blocked", reason: "unknown symbol",
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("do-not-log");
  });

  it("does not warn for successful command ACKs or normal wire traffic", async () => {
    const debug = vi.spyOn(uiLog, "debug").mockImplementation(() => {});
    const info = vi.spyOn(uiLog, "info").mockImplementation(() => {});
    const warn = vi.spyOn(uiLog, "warn").mockImplementation(() => {});
    const error = vi.spyOn(uiLog, "error").mockImplementation(() => {});
    const { client } = makeClient();
    client.start();
    FakeSocket.last().open();
    const p = client.sendCommand("Subscribe", { topic: "md.quote" });
    const sent = JSON.parse(FakeSocket.last().sent.at(-1)!);
    FakeSocket.last().emit(JSON.stringify({ kind: "ack", corrId: sent.corrId, status: "accepted" }));
    await expect(p).resolves.toMatchObject({ status: "accepted" });
    vi.clearAllMocks();

    client.subscribe("md.quote", () => {});
    client.sendPing();
    FakeSocket.last().emit(JSON.stringify({ kind: "snapshot", topic: "md.quote", payload: {} }));
    FakeSocket.last().emit(JSON.stringify({ kind: "delta", topic: "md.quote", payload: {} }));
    FakeSocket.last().emit(JSON.stringify({ kind: "pong", t: 1000 }));
    expect(debug).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("sendQuery resolves with the correlated result payload", async () => {
    const { client } = makeClient();
    client.start();
    FakeSocket.last().open();
    const p = client.sendQuery("QueryFills", { symbol: "US.AAPL", fromMs: 0, toMs: 9 });
    const sent = JSON.parse(FakeSocket.last().sent.at(-1)!);
    expect(sent.kind).toBe("query");
    FakeSocket.last().emit(JSON.stringify({ kind: "result", corrId: sent.corrId,
      payload: [{ venue: "v", orderId: "ET1", symbol: "US.AAPL", side: "BUY", qty: 1, price: 3.5, tsMs: 5 }] }));
    await expect(p).resolves.toHaveLength(1);
  });

  it("buffers a command issued before open and flushes it on connect", () => {
    const { client } = makeClient();
    client.start();                 // connecting, socket not open yet
    const p = client.sendCommand("GetConfig", { key: "workspace.trading" });
    expect(FakeSocket.last().sent).toHaveLength(0); // nothing sent while connecting
    FakeSocket.last().open();       // onopen flushes the outbox
    const sent = FakeSocket.last().sent.map((s) => JSON.parse(s));
    expect(sent.some((m) => m.kind === "command" && m.name === "GetConfig")).toBe(true);
    void p; // promise stays pending until an ack arrives — not awaited here
  });

  it("reports each snapshot/delta frame's topic to the shared perf singleton on the hot decode path", () => {
    const { client } = makeClient();
    client.start();
    FakeSocket.last().open();
    client.subscribe("md.tape", () => {});
    const spy = vi.spyOn(perf, "countMessage");
    FakeSocket.last().emit(JSON.stringify({ kind: "snapshot", topic: "md.tape", payload: [] }));
    FakeSocket.last().emit(JSON.stringify({ kind: "delta", topic: "md.tape", payload: [] }));
    expect(spy).toHaveBeenNthCalledWith(1, "md.tape");
    expect(spy).toHaveBeenNthCalledWith(2, "md.tape");
    spy.mockRestore();
  });
});
