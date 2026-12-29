import { describe, it, expect, vi } from "vitest";
import { WorkspaceStore, type Workspace } from "./workspace";
import { buildMonitoringWorkspace } from "./presets";
import { structuralWorkspace } from "./backup";

function fakeClient() {
  const calls: Array<{ name: string; args: unknown }> = [];
  return {
    calls,
    sendCommand: vi.fn(async (name: string, args: unknown) => { calls.push({ name, args }); return { status: "accepted" }; }),
  };
}

describe("WorkspaceStore", () => {
  it("drops retired chart profiles while preserving the saved workspace", async () => {
    const volume = { instanceId: "chart:VOLUME", type: "VOLUME", params: {}, hidden: true };
    const ema = { instanceId: "ema", type: "EMA", params: { period: 12 }, styles: { line: { color: "#123456" } } };
    const chart = { id: "chart", panelId: "chart", group: "red" as const,
      settings: { timeframe: "1m", chartIndicatorModelVersion: 1, indicators: [volume, ema] } };
    const watchlist = { id: "watchlist", panelId: "watchlist", group: null, settings: {} };
    const expected: Workspace = { name: "main", layoutVersion: 8, layout: null,
      groups: { red: "US.AAPL" }, panels: [chart, watchlist] };
    const old = { ...expected, panels: [{ ...chart, settings: { ...chart.settings, indicators: [
      { instanceId: "profile", type: "VOLUME_PROFILE", params: { rows: 100 } }, volume,
      { instanceId: "hidden-profile", type: "VOLUME_PROFILE", params: {}, hidden: true }, ema,
    ] } }, watchlist] };
    let saved: Workspace = old;
    const client = { sendCommand: vi.fn(async (name: string, args: unknown) => {
      if (name === "GetConfig") return { status: "accepted", value: saved };
      saved = (args as { value: Workspace }).value;
      return { status: "accepted" };
    }) };
    const store = new WorkspaceStore(client);
    const loaded = await store.load("main");
    expect(loaded).toEqual(expected);
    await store.saveNow(loaded);
    expect(saved).toEqual(expected);
    const reopened = await store.load("main");
    expect(reopened).toEqual(expected);
    expect(structuralWorkspace(reopened).panels).toEqual(expected.panels);
  });

  it("preserves a source switch during a queued workspace layout save", async () => {
    const seed = buildMonitoringWorkspace();
    let stored = seed;
    const client = {
      sendCommand: vi.fn(async (name: string, args: unknown) => {
        if (name === "GetConfig") return { status: "accepted", value: stored };
        stored = (args as { value: Workspace }).value;
        return { status: "accepted" };
      }),
    };
    const owner = new WorkspaceStore(client);
    const layout = { ...seed, groups: { red: "US.MSFT" } };
    owner.save(layout);
    await owner.saveNow({ ...layout, scannerSync: { enabled: true, sourceKind: "watchlist" } });
    await owner.flush();
    expect(stored.scannerSync).toEqual({ enabled: true, sourceKind: "watchlist" });
    expect(stored.groups).toEqual({ red: "US.MSFT" });
  });
  it("returns a blank workspace when no doc is saved", async () => {
    const client = { sendCommand: vi.fn().mockResolvedValue({ status: "accepted", value: null }) };
    const store = new WorkspaceStore(client);
    const ws = await store.load("main");
    expect(ws).toEqual({ name: "main", layoutVersion: 8, panels: [], layout: null });
  });

  it("opens a workspace that contained only Screener as empty", async () => {
    const old: Workspace = {
      name: "main", layoutVersion: 8, groups: { red: "US.AAPL" },
      panels: [{ id: "screener-1", panelId: "screener", group: "red", settings: {} }],
      layout: { grid: { root: { type: "branch", data: [] } } },
    };
    const client = { sendCommand: vi.fn().mockResolvedValue({ status: "accepted", value: old }) };
    await expect(new WorkspaceStore(client).load("main")).resolves.toEqual({ ...old, panels: [], layout: null });
    expect(client.sendCommand).toHaveBeenCalledTimes(1);
  });

  it("debounces saves into a single config write", async () => {
    vi.useFakeTimers();
    const client = fakeClient();
    const store = new WorkspaceStore(client, 50);
    const ws = { name: "main", layoutVersion: 8, panels: [], layout: null };
    store.save({ ...ws });
    store.save({ ...ws });
    store.save({ ...ws });
    expect(client.calls.filter((c) => c.name === "SetConfig")).toHaveLength(0);
    vi.advanceTimersByTime(60);
    await store.flush();
    const setConfigCalls = client.calls.filter((c) => c.name === "SetConfig");
    expect(setConfigCalls).toHaveLength(1);
    expect(setConfigCalls[0].args).toEqual({ key: "workspace.main", value: ws });
    vi.useRealTimers();
  });

  it("keeps pending writes for different workspace identities independent", async () => {
    vi.useFakeTimers();
    try {
      const client = fakeClient();
      const store = new WorkspaceStore(client, 50);
      store.save({ name: "source", layoutVersion: 8, panels: [], layout: null });
      store.save({ name: "monitoring", layoutVersion: 8, panels: [], layout: null });

      await store.flush();

      expect(client.calls.filter((c) => c.name === "SetConfig").map((c) => c.args)).toEqual([
        { key: "workspace.source", value: { name: "source", layoutVersion: 8, panels: [], layout: null } },
        { key: "workspace.monitoring", value: { name: "monitoring", layoutVersion: 8, panels: [], layout: null } },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resets an unmarked workspace once and persists the current blank version", async () => {
    let stored: unknown = {
      name: "main", panels: [{ id: "old", panelId: "chart", group: "red", settings: {} }],
      layout: { stale: true }, groups: { red: "US.AAPL" }, linkVenues: { red: "alpaca" },
    };
    const client = {
      sendCommand: vi.fn(async (name: string, args: unknown) => {
        if (name === "GetConfig") return { status: "accepted", value: stored };
        if (name === "SetConfig") { stored = (args as { value: unknown }).value; return { status: "accepted" }; }
        return { status: "accepted" };
      }),
    };
    const store = new WorkspaceStore(client);

    await expect(store.load("main")).resolves.toEqual({ name: "main", layoutVersion: 8, panels: [], layout: null });
    expect(client.sendCommand).toHaveBeenCalledTimes(2);
    expect(stored).toEqual({ name: "main", layoutVersion: 8, panels: [], layout: null });

    await expect(store.load("main")).resolves.toEqual(stored);
    expect(client.sendCommand).toHaveBeenCalledTimes(3);
  });

  it("seeds Monitoring only when its workspace document is missing", async () => {
    const client = fakeClient();
    const seed = buildMonitoringWorkspace();
    const store = new WorkspaceStore(client);

    await expect(store.load("monitoring", seed)).resolves.toBe(seed);
    expect(client.calls).toEqual([
      { name: "GetConfig", args: { key: "workspace.monitoring" } },
      { name: "SetConfig", args: { key: "workspace.monitoring", value: seed } },
    ]);
  });

  it("preserves an existing Monitoring workspace instead of reseeding it", async () => {
    const existing = { ...buildMonitoringWorkspace(), panels: [{ id: "custom", panelId: "chart", group: null, settings: { timeframe: "D" } }] };
    const client = { sendCommand: vi.fn(async (name: string) => name === "GetConfig" ? { status: "accepted", value: existing } : { status: "accepted" }) };
    const store = new WorkspaceStore(client);

    await expect(store.load("monitoring", buildMonitoringWorkspace())).resolves.toBe(existing);
    expect(client.sendCommand).toHaveBeenCalledTimes(1);
  });
});
