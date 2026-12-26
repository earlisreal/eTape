// ui/src/chrome/panels/tv/ChartHeaderControls.tsx
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { Palette } from "../../../render/palette";
import { TIMEFRAMES } from "../../../render/chart/barBucket";
import type { IndicatorType } from "../../../render/chart/indicatorSeries";
import { IconIndicators, IconCamera, IconGear, IconTrend, IconCrosshair } from "./tvIcons";
import { IndicatorPickerPopover } from "./IndicatorPickerPopover";
import { HoverButton } from "../../controls/HoverButton";

export { TIMEFRAMES } from "../../../render/chart/barBucket";

const gap = 2;
const separatorWidth = 9;
const initialLayout = { dropdown: false, visibleTools: 0, pickerWidth: 0 };
// Keep hidden controls measurable, without reserving space or receiving focus.
const concealed: CSSProperties = { position: "absolute", visibility: "hidden" };

export interface ChartHeaderControlsProps {
  palette: Palette; timeframe: string;
  oneSecondAvailable?: boolean;
  onTimeframe: (tf: string) => void;
  onAddIndicator: (type: IndicatorType) => void; onScreenshot: () => void; onOpenSettings: () => void;
  volumeAvailable?: boolean;
  profileAvailable?: boolean;
  crosshairSyncEnabled: boolean; onToggleCrosshairSync: () => void; crosshairSyncDisabledReason?: string;
  drawingToolsVisible: boolean; onToggleDrawingTools: () => void;
}

// Replaces the retired TVToolbar. That component was a second, self-contained 38px
// strip inside the chart panel body (its own symbol button, TvChrome/TV_GEOM tokens).
// This one portals into PanelFrame's ledger-header slot (see headerSlot.ts) so
// timeframe/indicators/screenshot/settings sit in the SAME row as the symbol the
// header already shows — no separate symbol button here, and styled with the app
// Daylight-Ledger palette + sans font so it reads as chrome, not canvas.
export function ChartHeaderControls(
  { palette, timeframe, oneSecondAvailable = true, onTimeframe, onAddIndicator, onScreenshot, onOpenSettings, volumeAvailable = true, profileAvailable = true,
    crosshairSyncEnabled, onToggleCrosshairSync, crosshairSyncDisabledReason,
    drawingToolsVisible, onToggleDrawingTools }: ChartHeaderControlsProps,
): JSX.Element {
  const timeframes = oneSecondAvailable ? TIMEFRAMES : TIMEFRAMES.slice(1);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [layout, setLayout] = useState(initialLayout);
  const measuredLayout = useRef(initialLayout);
  const pendingFocus = useRef<"dropdown" | "row" | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const indicatorsBtnRef = useRef<HTMLButtonElement | null>(null);

  useLayoutEffect(() => {
    const toolbar = toolbarRef.current!;
    const row = rowRef.current!;
    const select = selectRef.current!;
    const tools = Array.from(toolbar.querySelectorAll<HTMLElement>("[data-chart-tool]"));

    const measure = () => {
      const width = toolbar.getBoundingClientRect().width;
      const pickerWidth = select.getBoundingClientRect().width;
      if (!width && !pickerWidth) return;
      const toolWidths = tools.map(tool => tool.getBoundingClientRect().width + gap);
      // Measure the full row against the space it would have with all tools in place.
      const toolsWidth = toolWidths.reduce((total, toolWidth) => total + toolWidth, separatorWidth + gap);
      const dropdown = row.getBoundingClientRect().width + toolsWidth > width;
      let used = pickerWidth + separatorWidth + gap;
      let visibleTools = 0;
      for (const toolWidth of toolWidths) {
        used += toolWidth;
        if (used > width) break;
        visibleTools++;
      }
      const previous = measuredLayout.current;
      if (previous.dropdown === dropdown && previous.visibleTools === visibleTools && previous.pickerWidth === pickerWidth) return;

      const active = document.activeElement;
      pendingFocus.current = null;
      if (dropdown && (row.contains(active) || tools.slice(visibleTools).some(tool => tool === active))) {
        pendingFocus.current = "dropdown";
      } else if (!dropdown && active === select) {
        pendingFocus.current = "row";
      }
      if (dropdown && visibleTools === 0) setPickerOpen(false);
      const next = { dropdown, visibleTools, pickerWidth };
      measuredLayout.current = next;
      setLayout(next);
    };

    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [toolbar, row, select, ...tools]) observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (layout !== measuredLayout.current) return;
    if (pendingFocus.current === "dropdown") selectRef.current?.focus();
    if (pendingFocus.current === "row") rowRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
    pendingFocus.current = null;
  }, [layout]);

  const toolFit = (index: number) => layout.dropdown && index >= layout.visibleTools ? concealed : undefined;
  const btn: CSSProperties = { display: "inline-flex", flex: "0 0 auto", alignItems: "center", gap: 4,
    padding: "1px 6px", border: "none", background: "transparent", borderRadius: 3,
    color: palette.textMuted, cursor: "pointer", fontSize: 11,
    fontFamily: '"IBM Plex Sans", system-ui, sans-serif', fontVariantNumeric: "tabular-nums" };
  const iconBtn: CSSProperties = { ...btn, padding: 3 };
  const timeframeSelect: CSSProperties = { ...btn, display: "block", width: "max-content", padding: "1px 4px", fontWeight: 700, color: palette.accent };

  return (
    <div ref={toolbarRef} className="chart-header-controls" style={{ position: "relative", display: "flex", alignItems: "center", gap,
      flex: "1 1 auto", width: "100%", minWidth: layout.pickerWidth, overflow: "hidden" }}>
      <div style={{ flex: "1 0 auto" }}>
        <div ref={rowRef} className="chart-header-timeframes" style={{ display: "flex", alignItems: "center", gap, width: "max-content",
          ...layout.dropdown && concealed }}>
          {timeframes.map((tf) => {
            const on = tf === timeframe;
            return (
              <HoverButton key={tf} type="button" aria-label={`timeframe ${tf}`} aria-pressed={on} onClick={() => onTimeframe(tf)}
                style={{ ...btn, fontWeight: on ? 700 : 500, color: on ? palette.accent : palette.textMuted }}
                hoverStyle={{ background: palette.surface, color: on ? palette.accent : palette.text }}>
                {tf}
              </HoverButton>
            );
          })}
        </div>
        <select ref={selectRef} aria-label="timeframe" value={timeframe}
          onChange={(e) => onTimeframe(e.currentTarget.value)} style={{ ...timeframeSelect, ...!layout.dropdown && concealed }}>
          {timeframes.map((tf) => <option key={tf} value={tf}>{tf}</option>)}
        </select>
      </div>
      {(!layout.dropdown || layout.visibleTools > 0) && (
        <div style={{ width: 1, height: 16, background: palette.border, marginInline: (separatorWidth - 1) / 2, flex: "0 0 auto" }} />
      )}
      <HoverButton data-chart-tool ref={indicatorsBtnRef} type="button" aria-label="indicators" title="Indicators" aria-haspopup="menu" aria-expanded={pickerOpen}
        onClick={() => setPickerOpen((v) => !v)} style={{ ...btn, ...toolFit(0) }} hoverStyle={{ background: palette.surface, color: palette.text }}>
        <IconIndicators size={13} /> <span className="chart-header-indicators-label">Indicators</span>
      </HoverButton>
      {pickerOpen && (
        <IndicatorPickerPopover palette={palette} anchor={indicatorsBtnRef.current} onClose={() => setPickerOpen(false)}
          onAdd={(t) => { onAddIndicator(t); setPickerOpen(false); }} volumeAvailable={volumeAvailable} profileAvailable={profileAvailable} />
      )}
      <HoverButton data-chart-tool type="button" aria-label="drawing tools" aria-pressed={drawingToolsVisible}
        title={drawingToolsVisible ? "Hide drawing tools" : "Show drawing tools"} onClick={onToggleDrawingTools}
        style={{ ...btn, fontWeight: drawingToolsVisible ? 700 : 500, color: drawingToolsVisible ? palette.accent : palette.textMuted, ...toolFit(1) }}
        hoverStyle={{ background: palette.surface, color: drawingToolsVisible ? palette.accent : palette.text }}>
        <IconTrend size={13} /> <span className="chart-header-drawings-label">Drawings</span>
      </HoverButton>
      <HoverButton data-chart-tool type="button" aria-label="Crosshair Sync" aria-pressed={crosshairSyncEnabled}
        title={crosshairSyncDisabledReason ?? `${crosshairSyncEnabled ? "Disable" : "Enable"} Crosshair Sync`}
        disabled={Boolean(crosshairSyncDisabledReason)} onClick={onToggleCrosshairSync}
        style={{ ...iconBtn, color: crosshairSyncEnabled ? palette.accent : palette.textMuted, ...toolFit(2) }}
        hoverStyle={{ background: palette.surface, color: crosshairSyncEnabled ? palette.accent : palette.text }}>
        <IconCrosshair size={14} />
      </HoverButton>
      <HoverButton data-chart-tool type="button" aria-label="screenshot" onClick={onScreenshot} style={{ ...iconBtn, ...toolFit(3) }}
        hoverStyle={{ background: palette.surface, color: palette.text }}><IconCamera size={14} /></HoverButton>
      <HoverButton data-chart-tool type="button" aria-label="chart settings" onClick={onOpenSettings} style={{ ...iconBtn, ...toolFit(4) }}
        hoverStyle={{ background: palette.surface, color: palette.text }}><IconGear size={14} /></HoverButton>
    </div>
  );
}
