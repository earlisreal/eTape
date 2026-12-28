import { useEffect, useMemo, useRef, useState } from "react";
import { WsClient, type ConnState, type ISocket } from "./wire/WsClient";
import { browserRaf } from "./render/surface";
import { Scheduler } from "./render/Scheduler";
import { makeStores, connectStores } from "./data/registry";
import { BroadcastChannelBus, LinkGroups } from "./chrome/linkGroups";
import { DemandRegistry } from "./wire/DemandRegistry";
import { ReannounceGate } from "./chrome/reannounceGate";
import { WorkspaceStore } from "./chrome/workspace";
import { closeNewsWindow } from "./chrome/windows";
import { PANELS } from "./chrome/panels/registry";
import { AppShell } from "./chrome/AppShell";
import { ReconnectOverlay } from "./chrome/ReconnectOverlay";
import { ThemeProvider } from "./chrome/ThemeProvider";
import { ChartPreferencesProvider } from "./chrome/ChartPreferencesProvider";
import { LockTradingPreferenceProvider } from "./chrome/LockTradingPreference";
import { ToastProvider } from "./chrome/Toast";
import { OrderConfigProvider } from "./chrome/exec/useOrderConfig";
import { SoundConfigProvider } from "./sound/SoundConfigProvider";
import { BroadcastChannelDrawingBus } from "./render/chart/drawings/store";
import type { DrawingStore } from "./render/chart/drawings/store";
import type { DrawingToolStyleStore } from "./render/chart/drawings/toolStyles";
import { useToasts } from "./chrome/Toast";
import type { HealthLink, LinkStatus, TopicName } from "./wire/contract";
import { connectEventToasts } from "./data/quotaToasts";
import { perf, initPerfFromQuery } from "./perf/PerfMonitor";
import { PerfHud } from "./perf/PerfHud";
import { initUiLogFromQuery, uiLog } from "./logging/logger";
import { trackWindowState } from "./chrome/windowState";
import { registerMainWorkspaceFocus } from "./chrome/windows";

function EventToastBridge({ client }: { client: WsClient }): null {
  const toast = useToasts();
  useEffect(() => connectEventToasts(client, toast), [client, toast]);
  return null;
}

function DrawingsSyncBridge(
  { store, commands }: { store: DrawingStore; commands: { sendCommand(name: string, args: unknown): Promise<{ status: string; value?: unknown; reason?: string }> } },
): null {
  const toast = useToasts();
  useEffect(() => {
    const off = store.connect({
      commands,
      bus: new BroadcastChannelDrawingBus(),
      onError: (reason) => toast.push({ level: "danger", text: `Drawings: ${reason}` }),
    });
    return off;
  }, [store, commands, toast]);
  return null;
}

function DrawingToolStylesSyncBridge(
  { store, commands }: { store: DrawingToolStyleStore; commands: { sendCommand(name: string, args: unknown): Promise<{ status: string; value?: unknown; reason?: string }> } },
): null {
  useEffect(() => store.connect({ commands }), [store, commands]);
  return null;
}

// Computes the UI's own "ui-engine" health link from the WebSocket's connection
// state and last ping RTT. The engine's own sys.health always reports
// "ui-engine" as a permanently-down stub (v1), so this is the only source of
// truth for that link — see HealthStore.setUiEngine. "down" here specifically
// means "no live connection" (state !== "open"); whenever the socket is open,
// status is "ok" or "degraded" — NEVER "down", even if no pong has arrived yet
// (rtt === null, e.g. the ~2s window right after page load before the first
// ping-interval tick completes a round trip). A slow-but-alive connection is
// likewise capped at "degraded", never "down".
export function makeEngineLink(state: ConnState, rtt: number | null): HealthLink {
  if (state !== "open") return { link: "ui-engine", ms: null, min: null, avg: null, max: null, status: "down" };
  const ms = rtt === null ? null : Math.round(rtt);
  const status: LinkStatus = ms !== null && ms < 500 ? "ok" : "degraded";
  return { link: "ui-engine", ms, min: null, avg: null, max: null, status };
}

export function App({ workspaceName }: { workspaceName: string }): JSX.Element {
  const [state, setState] = useState<ConnState>("connecting");
  const restartPendingRef = useRef(false);
  // Read by the ping-interval callback below, which is created once inside the
  // mount effect and must not read `state` directly — that would close over
  // whatever value `state` held at effect-creation time (a stale-closure bug
  // that has recurred in this codebase's AppShell.tsx before).
  const stateRef = useRef<ConnState>("connecting");

  // Task 0 (perf HUD): `?perf=1` is read exactly once via this lazy
  // useState initializer (React guarantees it runs a single time per mount,
  // even under StrictMode's dev double-invoke). perf.enable() is what
  // actually turns on instrumentation everywhere else (Scheduler, WsClient,
  // registry, TapePanel) — perfOn only decides whether <PerfHud/> mounts.
  const [perfOn, setPerfOn] = useState<boolean>(() => {
    initUiLogFromQuery(location.search);
    initPerfFromQuery(location.search);
    return perf.enabled;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!e.ctrlKey || !e.altKey || e.key.toLowerCase() !== "p") return;
      if (perf.enabled) perf.disable(); else perf.enable();
      setPerfOn(perf.enabled);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const { client, stores, scheduler, workspaceStore, linkGroups, demandRegistry, reannounceGate } = useMemo(() => {
    const stores = makeStores();
    const client = new WsClient({
      url: `ws://${location.host}/ws`,
      socketFactory: (url) => {
        // The real WebSocket delegates to whatever handlers WsClient assigns to
        // sock.onopen/onmessage/onclose (set just after this returns).
        const ws = new WebSocket(url);
        const sock: ISocket = { send: (d) => ws.send(d), close: () => ws.close(), onopen: null, onmessage: null, onclose: null };
        ws.onopen = () => sock.onopen?.();
        ws.onmessage = (e) => sock.onmessage?.(String(e.data));
        ws.onclose = (event) => sock.onclose?.({ code: event.code, reason: event.reason });
        return sock;
      },
      now: () => Date.now(),
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      onMarketClockSample: (sample) => stores.marketClock.update(sample),
      onEngineLifecycle: (event) => {
        closeNewsWindow();
        if (event === "restarting") {
          restartPendingRef.current = true;
          return;
        }
        // ponytail: fallback browser windows are best effort; own the browser
        // process/job if hard-kill cleanup becomes a requirement.
        try { window.close(); } catch { /* browser may refuse a non-script-opened window */ }
      },
    });
    const scheduler = new Scheduler(browserRaf, (id, err) => {
      const detail = err instanceof Error ? (err.stack ?? `${err.name}: ${err.message}`) : String(err);
      uiLog.error(`painter crashed painterId=${id}: ${detail}`, { painterId: id, error: err });
    });
    const workspaceStore = new WorkspaceStore(client);
    // Task 13: return the ack promise (rather than discarding it with `void`)
    // so a grouped type-to-load commit can await it via LinkGroups.focusChecked
    // and revert on a rejecting ack instead of moving the group blind.
    const linkGroups = new LinkGroups(new BroadcastChannelBus(), (group, symbol) =>
      client.sendCommand("FocusGroup", { group, symbol }),
      () => stores.exec.status(),
    );
    // Task 13: ReannounceGate defers DemandRegistry.reannounce() across a
    // session-mode boundary (e.g. live->demo) so a WS reconnect never
    // re-sends EnsureSymbol for the PREVIOUS mode's symbol universe — see
    // chrome/reannounceGate.ts. initialMode mirrors SessionStore's own seed
    // ("pending", not "live") so the gate's first onSessionMode call sees the
    // real mode as a no-op "unchanged" resolve, not a spurious "changed" wait.
    const reannounceGate = new ReannounceGate({ timeoutMs: 5000, initialMode: "pending" });
    const demandRegistry = new DemandRegistry(client, () => reannounceGate.gate());
    return { client, stores, scheduler, workspaceStore, linkGroups, demandRegistry, reannounceGate };
  }, []);

  useEffect(() => {
    const removeState = client.onState((s) => {
      if (s !== "open") {
        stores.scannerTradeRate.clear();
        stores.scanner.disconnect();
        stores.watchlist.disconnect();
      }
      stateRef.current = s;
      setState(s);
      stores.health.setUiEngine(makeEngineLink(s, client.rttMs()));
      if (s === "open" && restartPendingRef.current) {
        restartPendingRef.current = false;
        window.setTimeout(() => window.location.reload(), 0);
      }
    });
    client.start();
    scheduler.start();
    // A workspace now starts blank and any catalog panel can be added to it later
    // (build-anything catalog, Task 6+), so we can't derive the topic set from the
    // workspace's current panel list at mount time. Instead subscribe the union of
    // every catalog panel's topics up front. This over-subscribes slightly (topics
    // for panels the user never adds) but is correct and simple; a follow-up could
    // narrow this to the union of currently-mounted panels' topics.
    // The account snapshot establishes the Simulator period before fill history.
    const topics = new Set<TopicName>(["exec.account"]);
    for (const def of Object.values(PANELS)) {
      def.topics.forEach((t) => topics.add(t));
    }
    const disposeStores = connectStores(client, stores, [...topics]);
    const ping = window.setInterval(() => {
      client.sendPing();
      // Refresh the ui-engine link's latency number every tick while
      // connected. Reads stateRef.current (NOT the `state` closure variable)
      // — this callback is created once, here, and only the ref reflects the
      // live connection state.
      stores.health.setUiEngine(makeEngineLink(stateRef.current, client.rttMs()));
    }, 2000);
    return () => { removeState(); window.clearInterval(ping); disposeStores(); scheduler.stop(); client.stop(); };
  }, [client, stores, scheduler]);

  // Task 13: feed every sys.session snapshot into the gate — the gate itself
  // (not this subscription) tells "unchanged mode" apart from "changed mode
  // boundary" and decides how long to hold; this just forwards every
  // emission, including repeats of the same mode, per reannounceGate.ts.
  useEffect(
    () => stores.session.subscribe(() => reannounceGate.onSessionMode(stores.session.getSnapshot().mode)),
    [stores.session, reannounceGate],
  );

  const commands = useMemo(() => ({
    sendCommand: (name: string, args: unknown) => client.sendCommand(name, args),
    sendCommandIfOpen: (name: string, args: unknown) => client.sendCommandIfOpen(name, args),
    sendQuery: (name: string, args: unknown) => client.sendQuery(name, args),
    sendQueryIfOpen: (name: string, args: unknown) => client.sendQueryIfOpen(name, args),
    isConnected: () => client.isConnected(),
    onState: (listener: Parameters<WsClient["onState"]>[0]) => client.onState(listener),
  }), [client]);

  useEffect(() => trackWindowState(workspaceName, client), [workspaceName, client]);
  useEffect(() => workspaceName === "main" ? registerMainWorkspaceFocus() : undefined, [workspaceName]);

  return (
    <ThemeProvider commands={commands}>
      <ToastProvider>
        {perfOn && <PerfHud />}
        <EventToastBridge client={client} />
        <DrawingsSyncBridge store={stores.drawings} commands={commands} />
        <DrawingToolStylesSyncBridge store={stores.drawingToolStyles} commands={commands} />
        <OrderConfigProvider commands={commands}>
          <SoundConfigProvider commands={commands}>
            <ChartPreferencesProvider commands={commands}>
              <LockTradingPreferenceProvider commands={commands}>
                <ReconnectOverlay state={state}>
                  <AppShell workspaceName={workspaceName} stores={stores} scheduler={scheduler}
                    workspaceStore={workspaceStore} linkGroups={linkGroups} demandRegistry={demandRegistry} commands={commands}
                    engineState={state} onTransitionApplied={() => reannounceGate.onTransitionApplied()} />
                </ReconnectOverlay>
              </LockTradingPreferenceProvider>
            </ChartPreferencesProvider>
          </SoundConfigProvider>
        </OrderConfigProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
