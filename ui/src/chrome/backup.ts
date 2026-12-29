// Settings export/import: lets a user save their panel layout and/or order-
// template hotkeys as a single JSON file, and restore either (or both) later
// — same machine or a fresh one. Pure module, no React/DOM, so every rule
// here (envelope shape, id regeneration, activeVenue scrubbing) is directly
// unit-testable; BackupSection.tsx (Task 2) is a thin UI shell around this.
import { CRYPTO_MONITORING_WORKSPACE_ID, WORKSPACE_LAYOUT_VERSION, isCurrentWorkspace, withoutScreenerPanels, withoutVolumeProfiles, type PanelConfig, type Workspace } from "./workspace";
import { normalizeChartBinding, normalizeOrderConfig, type ActionTemplate, type HotkeyDeckConfig, type OrderConfig } from "./exec/actionTemplate";

export const SETTINGS_EXPORT_VERSION = 1;

// `hotkeys` carries templates and the embedded Deck Layout, never
// `activeVenue` — the active venue is which broker *this* install currently
// has selected, not something that should follow a hotkey set to another
// machine (or come back on import and silently switch venues here).
export interface SettingsExport {
  app: "eTape";
  kind: "settings-export";
  version: number;
  exportedAt: string;
  layout?: Workspace;
  hotkeys?: { templates: ActionTemplate[]; hotkeyDeck?: HotkeyDeckConfig };
}

// Layout files describe structure, not the trader's current watchlist. Copy
// only the workspace data that is portable; never mutate the live document.
export function structuralWorkspace(workspace: Workspace): Workspace {
  const panels = workspace.panels.map((panel) => {
    const settings = { ...panel.settings };
    delete settings.symbol;
    if (panel.panelId === "scanner-history") delete settings.scannerHistoryPanelId;
    return { ...panel, settings };
  });
  const linkMarkets = structuredClone(workspace.linkMarkets);
  for (const memory of Object.values(linkMarkets ?? {})) delete memory.symbols;
  return {
    ...workspace,
    panels,
    ...(workspace.groups === undefined ? {} : { groups: {} }),
    ...(linkMarkets === undefined ? {} : { linkMarkets }),
    ...(workspace.scannerSync === undefined ? {} : { scannerSync: { enabled: workspace.scannerSync.enabled } }),
  };
}

export function buildExport(
  sel: { layout: boolean; hotkeys: boolean },
  src: { workspace: Workspace; orderConfig: OrderConfig },
): SettingsExport {
  const out: SettingsExport = {
    app: "eTape",
    kind: "settings-export",
    version: SETTINGS_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
  };
  if (sel.layout) out.layout = structuralWorkspace(src.workspace);
  if (sel.hotkeys) {
    out.hotkeys = {
      templates: src.orderConfig.templates,
      ...(src.orderConfig.hotkeyDeck !== undefined ? { hotkeyDeck: src.orderConfig.hotkeyDeck } : {}),
    };
  }
  return out;
}

// Never throws: JSON.parse is guarded, and every shape check below is a
// plain comparison. Callers (the settings UI) render `error` directly, so it
// always describes what was wrong, not just "invalid".
export function parseImport(text: string): { ok: true; data: SettingsExport } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "That file isn't valid JSON." };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: "That file isn't a settings export (expected a JSON object)." };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.kind !== "settings-export") {
    return { ok: false, error: `That file isn't a settings export (kind was ${JSON.stringify(obj.kind ?? null)}).` };
  }
  if (obj.app !== "eTape") {
    return { ok: false, error: `That file wasn't exported from eTape (app was ${JSON.stringify(obj.app ?? null)}).` };
  }
  return { ok: true, data: obj as unknown as SettingsExport };
}

// The imported doc's own `name` is whatever workspace it happened to be
// exported from — importing must always land under the *current* workspace
// (so `?workspace=foo` keeps saving as `workspace.foo`), never rename it.
// Also reconciles the imported workspace against its own grid: if the file's
// `panels` exceed what's actually placed in `layout`, the extras are dropped,
// so already-ghosted exports are healed on import.
export function prepareImportedWorkspace(imported: Workspace, currentName: string): Workspace {
  const workspace = withoutVolumeProfiles(withoutScreenerPanels({ ...imported, name: currentName }));
  if (workspace.scannerSync && (currentName !== CRYPTO_MONITORING_WORKSPACE_ID || workspace.scannerSync.sourceKind === "watchlist")) {
    workspace.scannerSync = { enabled: workspace.scannerSync.enabled };
  }
  workspace.panels = workspace.panels.map((panel) => {
    if (panel.panelId !== "scanner-history" || panel.settings.scannerHistoryPanelId === undefined) return panel;
    const settings = { ...panel.settings };
    delete settings.scannerHistoryPanelId;
    return { ...panel, settings };
  });
  return reconcileToGrid(workspace, workspace.layout);
}

export function applyPanelConstraintsToLayout(
  layout: unknown,
  panelConfigs: readonly Pick<PanelConfig, "id" | "panelId">[],
  panelDefs: Record<string, { minimumWidth?: number; title?: string }>,
): unknown {
  if (typeof layout !== "object" || layout === null || Array.isArray(layout)) return layout;
  const serialized = layout as { panels?: unknown };
  if (typeof serialized.panels !== "object" || serialized.panels === null || Array.isArray(serialized.panels)) return layout;

  const configById = new Map(panelConfigs.map((config) => [config.id, config]));
  let changed = false;
  const panels = Object.fromEntries(Object.entries(serialized.panels).map(([id, panel]) => {
    if (typeof panel !== "object" || panel === null || Array.isArray(panel)) return [id, panel];
    const panelId = configById.get(id)?.panelId ?? "";
    const def = panelDefs[panelId];
    const title = panelId === "crypto-scanner" || panelId === "scanner-history" ? def?.title : undefined;
    const minimumWidth = def?.minimumWidth;
    if (title === undefined && minimumWidth === undefined) return [id, panel];
    changed = true;
    return [id, { ...panel, ...(title !== undefined && { title }), ...(minimumWidth !== undefined && { minimumWidth }) }];
  }));
  return changed ? { ...layout, panels } : layout;
}

function walkGroupPanelIds(group: unknown, visit: (id: string) => void): void {
  const views = (group as { views?: unknown } | null)?.views;
  if (Array.isArray(views)) for (const id of views) if (typeof id === "string") visit(id);
}

// Follow the group's views rather than the separate panel metadata map, which
// can also contain unplaced panels.
function walkGridPanelIds(layout: unknown, visit: (id: string) => void): void {
  const grid = (layout as { grid?: { root?: unknown } } | null)?.grid;
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const n = node as { type?: string; data?: unknown };
    if (n.type === "leaf") {
      walkGroupPanelIds(n.data, visit);
    } else if (n.type === "branch" && Array.isArray(n.data)) {
      for (const child of n.data) walk(child);
    }
  };
  walk(grid?.root);
}

export function collectPanelIds(layout: unknown): Set<string> {
  const ids = new Set<string>();
  const visit = (id: string) => { ids.add(id); };
  walkGridPanelIds(layout, visit);
  if (!isRecord(layout)) return ids;
  for (const groups of [layout.floatingGroups, layout.popoutGroups]) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      if (!isRecord(group)) continue;
      walkGridPanelIds(group, visit);
      walkGroupPanelIds(group.data, visit);
    }
  }
  if (isRecord(layout.edgeGroups)) {
    for (const edge of Object.values(layout.edgeGroups)) {
      if (isRecord(edge)) walkGroupPanelIds(edge.group, visit);
    }
  }
  return ids;
}

/** Return panel ids in Dockview's serialized left-to-right, top-to-bottom order. */
export function orderedPanelIds(layout: unknown): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  walkGridPanelIds(layout, (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  });
  return ids;
}

// A grid's root node is well-formed exactly when it matches one of the two
// shapes `collectPanelIds`'s own walk understands: a leaf with an array
// `data.views`, or a branch with an array `data` of child nodes. Anything
// else (missing, non-object, wrong `type`, or the right `type` with the
// wrong `data` shape) is malformed. `reconcileToGrid` must treat malformed
// the same as "no grid at all" — `collectPanelIds` returns an empty id set
// for malformed input too (by design, so it never throws), and that empty
// set is indistinguishable from a well-formed grid that legitimately places
// zero panels. Checking the root's own shape (rather than trusting an empty
// result) is what tells the two apart.
function isWellFormedGridRoot(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const n = node as { type?: string; data?: unknown };
  if (n.type === "leaf") return Array.isArray((n.data as { views?: unknown } | null)?.views);
  if (n.type === "branch") return Array.isArray(n.data);
  return false;
}

// Pin `base`'s panel list to what Dockview actually places in `layout` — the
// single reconciliation point used by both export (against the LIVE dockview grid)
// and import (against the FILE's grid), so a panel with no grid placement ("ghost")
// never survives either path. No-op if `layout.grid.root` isn't a well-formed node
// (see `isWellFormedGridRoot`) — nothing valid to reconcile against, so don't
// destroy `base.panels` on an absent/malformed layout. Deliberately does NOT treat
// an empty collected-id set as proof of malformation: a well-formed grid that
// legitimately places zero panels (e.g. an exported empty workspace) must still
// filter `base.panels` down to `[]`, same as any other real reconciliation result.
export function reconcileToGrid(base: Workspace, layout: unknown): Workspace {
  if (!isPresentLayout(layout as SettingsExport["layout"])) return base;
  const grid = (layout as Record<string, unknown>).grid;
  const root = typeof grid === "object" && grid !== null ? (grid as { root?: unknown }).root : undefined;
  if (!isWellFormedGridRoot(root)) return base;
  const ids = collectPanelIds(layout);
  return { ...base, layout, panels: base.panels.filter((p) => ids.has(p.id)) };
}

// parseImport only validates the top-level envelope (kind/app) — it does NOT
// check that `layout` has the right inner shape. A hand-edited or partially-
// truncated file can carry a `layout` that isn't an object; that must be
// treated as "no layout present" rather than crashing a caller's downstream
// spread/`.map` calls. Exported (moved from BackupSection.tsx) so both the
// Settings import path and the empty-workspace import path share one guard.
export function isPresentLayout(layout: SettingsExport["layout"]): layout is Workspace {
  return typeof layout === "object" && layout !== null && !Array.isArray(layout);
}

export function isCurrentLayout(layout: SettingsExport["layout"]): layout is Workspace {
  return isCurrentWorkspace(layout) && layout.layoutVersion === WORKSPACE_LAYOUT_VERSION;
}

// Every imported template gets a freshly minted id. Regenerating (rather
// than keeping the exported id) matters because imported templates land
// alongside whatever already exists on this machine — OrderSettingsSection's
// own `uid()` is length-based and would collide once these are appended to
// the current array. crypto.randomUUID() is already how the rest of the app
// mints ids (AppShell panel ids, chart drawing ids, venue credential ids),
// so reuse it here instead of inventing another scheme. `activeVenue` always
// comes from the running app, never the imported file (it's machine-
// specific). normalizeOrderConfig is the single migration point for
// templates entering the app from anywhere, so imported ones go through it
// too.
export function prepareImportedOrderConfig(
  imported: { templates: ActionTemplate[]; hotkeyDeck?: unknown },
  current: OrderConfig,
): OrderConfig {
  const idMap = new Map<string, string>();
  const templates = imported.templates.map((t) => {
    const id = crypto.randomUUID();
    if (!idMap.has(t.id)) idMap.set(t.id, id);
    return { ...t, id };
  });
  const remappedDeck = remapImportedDeck(imported.hotkeyDeck, idMap);
  const next = {
    templates,
    activeVenue: current.activeVenue,
    ...(remappedDeck !== undefined ? { hotkeyDeck: remappedDeck } : {}),
  } as OrderConfig;
  return normalizeOrderConfig(next);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function remapImportedDeck(raw: unknown, idMap: Map<string, string>): unknown {
  if (!isRecord(raw) || !Array.isArray(raw.rows)) return raw;
  return {
    ...raw,
    rows: raw.rows.map((row) => Array.isArray(row)
      ? row.map((id) => typeof id === "string" ? idMap.get(id) : undefined).filter((id): id is string => id !== undefined)
      : row),
  };
}

// Mirrors the dupes/isDup/hasConflict shape in OrderSettingsSection.tsx —
// same "which hotkey combos are claimed more than once" question, asked here
// against an about-to-be-imported template set instead of the live editor's.
export function detectHotkeyConflicts(templates: ActionTemplate[]): string[] {
  const combos = templates.map((t) => t.hotkey ?? "").filter((c) => c !== "");
  return [...new Set(combos.filter((c, i) => combos.indexOf(c) !== i))];
}

export function detectChartBindingConflicts(templates: ActionTemplate[]): string[] {
  const bindings = templates.flatMap((template) => {
    if (template.kind !== "place" || (template.type !== "STOP_LIMIT" && template.type !== "LIMIT_IF_TOUCHED")) return [];
    const binding = normalizeChartBinding(template.chartBinding);
    return binding ? [binding] : [];
  });
  return [...new Set(bindings.filter((binding, i) => bindings.indexOf(binding) !== i))];
}
