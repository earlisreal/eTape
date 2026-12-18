import { expect, test, type WebSocketRoute } from "@playwright/test";
import { HOTKEY_TARGET_CHANNEL } from "../src/chrome/hotkeyTarget";
import type { ClientMessage, Order, QueryTopBarEligibilityArgs, ServerMessage } from "../src/wire/contract";

test("Alpaca eligibility follows the shared target and warns after a broker rejection", async ({ page, context }) => {
  const sockets = new Set<WebSocketRoute>();
  const lookups = new Map<string, QueryTopBarEligibilityArgs>();
  const calls: QueryTopBarEligibilityArgs[] = [];
  const gate = { maxOrderValue: 0, maxPositionValue: 0, maxPositionShares: 0, maxOpenOrders: 0 };
  await context.addInitScript(() => localStorage.setItem("etape.venueSetupHidden", "1"));
  await context.routeWebSocket("**/ws", socket => {
    sockets.add(socket);
    const engine = socket.connectToServer();
    socket.onClose(() => { sockets.delete(socket); void engine.close(); });
    const send = (value: unknown) => socket.send(JSON.stringify(value));
    socket.onMessage(raw => {
      const msg = JSON.parse(raw.toString()) as ClientMessage;
      if (msg.kind === "query" && msg.name === "QueryTopBarEligibility") {
        const args = msg.args as QueryTopBarEligibilityArgs;
        calls.push(args);
        lookups.set(args.refresh, args);
        send({ kind: "result", corrId: msg.corrId, payload: {
          ...args, checkedMs: Date.now(), status: "active", borrow: "hard_to_borrow",
          flags: { supported: true, found: true, tradable: true, shortable: true, marginable: false, fractionable: true },
        } });
      } else {
        engine.send(raw);
      }
    });
    engine.onMessage(raw => {
      const msg = JSON.parse(raw.toString()) as ServerMessage;
      if ((msg.kind === "snapshot" || msg.kind === "delta") && msg.topic === "exec.status") {
        send({ ...msg, payload: { masterArmed: false, global: {}, venues: ["paper", "live"].map(env => ({
          venue: `alpaca-${env}`, broker: "alpaca", env, connected: true, reconcilePending: false,
          positionDataReady: true, flattenPending: false, lastReconcileMs: null, note: "", gate,
        })) } });
      } else if ((msg.kind === "snapshot" || msg.kind === "delta") && msg.topic === "sys.session") {
        send({ ...msg, payload: { ...msg.payload as object, mode: "live" } });
      } else {
        socket.send(raw);
      }
    });
  });
  await page.goto("/?workspace=e2e-alpaca-main");
  const second = await context.newPage();
  await second.goto("/?workspace=e2e-alpaca-second");
  for (const window of [page, second]) {
    await expect(window.getByTestId("boot-status-banner")).toHaveCount(0);
  }
  const select = async (symbol: string, venue: string, revision: number) => {
    // An independent channel simulates the existing target announcement from
    // another workspace's linked panel.
    await page.evaluate(({ channel, target }) => {
      const bus = new BroadcastChannel(channel);
      bus.postMessage({ type: "target", target });
      bus.close();
    }, { channel: HOTKEY_TARGET_CHANNEL, target: {
      symbol, venue, revision, panel: "chart", group: "red", ownerWindow: "fixture", selection: `fixture:${revision}`,
    } });
  };
  await select("US.AAPL", "alpaca-paper", 10);
  for (const window of [page, second]) {
    await expect(window.getByTestId("eligibility-shortable")).toHaveAttribute("title", /hard to borrow.*locate/i);
  }
  expect(calls).toHaveLength(2);
  expect(lookups.size).toBe(1); // Both windows request the same engine check.

  const rejected = {
    id: "test-alpaca-rejection", venue: "alpaca-paper", symbol: "US.AAPL", status: "REJECTED",
    rejectReason: "alpaca: status=422 code=42210000 message=asset AAPL is not tradable", updatedMs: Date.now(),
  } satisfies Partial<Order>;
  for (const socket of sockets) socket.send(JSON.stringify({ kind: "delta", topic: "exec.orders", payload: rejected }));
  for (const window of [page, second]) {
    await expect(window.getByTestId("eligibility-tradable")).toHaveAttribute("title", /Tradable: Yes[\s\S]*Alpaca rejected the order/);
  }
  expect(calls).toHaveLength(4);
  expect(lookups.size).toBe(2);

  await select("US.NVDA", "alpaca-live", 11);
  for (const window of [page, second]) {
    await expect(window.getByTestId("hotkey-target-cue")).toContainText("NVDA · alpaca-live");
  }
  await select("US.AAPL", "alpaca-paper", 12);
  for (const window of [page, second]) {
    await expect(window.getByTestId("eligibility-tradable")).toHaveAttribute("title", /^Tradable: Yes\nLast checked[^\n]+$/);
  }
  const before = calls.length;
  const socket = [...sockets][0]!;
  await socket.close({ code: 1000, reason: "fixture reconnect" });
  await expect.poll(() => calls.length).toBe(before + 1);
  expect(calls.at(-1)?.reconnect).toBe(true);
});
