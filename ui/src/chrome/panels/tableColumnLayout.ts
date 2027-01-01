import { useRef, useState } from "react";
import type { PanelProps } from "./registry";
import type { ResizableColumn } from "./ResizableColumns";
import type { SortState } from "../sortColumns";

export type TableColumn = ResizableColumn & {
  title?: string | undefined;
  headerLabel?: string;
  settingsLabel?: string | undefined;
  required?: boolean;
  fixed?: "first" | "last" | undefined;
  sortable?: boolean;
};

type Layout = { order: string[]; hidden: string[]; widths: Record<string, number> };
export type TableDefinition<C extends TableColumn = TableColumn> = {
  id: string;
  label: string;
  columns: readonly C[];
  available?: readonly C[];
  legacy?: { order?: unknown; hidden?: unknown; widths?: unknown };
};
type Settings = PanelProps["config"]["settings"];
const EMPTY_WIDTHS: Record<string, number> = {};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

// Dockview keeps each panel's original config. Keep a live settings snapshot so
// inactive Account tables get their latest layout and sort when they mount.
export function usePanelTableSettings(initial: Settings, onChange: PanelProps["onConfigChange"]) {
  const [settings, setSettings] = useState(initial);
  const current = useRef(settings);
  const patch = (change: Settings) => {
    current.current = { ...current.current, ...change };
    setSettings(current.current);
    onChange(change);
  };
  const save = (id: string, layout: Layout | Record<string, never>) => {
    patch({ columnLayouts: { ...record(current.current.columnLayouts), [id]: layout } });
  };
  return { settings, patch, save };
}

export function tableColumnLayout<C extends TableColumn>(
  settings: Settings, save: (id: string, layout: Layout | Record<string, never>) => void,
  definition: TableDefinition<C>,
) {
  const { id, columns, available = columns, legacy } = definition;
  const saved = record(settings.columnLayouts)[id];
  const source = saved === undefined ? legacy ?? {} : record(saved);
  const byId = new Map(columns.map(column => [column.col, column]));
  const first = columns.filter(column => column.fixed === "first").map(column => column.col);
  const last = columns.filter(column => column.fixed === "last").map(column => column.col);
  const movable = columns.filter(column => !column.fixed).map(column => column.col);
  const ordered = Array.isArray(source.order) ? source.order.filter((value): value is string => movable.includes(value)) : [];
  const order = [...first, ...new Set([...ordered, ...movable]), ...last];
  const enabled = new Map(available.map(column => [column.col, column]));
  const options = order.flatMap(id => enabled.get(id) ?? []);
  const hidden = Array.isArray(source.hidden) ? [...new Set(source.hidden.filter((value): value is string => {
    const column = byId.get(value);
    return column !== undefined && !column.required && !column.fixed;
  }))] : [];
  // Retain the saved map's identity for the resize gesture, even when a live
  // quote causes the table to render. The width solver clamps each visible ID.
  const widths = source.widths && typeof source.widths === "object" && !Array.isArray(source.widths)
    ? source.widths as Record<string, number> : EMPTY_WIDTHS;
  const visible = options.filter(column => !hidden.includes(column.col));
  const write = (next: Partial<Layout>) => {
    const validWidths = Object.fromEntries(Object.entries(next.widths ?? widths).filter(([key, value]) =>
      byId.has(key) && typeof value === "number" && Number.isFinite(value) && value > 0));
    save(id, { order, hidden, ...next, widths: validWidths });
  };
  return {
    id, label: definition.label, options, visible, widths, hidden,
    toggle: (col: string) => write({ hidden: hidden.includes(col) ? hidden.filter(value => value !== col) : [...hidden, col] }),
    resize: (values: Record<string, number>) => write({ widths: { ...widths, ...values } }),
    reset: () => save(id, {}),
    move: (col: string, target: { column: string; side: "before" | "after" }) => {
      const shown = visible.filter(column => !column.fixed).map(column => column.col);
      const from = shown.indexOf(col);
      const to = shown.indexOf(target.column);
      if (from < 0 || to < 0 || from === to) return;
      const insertion = to + Number(target.side === "after") - Number(from < to);
      if (insertion === from) return;
      const slots = new Set(shown);
      shown.splice(from, 1);
      shown.splice(insertion, 0, col);
      let next = 0;
      write({ order: order.map(value => slots.has(value) ? shown[next++] : value) });
    },
  };
}

export type ColumnLayout = ReturnType<typeof tableColumnLayout>;
export type ColumnSettingsTable = ColumnLayout & {
  sort?: SortState;
  restoreSort?: (() => void) | undefined;
  restoreSortLabel?: string;
};
