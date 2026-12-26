// ui/src/chrome/panels/tv/TVDrawingRail.tsx
//
// Horizontal, draggable drawing toolbar floating over the chart. It defaults to
// the top-center of the host (clear of the legend text at the top-left) and can
// be dragged anywhere inside the host via the grip handle; the position is
// reported on drag end so the panel can persist it with the workspace.
//
// There is deliberately no "cursor" tool button: committing a drawing already
// reverts to select (TradingView behavior, interaction.ts), Esc cancels an armed
// tool, and re-clicking the armed tool's button toggles back to select.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { TV_FONT, TV_GEOM, type TvChrome } from "../../../render/chart/tvTheme";
import type { Tool } from "../../../render/chart/drawings/interaction";
import { IconGrip, IconTrend, IconHLine, IconExtended, IconRect, IconMeasure, IconEye, IconEyeOff, IconTrash } from "./tvIcons";
import { HoverButton } from "../../controls/HoverButton";
import { IconBell } from "./tvIcons";
import { Button } from "../../controls/Button";
import { Dialog } from "../../controls/Dialog";

export interface RailPos { x: number; y: number }

export interface TVDrawingRailProps {
  alertArmed?:boolean; onAlertTool?:()=>void;
  chrome: TvChrome; activeTool: Tool; hideAll: boolean; symbol: string;
  stylesReady: boolean;
  onSelectTool: (t: Tool) => void; onToggleHideAll: () => void;
  hasSelection: () => boolean; onDeleteSelection: () => void; onClearAll: () => void;
  initialPos?: RailPos | null; onPosChange?: (p: RailPos) => void;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

export function TVDrawingRail({ chrome, activeTool, hideAll, symbol, stylesReady, onSelectTool, onToggleHideAll, hasSelection, onDeleteSelection, onClearAll, initialPos, onPosChange,alertArmed,onAlertTool }: TVDrawingRailProps): JSX.Element {
  const [confirm, setConfirm] = useState(false);
  const [pos, setPos] = useState<RailPos | null>(() =>
    initialPos && Number.isFinite(initialPos.x) && Number.isFinite(initialPos.y) ? initialPos : null,
  );
  const railRef = useRef<HTMLDivElement | null>(null);
  const [bounds, setBounds] = useState<RailPos | null>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  const bare = symbol.replace(/^US\./, "");

  useLayoutEffect(() => {
    const rail = railRef.current;
    const host = rail?.parentElement;
    if (!rail || !host) return;

    const measure = () => {
      const hostRect = host.getBoundingClientRect();
      const railRect = rail.getBoundingClientRect();
      if (!hostRect.width || !hostRect.height || !railRect.width || !railRect.height) return;
      const x = Math.max(0, hostRect.width - railRect.width);
      const y = Math.max(0, hostRect.height - railRect.height);
      setBounds(current => current?.x === x && current.y === y ? current : { x, y });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    observer.observe(rail, { box: "border-box" });
    return () => observer.disconnect();
  }, []);

  const btn = (active: boolean): CSSProperties => ({ width: TV_GEOM.iconBtn, height: TV_GEOM.iconBtn, display: "grid",
    placeItems: "center", background: active ? chrome.hover : "transparent", border: "none", borderRadius: TV_GEOM.radius,
    color: active ? chrome.accent : chrome.text, cursor: "pointer",
    boxShadow: active ? `inset 0 0 0 1px ${chrome.accent}` : "none" });
  // Active tool hovers to a no-visual-op relative to its own active look (ring +
  // accent persist via the base `style` above); inactive tools get the plain
  // grey/text overlay. Never leave hoverStyle undefined — HoverButton's default
  // overlay is the *app* palette, which is wrong for the TV island.
  const toolHover = (active: boolean): CSSProperties => ({ background: chrome.hover, color: active ? chrome.accent : chrome.text });
  // Re-click of the armed tool disarms back to select — the only affordance for
  // it now that the explicit cursor button is gone.
  const toggleTool = (t: Tool, active: boolean) => onSelectTool(active ? "select" : t);
  const onTrash = () => { if (hasSelection()) onDeleteSelection(); else setConfirm(true); };

  // Grip drag: window-level move/up listeners for the drag's duration (NOT
  // setPointerCapture — capture throws NotFoundError for synthetic/automation
  // pointers with no "active pointer", and window listeners also keep the drag
  // alive when the cursor outruns the 14px grip). Position is clamped to the
  // host so the bar can't be lost off-canvas; only drag end reports upward
  // (persisting every mousemove would spam workspace saves).
  const cleanupDragRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanupDragRef.current?.(), []);
  const onGripDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rail = railRef.current;
    if (!rail) return;
    cleanupDragRef.current?.();
    const r = rail.getBoundingClientRect();
    const drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    dragRef.current = drag;
    let next: RailPos | null = null;
    const move = (ev: PointerEvent) => {
      const host = railRef.current?.parentElement;
      if (!railRef.current || !host) return;
      const hr = host.getBoundingClientRect();
      const rr = railRef.current.getBoundingClientRect();
      next = {
        x: clamp(ev.clientX - hr.left - drag.dx, 0, hr.width - rr.width),
        y: clamp(ev.clientY - hr.top - drag.dy, 0, hr.height - rr.height),
      };
      setPos(next);
    };
    const cleanup = () => {
      cleanupDragRef.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      dragRef.current = null;
    };
    const up = () => {
      cleanup();
      if (next) onPosChange?.(next);
    };
    const cancel = () => {
      cleanup();
      setPos(pos);
    };
    cleanupDragRef.current = cleanup;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    e.preventDefault();
  };

  // Keep the saved position so enlarging a panel restores the trader's placement.
  let place: CSSProperties = pos
    ? { top: pos.y, left: pos.x }
    : { top: 8, left: "50%", transform: "translateX(-50%)" };
  if (bounds) {
    place = {
      top: clamp(pos?.y ?? 8, 0, bounds.y),
      left: clamp(pos?.x ?? bounds.x / 2, 0, bounds.x),
    };
  }

  return (
    <div ref={railRef} data-drawing-ui="true" onPointerDown={(e) => e.stopPropagation()}
      style={{ position: "absolute", ...place, zIndex: 6, display: "flex", flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 2,
        width: "max-content", maxWidth: "100%", boxSizing: "border-box",
        background: chrome.surface, border: `1px solid ${chrome.border}`, borderRadius: TV_GEOM.radius, padding: 3,
        font: `${TV_GEOM.uiFont}px ${TV_FONT}`, boxShadow: "0 2px 10px rgba(0,0,0,.12)" }}>
      <div aria-label="move toolbar" title="Move toolbar" role="button" onPointerDown={onGripDown}
        style={{ width: 14, height: TV_GEOM.iconBtn, display: "grid", placeItems: "center", color: chrome.muted,
          cursor: dragRef.current ? "grabbing" : "grab", touchAction: "none" }}>
        <IconGrip size={14} />
      </div>

      {onAlertTool&&<HoverButton aria-label="price alert tool" title="Create price alert" aria-pressed={!!alertArmed} style={btn(!!alertArmed)} hoverStyle={toolHover(!!alertArmed)} onClick={onAlertTool}><IconBell size={16}/></HoverButton>}
      <HoverButton aria-label="trend line" title="Trend line" style={btn(activeTool === "trendline")} hoverStyle={toolHover(activeTool === "trendline")}
        disabled={!stylesReady}
        onClick={() => toggleTool("trendline", activeTool === "trendline")}><IconTrend size={16} /></HoverButton>
      <HoverButton aria-label="horizontal line" title="Horizontal line" style={btn(activeTool === "hline")} hoverStyle={toolHover(activeTool === "hline")}
        disabled={!stylesReady}
        onClick={() => toggleTool("hline", activeTool === "hline")}><IconHLine size={16} /></HoverButton>
      <HoverButton aria-label="extended line" title="Extended line" style={btn(activeTool === "extendedline")} hoverStyle={toolHover(activeTool === "extendedline")}
        disabled={!stylesReady}
        onClick={() => toggleTool("extendedline", activeTool === "extendedline")}><IconExtended size={16} /></HoverButton>
      <HoverButton aria-label="rectangle" title="Rectangle" style={btn(activeTool === "rect")} hoverStyle={toolHover(activeTool === "rect")}
        disabled={!stylesReady}
        onClick={() => toggleTool("rect", activeTool === "rect")}><IconRect size={16} /></HoverButton>
      <HoverButton aria-label="measure" title="Measure" style={btn(activeTool === "measure")} hoverStyle={toolHover(activeTool === "measure")}
        onClick={() => toggleTool("measure", activeTool === "measure")}><IconMeasure size={16} /></HoverButton>
      <div style={{ width: 1, height: 20, background: chrome.border, margin: "0 2px" }} />
      <HoverButton aria-label="hide all drawings" title={hideAll ? "Show all drawings" : "Hide all drawings"} aria-pressed={hideAll} style={btn(hideAll)} hoverStyle={toolHover(hideAll)} onClick={onToggleHideAll}>
        {hideAll ? <IconEyeOff size={16} /> : <IconEye size={16} />}
      </HoverButton>
      <HoverButton aria-label="delete" title="Clear all drawings" style={btn(false)} hoverStyle={toolHover(false)} onClick={onTrash}><IconTrash size={16} /></HoverButton>
      {confirm && (
        <Dialog title="Clear drawings" onClose={() => setConfirm(false)} width={320}
          footer={<>
            <Button onClick={() => setConfirm(false)}>Cancel</Button>
            <Button variant="danger" onClick={() => { setConfirm(false); onClearAll(); }}>Clear</Button> {/* confirm-external: the dialog asks for confirmation. */}
          </>}>
          <p>Clear all drawings for {bare}?</p>
        </Dialog>
      )}
    </div>
  );
}
