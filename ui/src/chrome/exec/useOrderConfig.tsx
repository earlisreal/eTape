// Shared order-entry config: one provider, one source of truth. The settings
// modal (rendered by the order ticket) edits this config, and the hotkey engine
// (mounted once in AppShell) reads it to resolve hotkey→template bindings. Both
// call sites must see the same state, so this is a context provider rather than
// per-call-site useState — a local copy in each would leave the hotkey engine on
// a stale config after an edit made through the settings modal.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { AckMsg, VenueID } from "../../wire/contract";
import type { ConnState } from "../../wire/WsClient";
import { DEFAULT_ORDER_CONFIG, ORDER_CONFIG_KEY, normalizeOrderConfig, type OrderConfig } from "./actionTemplate";
import { openConfigSync, type ConfigSync } from "../../configSync";
import { withLock } from "../catalogs";
import { GLOBAL_CHART_RISK_KEY, normalizeGlobalChartRisk, validChartRiskValue, type ChartRiskMode, type GlobalChartRisk } from "./globalChartRisk";

interface Cmd {
  sendCommand(name: string, args: unknown): Promise<AckMsg>;
  onState?(listener: (state: ConnState) => void): () => void;
}
export interface OrderConfigApi {
  config: OrderConfig;
  loaded: boolean;
  save(next: OrderConfig): void;
  setActiveVenue(v: VenueID): void;
  globalRisk?: GlobalChartRisk;
  saveGlobalRisk(mode: ChartRiskMode, value: number): Promise<void>;
}

const Ctx = createContext<OrderConfigApi | null>(null);
const EMPTY_ORDER_CONFIG: OrderConfigApi = {
  config: normalizeOrderConfig(DEFAULT_ORDER_CONFIG), loaded: false,
  save: () => {}, setActiveVenue: () => {}, saveGlobalRisk: async () => {},
};

export function OrderConfigProvider({ commands, children }: { commands: Cmd; children: ReactNode }): JSX.Element {
  const [config, setConfig] = useState<OrderConfig>(() => normalizeOrderConfig(DEFAULT_ORDER_CONFIG));
  const [loaded, setLoaded] = useState(false);
  const syncRef = useRef<ConfigSync | null>(null);
  const [globalRisk, setGlobalRisk] = useState<GlobalChartRisk>();
  const riskSync = useRef<ConfigSync | null>(null);
  const riskRead = useRef(0);

  useEffect(() => {
    let connected = !commands.onState;
    const refresh = () => {
      if (!connected) return;
      const read = ++riskRead.current;
      void commands.sendCommand("GetConfig", { key: GLOBAL_CHART_RISK_KEY }).then((ack) => {
        if (read === riskRead.current && ack.status === "accepted") setGlobalRisk(normalizeGlobalChartRisk(ack.value));
      }).catch(() => {});
    };
    const sync = openConfigSync(GLOBAL_CHART_RISK_KEY, refresh);
    riskSync.current = sync;
    const unsubscribe = commands.onState?.((state) => {
      connected = state === "open";
      if (connected) refresh();
      else {
        riskRead.current++;
        setGlobalRisk(undefined);
      }
    });
    if (!unsubscribe) refresh();
    return () => {
      riskRead.current++;
      unsubscribe?.();
      sync.close();
      riskSync.current = null;
    };
  }, [commands]);

  const saveGlobalRisk = useCallback(async (mode: ChartRiskMode, value: number) => {
    if (!validChartRiskValue(mode, value)) throw new Error("Enter a valid risk amount.");
    await withLock("etape.global-chart-risk", async () => {
      const sync = riskSync.current;
      const current = await commands.sendCommand("GetConfig", { key: GLOBAL_CHART_RISK_KEY });
      if (current.status !== "accepted") throw new Error(current.reason || "Could not read Global Risk.");
      const previous = normalizeGlobalChartRisk(current.value);
      const next: GlobalChartRisk = { mode, values: { ...previous?.values, [mode]: value } };
      const ack = await commands.sendCommand("SetConfig", { key: GLOBAL_CHART_RISK_KEY, value: next });
      if (ack.status !== "accepted") throw new Error(ack.reason || "Could not save Global Risk.");
      const readback = await commands.sendCommand("GetConfig", { key: GLOBAL_CHART_RISK_KEY });
      const saved = readback.status === "accepted" ? normalizeGlobalChartRisk(readback.value) : undefined;
      if (saved?.mode !== mode || saved.values[mode] !== value) throw new Error("Could not verify the saved Global Risk.");
      if (sync !== riskSync.current) return;
      riskRead.current++;
      setGlobalRisk(saved);
      sync?.notify();
    });
  }, [commands]);

  useEffect(() => {
    let live = true;
    const refresh = () => {
      void commands.sendCommand("GetConfig", { key: ORDER_CONFIG_KEY }).then((ack) => {
        if (!live) return;
        if (ack.status === "accepted" && ack.value && typeof ack.value === "object") setConfig(normalizeOrderConfig(ack.value as OrderConfig));
        setLoaded(true);
      }).catch(() => { if (live) setLoaded(true); });
    };
    const sync = openConfigSync(ORDER_CONFIG_KEY, refresh);
    syncRef.current = sync;
    refresh();
    return () => {
      live = false;
      sync.close();
      if (syncRef.current === sync) syncRef.current = null;
    };
  }, [commands]);

  const save = useCallback((next: OrderConfig) => {
    setConfig(next);
    void commands.sendCommand("SetConfig", { key: ORDER_CONFIG_KEY, value: next }).then((ack) => {
      if (ack.status === "accepted") syncRef.current?.notify();
    }).catch(() => {});
  }, [commands]);
  const setActiveVenue = useCallback((v: VenueID) => setConfig((c) => {
    const next = { ...c, activeVenue: v };
    void commands.sendCommand("SetConfig", { key: ORDER_CONFIG_KEY, value: next }).then((ack) => {
      if (ack.status === "accepted") syncRef.current?.notify();
    }).catch(() => {});
    return next;
  }), [commands]);

  return <Ctx.Provider value={{ config, loaded, save, setActiveVenue, ...(globalRisk && { globalRisk }), saveGlobalRisk }}>{children}</Ctx.Provider>;
}

export function useOrderConfig(): OrderConfigApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useOrderConfig must be used within an OrderConfigProvider");
  return ctx;
}

// Optional form for panels which are also mounted in isolation in tests or
// lightweight embeds. The application provider remains the sole config owner.
export function useOptionalOrderConfig(): OrderConfigApi {
  return useContext(Ctx) ?? EMPTY_ORDER_CONFIG;
}
