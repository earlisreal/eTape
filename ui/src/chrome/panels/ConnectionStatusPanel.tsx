import { OrderedColumnCells, TableColumnHeaders, TableSettingsGear, columnTableStyle, useTableWidths } from "./TableColumnControls";
import { tableColumnLayout, usePanelTableSettings, type TableColumn } from "./tableColumnLayout";
import { ColumnGroup } from "./ResizableColumns";
import { useSyncExternalStore } from "react";
import type { HealthStore } from "../../data/HealthStore";
import { useTheme } from "../ThemeProvider";
import type { Palette } from "../../render/palette";

const dotColor = (status: string, palette: Palette) =>
  status === "ok" ? palette.ok : status === "degraded" ? palette.warn : palette.danger;

const quotaDot = (state: string, palette: Palette) =>
  state === "exhausted" ? palette.danger
  : state === "low" || state === "foreign" ? palette.warn
  : palette.ok;

const LINK_COLUMNS: TableColumn[] = [
  { col: "link", label: "Link", defaultWidth: 115, required: true },
  { col: "latency", label: "Latency", defaultWidth: 75 },
  { col: "range", label: "Min/Avg/Max", defaultWidth: 100 },
];

export function ConnectionStatusPanel({ health, settings, onConfigChange }: { health: HealthStore; settings: Record<string, unknown>; onConfigChange: (patch: Record<string, unknown>) => void }): JSX.Element {
  const { palette } = useTheme();
  const state = useSyncExternalStore((cb) => health.subscribe(cb), () => health.getSnapshot());
  const columns = usePanelTableSettings(settings, onConfigChange);
  const layout = tableColumnLayout(columns.settings, columns.save, { id: "connection", label: "Link latency", columns: LINK_COLUMNS });
  const resize = useTableWidths(layout);
  return (
    <div style={{ padding: 10, fontSize: 12, color: palette.textMuted, height: "100%", boxSizing: "border-box" }}>
      <TableSettingsGear name="Connection" tables={[layout]} />
      <div className="table-column-viewport" style={{ height: "100%" }}>
        <table ref={resize.tableRef} style={{ ...columnTableStyle, minWidth: resize.totalWidth }}>
          <ColumnGroup columns={layout.visible} widths={resize.widths} />
          <thead><tr>
            <TableColumnHeaders layout={layout} resize={resize} style={column => ({ textAlign: column.col === "link" ? "left" : "right" })} />
          </tr></thead>
          <tbody>
            {state.links.map((l) => (
              <tr key={l.link} className="data-row">
                <OrderedColumnCells layout={layout}>
                  <td data-column="link" style={{ padding: "2px 8px" }}><span style={{ color: dotColor(l.status, palette) }}>●</span> {l.link}</td>
                  <td data-column="latency" style={{ textAlign: "right", padding: "2px 8px" }}>{l.ms === null ? "—" : `${l.ms} ms`}</td>
                  <td data-column="range" style={{ textAlign: "right", padding: "2px 8px", opacity: 0.6 }}>
                    {l.min === null ? "" : `${l.min}/${l.avg}/${l.max}`}
                  </td>
                </OrderedColumnCells>
              </tr>
            ))}
          </tbody>
        </table>
        {state.quota && (
          <div style={{ marginTop: 10, borderTop: `1px solid ${palette.border}`, paddingTop: 6 }}>
            <div className="data-row" style={{ display: "flex", justifyContent: "space-between", padding: "2px 8px" }}>
              <span>
                <span data-quota-dot style={{ color: quotaDot(state.quota.state, palette) }}>●</span> Sub quota
              </span>
              <span>{state.quota.subUsed}/{state.quota.subUsed + state.quota.subRemain} used</span>
              <span style={{ opacity: 0.7 }}>this eTape {state.quota.subOwn} · others {state.quota.subForeign}</span>
            </div>
            <div className="data-row" style={{ display: "flex", justifyContent: "space-between", padding: "2px 8px" }}>
              <span>
                <span data-quota-dot style={{ color: quotaDot(state.quota.histState, palette) }}>●</span> History
              </span>
              <span>{state.quota.histUsed}/{state.quota.histUsed + state.quota.histRemain} used</span>
              <span />
            </div>
          </div>
        )}
        <div style={{ marginTop: 10, borderTop: `1px solid ${palette.border}`, paddingTop: 6 }}>
          {state.events.slice(-50).reverse().map((e, i) => (
            // seq is per-source (Hub-owned sysEventSeq vs health.Poller's own
            // counter), so two events from different sources can share a seq;
            // fold in ts/kind/index so React never sees a duplicate key.
            <div key={`${e.ts}-${e.kind}-${e.seq}-${i}`} className="mono" style={{ display: "flex", gap: 8 }}>
              <span style={{ opacity: 0.5 }}>{e.ts}</span>
              <span style={{ opacity: 0.7 }}>{e.kind}</span>
              <span>{e.detail}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
