import { useCallback, useEffect, useRef, useState } from "react";
import type { MainGroup, RankSource } from "./MonitoringRanks";
import { focusMainWorkspace } from "./windows";
import type { LinkGroups } from "./linkGroups";
import type { PanelProps } from "./panels/registry";

const MAIN_LOAD = "etape.monitoring.main-load";
const CHANNEL = "etape.monitoring.ranks";
const SNAPSHOT_INTERVAL = 2000;
const SNAPSHOT_LEASE = 7000;

export function isMainGroup(value: unknown): value is MainGroup {
  return value === "red" || value === "blue" || value === "green" || value === "yellow";
}

export function loadInMain(group: MainGroup, symbol: string, commands: PanelProps["commands"], links: LinkGroups): void {
  try {
    localStorage.setItem(MAIN_LOAD, JSON.stringify({
      id: crypto.randomUUID(), group, symbol, expires: Date.now() + 15000,
    }));
  } catch {
    links.focus(group, symbol);
  }
  focusMainWorkspace(commands);
}

export function listenForMainLoads(links: LinkGroups): () => void {
  const consume = () => {
    let request: { group?: unknown; symbol?: unknown; expires?: number } | null;
    try {
      const raw = localStorage.getItem(MAIN_LOAD);
      if (!raw) return;
      request = JSON.parse(raw);
      if (localStorage.getItem(MAIN_LOAD) !== raw) return;
      localStorage.removeItem(MAIN_LOAD);
    } catch {
      return;
    }
    if (request && (request.expires ?? 0) > Date.now()
      && isMainGroup(request.group) && typeof request.symbol === "string" && request.symbol) {
      links.focus(request.group, request.symbol);
    }
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === MAIN_LOAD && event.newValue) consume();
  };
  window.addEventListener("storage", onStorage);
  consume();
  return () => window.removeEventListener("storage", onStorage);
}

type Message =
  | { kind: "snapshot"; source: RankSource | null }
  | { kind: "request" }
  | { kind: "reveal"; workspace: string; panel: string; symbol: string; id: string }
  | { kind: "revealed"; id: string; ok: boolean };

export function useMonitoringSource(
  workspace: string,
  monitoring: boolean,
  source: RankSource | null,
  revealLocal: (panel: string, symbol: string, isCurrent: () => boolean) => Promise<boolean>,
): { external: RankSource | null; revealExternal: (source: RankSource, symbol: string) => Promise<boolean | undefined> } {
  const [external, setExternal] = useState<RankSource | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const current = useRef({ source, revealLocal });
  useEffect(() => { current.current = { source, revealLocal }; }, [source, revealLocal]);
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const bus = new BroadcastChannel(CHANNEL);
    channel.current = bus;
    let lease: ReturnType<typeof setTimeout> | undefined;
    let currentExternal: RankSource | null = null;
    const publish = () => bus.postMessage({ kind: "snapshot", source: current.current.source } satisfies Message);
    bus.onmessage = ({ data }: MessageEvent<Message>) => {
      if (!monitoring && data.kind === "snapshot") {
        clearTimeout(lease);
        const next = data.source?.workspace === workspace ? data.source : null;
        currentExternal = next;
        setExternal((previous) => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
        if (next) lease = setTimeout(() => {
          currentExternal = null;
          setExternal(null);
        }, SNAPSHOT_LEASE);
      }
      if (monitoring && data.kind === "request") publish();
      if (!monitoring && data.kind === "reveal" && data.workspace === workspace) {
        const isCurrent = () => currentExternal?.panel === data.panel
          && currentExternal.ranks.some(([symbol]) => symbol === data.symbol);
        void current.current.revealLocal(data.panel, data.symbol, isCurrent).then((ok) => {
          if (channel.current === bus) bus.postMessage({ kind: "revealed", id: data.id, ok } satisfies Message);
          if (ok) window.focus();
        });
      }
    };
    const timer = monitoring ? setInterval(publish, SNAPSHOT_INTERVAL) : undefined;
    if (!monitoring) bus.postMessage({ kind: "request" } satisfies Message);
    return () => {
      clearTimeout(lease);
      clearInterval(timer);
      if (monitoring) bus.postMessage({ kind: "snapshot", source: null } satisfies Message);
      bus.close();
      channel.current = null;
    };
  }, [monitoring, workspace]);
  useEffect(() => {
    if (monitoring) channel.current?.postMessage({ kind: "snapshot", source } satisfies Message);
  }, [monitoring, source]);

  const revealExternal = useCallback((target: RankSource, symbol: string): Promise<boolean | undefined> => {
    const bus = channel.current;
    if (!bus) return Promise.resolve(undefined);
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const finish = (result: boolean | undefined) => {
        clearTimeout(timeout);
        bus.removeEventListener("message", receive);
        resolve(result);
      };
      const receive = ({ data }: MessageEvent<Message>) => {
        if (data.kind === "revealed" && data.id === id) finish(data.ok);
      };
      const timeout = setTimeout(() => finish(undefined), 1300);
      bus.addEventListener("message", receive);
      bus.postMessage({ kind: "reveal", workspace: target.workspace, panel: target.panel, symbol, id } satisfies Message);
    });
  }, []);
  return { external, revealExternal };
}
