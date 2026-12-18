// Task 11 history: this was OrderSettingsModal (a standalone overlay). Since the
// settings unification it is a plain section body embedded in SettingsModal's
// "Orders & hotkeys" tab. This revision (production redesign) replaces the dense
// grid table with a card-per-template editor: every template parameter is still
// editable — including price offset (value + $/%, now with a ±0.05 stepper) and
// sizing amount (now with a mode-aware stepper, clamped to 100 for the three
// percent-based sizing modes) — and management templates can still be created.
//
// Cards render in `templates` array order (not grouped by kind) so that
// getAllByTitle("remove") stays in insertion order — addPlace/addManage always
// append to the end of the array, and a card-layout regrouped by kind would
// reorder a newly-added card ahead of the other kind's trailing cards, breaking
// the "last remove button = most recently added template" invariant the
// stale-raw-edit-on-reused-id regression test relies on.
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type DragEvent } from "react";
import { useTheme } from "../ThemeProvider";
import { FONTS, type Palette } from "../../render/palette";
import { HoverButton } from "../controls/HoverButton";
import { Button } from "../controls/Button";
import { Dialog } from "../controls/Dialog";
import { SettingsActions } from "../SettingsActions";
import type { AckMsg, Side, OrderType, TIF, OrderSession } from "../../wire/contract";
import type { ToastApi } from "../Toast";
import type { ExecStore } from "../../data/ExecStore";
import type { PriceSource, PriceOffsetUnit } from "./priceSource";
import type { SizingSpec, SizingMode } from "./sizing";
import {
  CHART_BINDINGS, DEFAULT_TEMPLATES, MANAGEMENT_ACTIONS, defaultLeverageCap, nextTemplateId, normalizeOrderConfig, type ActionTemplate, type ChartBinding, type DeckColor, type ManagementAction,
  type PerpetualRiskLeverage,
  candleOffsetTicks, type HotkeyDeckConfig, type OrderConfig, type PlaceOrderTemplate, type RiskEntryTemplate,
} from "./actionTemplate";
import { normalizeCombo } from "./hotkeys";
import { Keycap } from "./Keycap";
import { StepField } from "./StepField";
import {TrailEditor} from "./TrailEditor";
import {newTrailConfig} from "./trailing";

interface PendingAcknowledgements {
  keys: Set<string>;
  listeners: Set<() => void>;
}
type HeldAckKind = "STOP_LIMIT" | "LIMIT_IF_TOUCHED";
const ackKey = (venue: string, kind: HeldAckKind) => `${venue}|${kind}`;

const pendingAcknowledgementsByExec = new WeakMap<ExecStore, PendingAcknowledgements>();
const acknowledgementSnapshotByExec = new WeakMap<ExecStore, Map<string, number>>();
const noPendingAcknowledgements = new Set<string>();

function pendingAcknowledgements(exec: ExecStore): PendingAcknowledgements {
  let state = pendingAcknowledgementsByExec.get(exec);
  if (!state) {
    state = { keys: new Set(), listeners: new Set() };
    pendingAcknowledgementsByExec.set(exec, state);
  }
  return state;
}

function publishPendingAcknowledgements(exec: ExecStore, keys: Set<string>): void {
  const state = pendingAcknowledgements(exec);
  state.keys = keys;
  state.listeners.forEach((listener) => listener());
}

const SIDES: Side[] = ["BUY", "SELL", "SHORT", "COVER"];
const TYPES: OrderType[] = ["LIMIT", "MARKET", "STOP", "STOP_LIMIT", "LIMIT_IF_TOUCHED", "TRAILING_STOP"];
const TIFS: TIF[] = ["DAY", "GTC", "IOC", "FOK"];
const SESSIONS: OrderSession[] = ["AUTO", "RTH", "EXTENDED", "OVERNIGHT"];
const SESSION_LABEL: Record<OrderSession, string> = { AUTO: "Auto", RTH: "Regular", EXTENDED: "Extended", OVERNIGHT: "Overnight" };
const SOURCES: PriceSource[] = ["Bid", "Ask", "Last", "Mid"];
const MODES: SizingMode[] = ["Dollar", "CashPct", "BuyingPowerPct", "Shares", "PositionFraction"];
const MODE_LABEL: Record<SizingMode, string> = { Dollar: "Dollar", CashPct: "Cash %", BuyingPowerPct: "BP %", Shares: "Shares", PositionFraction: "Pos %" };

const OFFSET_STEP = 0.05;
const CUSHION_STEP = 0.05;
const SIZE_STEP: Record<SizingMode, number> = { Dollar: 100, CashPct: 1, BuyingPowerPct: 1, Shares: 1, PositionFraction: 1 };
// Percent-based modes have a natural 100% ceiling; Dollar and Shares are
// unbounded above.
const SIZE_MAX: Partial<Record<SizingMode, number>> = { CashPct: 100, BuyingPowerPct: 100, PositionFraction: 100 };
const isPercentMode = (m: SizingMode): boolean => m === "CashPct" || m === "BuyingPowerPct" || m === "PositionFraction";

// Rounds away float drift from repeated ±0.05 additions (e.g. 0.05+0.05 can
// land on 0.09999999999999999 in double precision).
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}
function clampNum(n: number, min: number, max?: number): number {
  const v = Math.max(min, n);
  return max === undefined ? v : Math.min(max, v);
}
// Leading "+" on a positive offset so its sign is unambiguous at a glance
// (negatives already render "-" via String(), 0 shows plain "0").
function fmtOffset(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

function sizingValue(s: SizingSpec): string {
  switch (s.mode) {
    case "Dollar": return String(s.dollar ?? 0);
    case "Shares": return String(s.shares ?? 0);
    case "CashPct":
    case "BuyingPowerPct":
    case "PositionFraction": return String(s.pct ?? 0);
  }
}
// Every commit path — typed or nudged — runs through here, so the 100% cap on
// Cash % / Buying-power % / Position % sizing holds no matter how the value was entered.
function setSizingValue(s: SizingSpec, n: number): SizingSpec {
  const max = SIZE_MAX[s.mode];
  switch (s.mode) {
    case "Dollar": return { mode: "Dollar", dollar: clampNum(n, 0, max) };
    case "Shares": return { mode: "Shares", shares: clampNum(n, 0, max) };
    case "CashPct": return { mode: "CashPct", pct: clampNum(n, 0, max) };
    case "BuyingPowerPct": return { mode: "BuyingPowerPct", pct: clampNum(n, 0, max) };
    case "PositionFraction": return { mode: "PositionFraction", pct: clampNum(n, 0, max) };
  }
}
function nudgeSizing(s: SizingSpec, dir: 1 | -1): SizingSpec {
  return setSizingValue(s, Number(sizingValue(s)) + dir * SIZE_STEP[s.mode]);
}
function modeToSpec(mode: SizingMode): SizingSpec {
  switch (mode) {
    case "Dollar": return { mode, dollar: 0 };
    case "Shares": return { mode, shares: 100 };
    case "CashPct": return { mode, pct: 25 };
    case "BuyingPowerPct": return { mode, pct: 25 };
    case "PositionFraction": return { mode, pct: 100 };
  }
}

function iconBtn(palette: Palette, color: string): CSSProperties {
  return {
    width: 22, height: 22, display: "inline-flex", alignItems: "center", justifyContent: "center",
    background: palette.bg, border: `1px solid ${palette.border}`, borderRadius: 4,
    cursor: "pointer", fontSize: 13, lineHeight: 1, color,
  };
}

// Deck color swatches (4b): tint a palette hex token into a translucent
// background so the swatch stays legible in both themes without inventing a
// new color system — every swatch's color still traces back to a real
// palette token (up/down/accent/textMuted/danger), never a hardcoded hex.
function tint(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

const DECK_COLORS: DeckColor[] = ["auto", "green", "red", "bronze", "neutral", "danger"];

function cloneHotkeyDeck(deck: HotkeyDeckConfig | undefined): HotkeyDeckConfig {
  return { rows: (deck?.rows ?? []).map((row) => [...row]), showHotkeyLabels: deck?.showHotkeyLabels === true };
}

function removeDeckPlacement(rows: string[][], id: string): string[][] {
  return rows.flatMap((row) => {
    const next = row.filter((item) => item !== id);
    return row.length > 0 && next.length === 0 ? [] : [next];
  });
}

function moveDeckPlacement(rows: string[][], id: string, targetRow: number, targetIndex: number): string[][] {
  const next = rows.map((row) => [...row]);
  const sourceRow = next.findIndex((row) => row.includes(id));
  if (sourceRow < 0 || targetRow < 0 || targetRow >= next.length) return next;
  const sourceIndex = next[sourceRow].indexOf(id);
  next[sourceRow].splice(sourceIndex, 1);
  const insertionIndex = sourceRow === targetRow && sourceIndex < targetIndex ? targetIndex - 1 : targetIndex;
  next[targetRow].splice(Math.max(0, Math.min(insertionIndex, next[targetRow].length)), 0, id);
  return next;
}

// The selected swatch gets an outer ring (boxShadow) — a concrete, testable
// visual signal distinct from the swatch's own border, so selection state
// can be asserted independent of color.
function swatchStyle(palette: Palette, color: DeckColor, selected: boolean): CSSProperties {
  const base: CSSProperties = {
    width: 16, height: 16, borderRadius: 4, cursor: "pointer", padding: 0,
    boxShadow: selected ? `0 0 0 2px ${palette.text}` : "none",
  };
  switch (color) {
    case "auto": return { ...base, background: "transparent", border: `1px dashed ${palette.textMuted}` };
    case "green": return { ...base, background: tint(palette.up, 0.28), border: `1px solid ${palette.up}` };
    case "red": return { ...base, background: tint(palette.down, 0.28), border: `1px solid ${palette.down}` };
    case "bronze": return { ...base, background: tint(palette.accent, 0.28), border: `1px solid ${palette.accent}` };
    case "neutral": return { ...base, background: tint(palette.textMuted, 0.28), border: `1px solid ${palette.textMuted}` };
    case "danger": return { ...base, background: tint(palette.danger, 0.28), border: `1px solid ${palette.danger}` };
  }
}

interface DeckLayoutEditorProps {
  palette: Palette;
  rows: string[][];
  templates: ActionTemplate[];
  showHotkeyLabels: boolean;
  onShowHotkeyLabels: (show: boolean) => void;
  onAddRow: () => void;
  onMove: (id: string, targetRow: number, targetIndex: number) => void;
  onRemove: (id: string) => void;
}

// Module-scope and passive: this editor only moves template ids. It never
// renders or invokes an order action, so drag/drop cannot become a second
// execution path.
function DeckLayoutEditor({ palette, rows, templates, showHotkeyLabels, onShowHotkeyLabels, onAddRow, onMove, onRemove }: DeckLayoutEditorProps): JSX.Element {
  const templateById = new Map(templates.map((t) => [t.id, t]));
  const startDrag = (e: DragEvent<HTMLDivElement>, id: string) => {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", id);
  };
  const allowDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  };
  const drop = (e: DragEvent<HTMLElement>, rowIndex: number, index: number) => {
    e.preventDefault();
    e.stopPropagation();
    const id = e.dataTransfer.getData("text/plain");
    if (id) onMove(id, rowIndex, index);
  };
  const controlStyle: CSSProperties = {
    border: `1px solid ${palette.border}`, background: palette.bg, color: palette.textMuted,
    borderRadius: 3, cursor: "pointer", minWidth: 22, height: 22, lineHeight: 1,
  };

  return (
    <div data-testid="deck-layout-editor" style={{ border: `1px solid ${palette.border}`, borderRadius: 5, padding: "8px 10px", marginBottom: 10 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11 }}>
          <input
            type="checkbox" data-testid="show-hotkey-labels" aria-label="Show hotkey labels"
            checked={showHotkeyLabels} onChange={(e) => onShowHotkeyLabels(e.target.checked)}
          />
          Show hotkey labels
        </label>
        <Button type="button" data-testid="add-deck-row" onClick={onAddRow}>+ Add row</Button>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
        {rows.map((row, rowIndex) => (
          <div
            key={`deck-row-${rowIndex}`} data-testid={`deck-row-${rowIndex}`} data-row-index={rowIndex}
            onDragOver={allowDrop} onDrop={(e) => drop(e, rowIndex, row.length)}
            style={{ display: "flex", alignItems: "center", gap: 4, minHeight: 34, padding: 4, overflowX: "auto", border: `1px dashed ${palette.border}`, borderRadius: 4 }}
          >
            <span style={{ color: palette.textMuted, fontSize: 10, width: 42, flex: "0 0 auto" }}>Row {rowIndex + 1}</span>
            {row.map((id, index) => {
              const template = templateById.get(id);
              if (!template) return null;
              return (
                <div
                  key={id} data-testid={`deck-placement-${id}`} data-deck-placement-id={id}
                  draggable onDragStart={(e) => startDrag(e, id)} onDragOver={allowDrop} onDrop={(e) => drop(e, rowIndex, index)}
                  style={{ display: "inline-flex", alignItems: "center", gap: 3, flex: "0 0 auto", padding: "3px 4px", border: `1px solid ${palette.border}`, borderRadius: 4, background: palette.surface }}
                >
                  <span>{template.label}</span>
                  <button type="button" data-testid={`deck-left-${id}`} aria-label={`Move ${template.label} left`} disabled={index === 0}
                    onClick={() => onMove(id, rowIndex, index - 1)} style={{ ...controlStyle, opacity: index === 0 ? 0.35 : 1 }}>←</button>
                  <button type="button" data-testid={`deck-right-${id}`} aria-label={`Move ${template.label} right`} disabled={index === row.length - 1}
                    onClick={() => onMove(id, rowIndex, index + 2)} style={{ ...controlStyle, opacity: index === row.length - 1 ? 0.35 : 1 }}>→</button>
                  <button type="button" data-testid={`deck-up-${id}`} aria-label={`Move ${template.label} to previous row`} disabled={rowIndex === 0}
                    onClick={() => onMove(id, rowIndex - 1, index)} style={{ ...controlStyle, opacity: rowIndex === 0 ? 0.35 : 1 }}>↑</button>
                  <button type="button" data-testid={`deck-down-${id}`} aria-label={`Move ${template.label} to next row`} disabled={rowIndex === rows.length - 1}
                    onClick={() => onMove(id, rowIndex + 1, index)} style={{ ...controlStyle, opacity: rowIndex === rows.length - 1 ? 0.35 : 1 }}>↓</button>
                  <button type="button" data-testid={`deck-remove-${id}`} aria-label={`Remove ${template.label} from deck`} onClick={() => onRemove(id)} style={{ ...controlStyle, color: palette.danger }}>×</button>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

interface TemplateCardProps {
  t: ActionTemplate;
  globalRiskConfigured: boolean;
  palette: Palette;
  dup: boolean;
  chartBindingDup: boolean;
  isFirst: boolean;
  isLast: boolean;
  rawEdits: Record<string, string>;
  setRawEdit: (key: string, v: string) => void;
  clearRawEdit: (key: string) => void;
  patch: (id: string, over: Partial<ActionTemplate>) => void;
  clearChartBinding: (id: string) => void;
  requestChartBinding: (id: string, binding: ChartBinding, trigger: HTMLElement) => void;
  reviewChartBinding: (id: string, trigger: HTMLElement) => void;
  isPlaced: boolean;
  onToggleDeck: (id: string, placed: boolean) => void;
  onRemove: (id: string) => void;
  onMove: (id: string, dir: -1 | 1) => void;
}

// Module-scope (not nested in OrderSettingsSection) so its identity is stable
// across renders — a component defined inside another component's body gets a
// fresh type every render, forcing React to unmount+remount every card (and
// drop input focus) on each keystroke.
function TemplateCard({ t, globalRiskConfigured, palette, dup, chartBindingDup, isFirst, isLast, rawEdits, setRawEdit, clearRawEdit, patch, clearChartBinding, requestChartBinding, reviewChartBinding, isPlaced, onToggleDeck, onRemove, onMove }: TemplateCardProps): JSX.Element {
  const perpetualLeverage = t.kind === "risk" ? t.auto ?? t.perpetual : undefined;
  const autoLeverage = perpetualLeverage?.leverageCap !== undefined || perpetualLeverage?.leverage === undefined;
  const leverageValue = autoLeverage ? perpetualLeverage?.leverageCap ?? defaultLeverageCap : perpetualLeverage?.leverage ?? 1;
  const autoSettings = (cap: number, exchange = perpetualLeverage?.bingxExchangeLeverage): PerpetualRiskLeverage =>
    exchange ? { leverageCap: cap, bingxExchangeLeverage: true } : { leverageCap: cap };
  const patchLeverage = (settings: PerpetualRiskLeverage) => {
    if (t.kind !== "risk") return;
    if (t.auto) patch(t.id, { auto: settings });
    else if (t.perpetual) patch(t.id, { perpetual: { side: t.perpetual.side, ...settings } });
  };
  const card: CSSProperties = { border: `1px solid ${palette.border}`, borderRadius: 6, background: palette.surface, padding: "8px 10px 10px", marginBottom: 8 };
  const eyebrow: CSSProperties = { fontSize: 9.5, letterSpacing: "0.08em", textTransform: "uppercase", color: palette.textMuted, marginBottom: 4 };
  const headerRow: CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 };
  const labelInput: CSSProperties = { fontFamily: FONTS.serif, fontSize: 13, fontWeight: 600, minWidth: 140, background: "transparent" };
  const fieldRow: CSSProperties = { display: "flex", gap: 10, marginTop: 8, flexWrap: "wrap" };
  const fieldGroup: CSSProperties = { display: "flex", flexDirection: "column", gap: 2 };
  const fieldLabel: CSSProperties = { fontSize: 9.5, letterSpacing: "0.06em", textTransform: "uppercase", color: palette.textMuted };
  const hotkeyBox: CSSProperties = {
    fontFamily: FONTS.mono, fontSize: 12, width: 108, textAlign: "center", padding: "3px 6px",
    borderRadius: 4, border: `1px solid ${dup ? palette.danger : palette.border}`, background: palette.bg, color: palette.text,
  };

  return (
    <div style={card} data-testid={`tmpl-card-${t.id}`}>
      <div style={eyebrow}>{t.kind === "place" ? "Place order" : t.kind === "risk" ? "Chart Risk Entry" : "Management"}</div>
      <div style={headerRow}>
        <input
          className="field" data-testid={`tmpl-label-${t.id}`} value={t.label}
          onChange={(e) => patch(t.id, { label: e.target.value })} style={labelInput}
        />
        <div style={{ display: "flex", gap: 5, alignItems: "center" }}>
          <input
            data-testid={`tmpl-hotkey-${t.id}`} readOnly value={t.hotkey?.replace(" ", "Space") ?? ""} placeholder="press keys"
            onKeyDown={(e) => {
              // Must stop propagation, not just preventDefault: the real hotkey
              // engine (useHotkeys, mounted globally in AppShell) listens on
              // `window` in the bubble phase. Without this, a candidate combo
              // typed here while capturing a binding can also be a *live* combo
              // (e.g. default Ctrl+Shift+K = KillSwitch, Ctrl+1..4 = place
              // templates) and fire the real action — this settings screen must
              // stay inert with zero order-safety authority.
              e.preventDefault();
              e.stopPropagation();
              const c = normalizeCombo(e);
              if (c) patch(t.id, { hotkey: c });
            }}
            style={hotkeyBox}
          />
          {t.hotkey ? (
            <HoverButton data-testid={`tmpl-unbind-${t.id}`} title="unbind" aria-label={`Unbind hotkey for ${t.label}`}
              onClick={() => patch(t.id, { hotkey: "" })} style={iconBtn(palette, palette.textMuted)}>×</HoverButton>
          ) : null}
          {dup ? <span style={{ color: palette.danger, fontSize: 10 }}>dup</span> : null}
          <HoverButton
            data-testid={`tmpl-move-up-${t.id}`} title="move up" aria-label={`Move ${t.label} up`}
            disabled={isFirst} onClick={() => onMove(t.id, -1)}
            style={{ ...iconBtn(palette, palette.textMuted), opacity: isFirst ? 0.35 : 1, cursor: isFirst ? "not-allowed" : "pointer" }}
          >▲</HoverButton>
          <HoverButton
            data-testid={`tmpl-move-down-${t.id}`} title="move down" aria-label={`Move ${t.label} down`}
            disabled={isLast} onClick={() => onMove(t.id, 1)}
            style={{ ...iconBtn(palette, palette.textMuted), opacity: isLast ? 0.35 : 1, cursor: isLast ? "not-allowed" : "pointer" }}
          >▼</HoverButton>
          <HoverButton title="remove" aria-label={`Remove ${t.label}`} onClick={() => onRemove(t.id)} style={iconBtn(palette, palette.danger)}>×</HoverButton>
        </div>
      </div>

      {t.kind === "risk" ? (
        <div style={fieldRow}>
          <label style={fieldGroup}>Instrument and direction
            <select className="field" value={t.immediate ? "immediate" : t.candle ? `candle-${t.candle.side}` : t.auto ? "auto" : t.perpetual?.side ?? "stock"} onChange={e => {
              const side = e.target.value;
              const leverage = autoLeverage ? autoSettings(leverageValue) : { leverage: leverageValue };
              const mode = side !== "stock" && t.mode === "BuyingPowerPct" ? "CashPct" : t.mode;
              if (side === "candle-BUY" || side === "candle-SHORT") {
                patch(t.id, { immediate: undefined, auto: undefined, perpetual: undefined, candle: { ...t.candle, side: side === "candle-BUY" ? "BUY" : "SHORT" } });
              } else if (side === "auto") patch(t.id, { immediate: undefined, auto: leverage, perpetual: undefined, candle: undefined, mode });
              else if (side === "BUY" || side === "SHORT") patch(t.id, { immediate: undefined, auto: undefined, perpetual: { side, ...leverage }, candle: undefined, protection: undefined, mode });
              else patch(t.id, { auto: undefined, perpetual: undefined, candle: undefined, immediate: side === "immediate" ?
                { direction: "AUTO", selection: "price", cancelAfterMs: 2000 } : undefined });
            }}>
              <option value="auto">Auto (chart and gesture)</option>
              <option value="stock">Stock long</option><option value="BUY">Perpetual long</option><option value="SHORT">Perpetual short</option>
              <option value="immediate">Stock immediate</option>
              <option value="candle-BUY">Stock candle long</option><option value="candle-SHORT">Stock candle short</option>
            </select>
          </label>
          {t.immediate && (() => {
            const immediate = t.immediate;
            return <>
              <label style={fieldGroup}>Direction
                <select className="field" value={immediate.direction} onChange={e => patch(t.id, { immediate: { ...immediate, direction: e.target.value as typeof immediate.direction } })}>
                  <option value="AUTO">Auto</option><option value="BUY">Long</option><option value="SHORT">Short</option>
                </select>
              </label>
              <label style={fieldGroup}>Stop selection
                <select className="field" value={immediate.selection} onChange={e => patch(t.id, { immediate: { ...immediate, selection: e.target.value === "candle" ? "candle" : "price" } })}>
                  <option value="price">Exact price</option><option value="candle">Candle</option>
                </select>
              </label>
              {immediate.selection === "candle" && <label style={fieldGroup}>Protective wick offset (ticks)
                <input className="field" type="number" min={1} step={1} value={candleOffsetTicks(immediate.protectionTicks)}
                  onChange={e => patch(t.id, { immediate: { ...immediate, protectionTicks: candleOffsetTicks(Number(e.target.value)) } })} />
              </label>}
              <label style={fieldGroup}>
                <span><input type="checkbox" checked={immediate.cancelAfterMs > 0} onChange={e => {
                  clearRawEdit(`${t.id}:cancelAfterMs`);
                  patch(t.id, { immediate: { ...immediate, cancelAfterMs: e.target.checked ? 2000 : 0 } });
                }} /> Cancel unfilled shares</span>
                <input aria-label="Cancel unfilled shares after (seconds)" className="field" type="number" min={0.001} max={9_223_372_036}
                  step="any" disabled={immediate.cancelAfterMs === 0} value={rawEdits[`${t.id}:cancelAfterMs`] ?? (immediate.cancelAfterMs || 2000) / 1000}
                  onBlur={() => clearRawEdit(`${t.id}:cancelAfterMs`)}
                  onChange={e => {
                    setRawEdit(`${t.id}:cancelAfterMs`, e.target.value);
                    const value = Math.round(Number(e.target.value) * 1000);
                    if (Number.isSafeInteger(value) && value > 0 && value <= 9_223_372_036_000)
                      patch(t.id, { immediate: { ...immediate, cancelAfterMs: value } });
                  }} />
                <small>Seconds after dispatch. One chart click submits the entry.</small>
              </label>
            </>;
          })()}
          {t.candle && (["entryTicks", "protectionTicks"] as const).map(key => {
            const rawKey = `${t.id}:${key}`;
            return <label key={key} style={fieldGroup}>
              {key === "entryTicks" ? "Entry wick offset (ticks)" : "Protective wick offset (ticks)"}
              <input className="field" type="number" min={1} step={1}
                value={rawEdits[rawKey] ?? candleOffsetTicks(t.candle?.[key])}
                onBlur={() => clearRawEdit(rawKey)}
                onChange={e => {
                  setRawEdit(rawKey, e.target.value);
                  const ticks = Number(e.target.value);
                  if (t.candle && Number.isSafeInteger(ticks) && ticks > 0) patch(t.id, { candle: { ...t.candle, [key]: ticks } });
                }} />
            </label>;
          })}
          {perpetualLeverage && <>
            <label style={fieldGroup}>Perpetual leverage
              <select className="field" value={autoLeverage ? "auto" : "fixed"} onChange={e =>
                patchLeverage(e.target.value === "auto" ? { leverageCap: leverageValue } : { leverage: leverageValue })}>
                <option value="auto">Auto</option><option value="fixed">Fixed</option>
              </select>
            </label>
            <label style={fieldGroup}>{autoLeverage ? "Leverage cap (×)" : "Isolated leverage (×)"}
              <input className="field" type="number" min={1} step={1} value={leverageValue} onChange={e => {
                const value = Math.max(1, Math.trunc(Number(e.target.value)));
                patchLeverage(autoLeverage ? autoSettings(value) : { leverage: value });
              }} />
            </label>
            {autoLeverage && <label style={fieldGroup}>
              <span><input type="checkbox" checked={perpetualLeverage.bingxExchangeLeverage === true} onChange={e =>
                patchLeverage(autoSettings(leverageValue, e.target.checked))} /> Use BingX exchange leverage ceiling</span>
            </label>}
          </>}
          {!t.perpetual && <label style={fieldGroup}>
            <span><input type="checkbox" checked={t.marketOnTriggerRth === true}
              onChange={e => patch(t.id, {marketOnTriggerRth: e.target.checked || undefined})} /> {t.immediate ? "Market protection during regular hours" : "Stock triggers send market orders in regular hours"}</span>
            <span>{t.immediate ? "Applies to protection. Slippage can exceed the risk estimate." : "Applies to entry and protection. Slippage can exceed the risk estimate. Extended-hours triggers use limits."}</span>
          </label>}
          {!t.perpetual && <label style={fieldGroup}>Protection mode <select aria-label="Protection mode" className="field" value={t.protection?.mode??"FIXED"} onChange={e=>patch(t.id,{protection:e.target.value==="FIXED"?undefined:{...(t.protection??newTrailConfig()),mode:e.target.value,pricing:"CUSHION",cushion:t.sellCushion}})}>
            <option value="FIXED">Fixed</option><option value="PRICE">Trail Price</option><option value="PERCENT">Trail Percent</option><option value="CANDLE">Candle Trail</option></select></label>}
          {t.protection && <TrailEditor value={t.protection} lockMode lockSessions cushionOnly hideCushion onChange={c=>patch(t.id,{protection:c})}/>}
          {!t.perpetual && <label style={fieldGroup}>Stock risk source
            <select className="field" value={t.useGlobalStockRisk ? "global" : "preset"}
              onChange={e => patch(t.id, { useGlobalStockRisk: e.target.value === "global" ? true : undefined })}>
              <option value="preset">Preset risk</option>
              <option value="global" disabled={!globalRiskConfigured && !t.useGlobalStockRisk}>Global Risk</option>
            </select>
            {!globalRiskConfigured && <small>Set Global Risk in the Top Bar.</small>}
          </label>}
          {(!t.useGlobalStockRisk || t.auto || t.perpetual) && <>
          <label style={fieldGroup}>{t.auto && t.useGlobalStockRisk ? "Perpetual risk budget" : "Risk budget"}
            <select aria-label={`risk-mode-${t.id}`} className="field" value={t.mode}
              onChange={(e) => patch(t.id,{mode:e.target.value as RiskEntryTemplate["mode"]})}>
              <option value="Dollar">{t.auto ? "Fixed risk (USD or USDT)" : t.perpetual ? "USDT risk" : "Dollar risk"}</option>
              <option value="CashPct">{t.auto ? "Cash or collateral %" : t.perpetual ? "USDT collateral %" : "Risk Cash %"}</option>
              {!t.perpetual && !t.auto && <option value="BuyingPowerPct">Risk BP %</option>}
            </select>
          </label>
          <label style={fieldGroup}>{t.auto && t.useGlobalStockRisk ? "Perpetual risk value" : "Risk value"}
            <input aria-label={`risk-value-${t.id}`} className="field" type="number" min="0" step="any" max={t.mode === "Dollar" ? undefined : 100}
              value={rawEdits[`${t.id}:risk`] ?? t.value} onBlur={() => clearRawEdit(`${t.id}:risk`)}
              onChange={(e) => {setRawEdit(`${t.id}:risk`,e.target.value); patch(t.id,{value:Number(e.target.value)});}} />
          </label>
          </>}
          {(["buyCushion","sellCushion"] as const).filter(key => !t.perpetual || key === "buyCushion").map(key => {
            const pctKey = key === "buyCushion" ? "entryStopDistancePct" : "protectionStopDistancePct";
            const pct = t.perpetual ? undefined : t[pctKey];
            const level = t.perpetual ? undefined : t[key].bookLevel;
            const rawKey = `${t.id}:${key}`;
            return <label key={key} style={fieldGroup}>
            {key === "buyCushion" ? (t.auto && (pct !== undefined || level) ? "Stock Entry" : "Entry") : "Stock Protection"} Limit Cushion
            <input className="field" aria-label={`${key}-${t.id}`} type="number" min={level ? 1 : 0} max={level ? 60 : undefined} step={level ? 1 : "any"}
              value={rawEdits[rawKey] ?? level ?? pct ?? t[key].value} onBlur={() => clearRawEdit(rawKey)}
              onChange={e => {
                setRawEdit(rawKey, e.target.value);
                const value = Number(e.target.value);
                if (level) {
                  if (Number.isInteger(value) && value >= 1 && value <= 60) patch(t.id, {[key]: {...t[key], bookLevel: value}});
                  return;
                }
                if (Number.isFinite(value) && value >= 0) patch(t.id, pct === undefined ? {[key]: {...t[key], value}} : {[pctKey]: value});
              }} />
            <select className="field" aria-label={`${key}-unit-${t.id}`} value={level ? "book" : pct === undefined ? t[key].unit : "stop"} onChange={e => {
              clearRawEdit(rawKey);
              const {bookLevel, ...cushion} = t[key];
              if (e.target.value === "book") patch(t.id, {[pctKey]: undefined, [key]: {...cushion, bookLevel: bookLevel ?? 1}});
              else if (e.target.value === "stop") patch(t.id, {[pctKey]: cushion.value, [key]: cushion});
              else patch(t.id, {...(!t.perpetual ? {[pctKey]: undefined} : {}), [key]: {...cushion, unit: e.target.value}});
            }}>
              <option value="$">{t.auto && key === "buyCushion" && pct === undefined ? "USD / USDT" : t.perpetual ? "USDT" : "$"}</option>
              <option value="%">% of price</option>
              {!t.perpetual && <><option value="stop">% of stop distance</option><option value="book">Book level</option></>}
            </select>
          </label>;
          })}
          {t.auto && (t.entryStopDistancePct !== undefined || t.buyCushion.bookLevel) && <label style={fieldGroup}>
            Perpetual Entry Limit Cushion
            <input className="field" aria-label="Perpetual Entry Limit Cushion" type="number" min="0" step="any" value={t.buyCushion.value}
              onChange={e => patch(t.id, {buyCushion: {...t.buyCushion, value: Math.max(0, Number(e.target.value))}})} />
            <select className="field" aria-label="Perpetual entry cushion unit" value={t.buyCushion.unit}
              onChange={e => patch(t.id, {buyCushion: {...t.buyCushion, unit: e.target.value}})}>
              <option value="$">USDT</option><option value="%">% of price</option>
            </select>
          </label>}
          <small>{t.auto ? "Draw the stop below entry for a long or above entry for a short on supported venues. Stocks use the selected Protection Mode. MEXC and BingX use a fixed mark-price stop." :
            t.perpetual ? "24-hour entry. A mark-price stop covers confirmed fills on MEXC and the entire protected position on BingX." :
            t.immediate ? "DAY limit entry. eTape holds protection for confirmed fills." : "Loss budget, excluding fees and execution risk. Whole shares; DAY until market data close. Both triggers are held by eTape."}</small>
        </div>
      ) : t.kind === "place" && t.type==="TRAILING_STOP" ? (
        <div style={fieldRow}>
          <label>Type <select aria-label={`type-${t.id}`} value={t.type} onChange={e=>patch(t.id,{type:e.target.value as OrderType})}>{TYPES.map(x=><option key={x}>{x}</option>)}</select></label>
          <label>Side <select aria-label={`side-${t.id}`} value={t.side} onChange={e=>patch(t.id,{side:e.target.value as Side})}><option>SELL</option><option>COVER</option></select></label>
          <label>Position % <input aria-label={`trail-pct-${t.id}`} type="number" min="0" max="100" value={t.sizing.pct??100} onChange={e=>patch(t.id,{sizing:{mode:"PositionFraction",pct:Number(e.target.value)}})}/></label>
          <TrailEditor value={t.trail??newTrailConfig()} onChange={c=>patch(t.id,{trail:c})}/>
        </div>
      ) : t.kind === "place" ? (
        <>
          <div style={fieldRow}>
            <div style={fieldGroup}>
              <span style={fieldLabel}>Side</span>
              <select aria-label={`side-${t.id}`} className="field" value={t.side} onChange={(e) => patch(t.id, { side: e.target.value as Side })} style={{ width: 92 }}>
                {SIDES.map((s) => <option key={s}>{s}</option>)}
              </select>
            </div>
            <div style={fieldGroup}>
              <span style={fieldLabel}>Type</span>
              <select aria-label={`type-${t.id}`} className="field" value={t.type} onChange={(e) => {
                const type = e.target.value as OrderType;
                if(type==="TRAILING_STOP"){patch(t.id,{type,side:t.side==="COVER"?"COVER":"SELL",sizing:{mode:"PositionFraction",pct:100},trail:newTrailConfig(t.side==="COVER"?"COVER":"SELL")});return;}
                if (type !== "STOP_LIMIT" && type !== "LIMIT_IF_TOUCHED") clearRawEdit(`${t.id}:cushion`);
                patch(t.id, type === "STOP_LIMIT" || type === "LIMIT_IF_TOUCHED"
                  ? { type, limitCushion: t.limitCushion ?? 0, limitCushionUnit: t.limitCushionUnit ?? "$" }
                  : { type });
              }} style={{ width: 108 }}>
                {TYPES.map((x) => <option key={x}>{x}</option>)}
              </select>
            </div>
            <div style={fieldGroup}>
              <span style={fieldLabel}>TIF</span>
              <select aria-label={`tif-${t.id}`} className="field" value={t.tif} onChange={(e) => patch(t.id, { tif: e.target.value as TIF })} style={{ width: 80 }}>
                {TIFS.map((x) => <option key={x}>{x}</option>)}
              </select>
            </div>
            <div style={fieldGroup}>
              <span style={fieldLabel}>Session</span>
              <select aria-label={`session-${t.id}`} className="field" value={t.session ?? "AUTO"} onChange={(e) => patch(t.id, { session: e.target.value as OrderSession })} style={{ width: 92 }}>
                {SESSIONS.map((s) => <option key={s} value={s}>{SESSION_LABEL[s]}</option>)}
              </select>
            </div>
          </div>

          {t.type === "STOP_LIMIT" || t.type === "LIMIT_IF_TOUCHED" ? (
            <div style={fieldRow}>
              <div style={fieldGroup}>
                <span style={fieldLabel}>Limit cushion</span>
                <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                  {t.bookLevel ? <input aria-label="Book level" className="field" type="number" min={1} max={60} step={1}
                    value={t.bookLevel} onChange={e => {
                      const level = Number(e.target.value);
                      if (Number.isInteger(level) && level >= 1 && level <= 60) patch(t.id, {bookLevel: level});
                    }} style={{width: 70}} /> : <StepField
                    ariaLabel={`limit-cushion-${t.id}`}
                    testid={`limit-cushion-${t.id}`}
                    value={rawEdits[`${t.id}:cushion`] ?? String(t.limitCushion ?? 0)}
                    onType={(v) => {
                      setRawEdit(`${t.id}:cushion`, v);
                      const n = Number(v);
                      if (!Number.isNaN(n)) patch(t.id, { limitCushion: Math.max(0, n) });
                    }}
                    onStep={(dir) => {
                      patch(t.id, { limitCushion: round4(Math.max(0, (t.limitCushion ?? 0) + dir * CUSHION_STEP)) });
                      clearRawEdit(`${t.id}:cushion`);
                    }}
                    onBlur={() => {
                      clearRawEdit(`${t.id}:cushion`);
                      patch(t.id, { limitCushion: Math.max(0, t.limitCushion ?? 0) });
                    }}
                    style={{ width: 92 }}
                  />}
                  <select aria-label={`limit-cushion-unit-${t.id}`} className="field" value={t.bookLevel ? "book" : t.limitCushionUnit ?? "$"} onChange={(e) => {
                    if (e.target.value === "book") patch(t.id, {bookLevel: 1});
                    else patch(t.id, {bookLevel: undefined, limitCushionUnit: e.target.value as PriceOffsetUnit});
                  }}>
                    <option value="$">$</option><option value="%">%</option><option value="book">Book level</option>
                  </select>
                </div>
              </div>
              <div style={fieldGroup}>
                <span style={fieldLabel}>Chart gesture</span>
                <select aria-label={`chart-binding-${t.id}`} className="field" value={t.chartBinding ?? ""} onChange={(e) => {
                  const binding = e.target.value as ChartBinding | "";
                  if (binding) requestChartBinding(t.id, binding, e.currentTarget); else clearChartBinding(t.id);
                }} style={{ width: 132, borderColor: chartBindingDup ? palette.danger : palette.border }}>
                  <option value="">Unbound</option>
                  {CHART_BINDINGS.map((binding) => <option key={binding} value={binding}>{binding}+Click</option>)}
                </select>
                {chartBindingDup ? <span style={{ color: palette.danger, fontSize: 10 }}>duplicate chart binding</span> : null}
                {t.chartBinding ? <Button type="button" data-testid={`review-chart-binding-${t.id}`}
                  onClick={(e) => reviewChartBinding(t.id, e.currentTarget)}>Review / enable live accounts</Button> : null}
              </div>
            </div>
          ) : null}

          <div style={fieldRow}>
            <div style={fieldGroup}>
              <span style={fieldLabel}>Price</span>
              <select aria-label={`price-source-${t.id}`} className="field" value={t.priceSource} onChange={(e) => patch(t.id, { priceSource: e.target.value as PriceSource })} style={{ width: 84 }}>
                {SOURCES.map((x) => <option key={x}>{x}</option>)}
              </select>
            </div>
            {t.type === "LIMIT" && (t.priceSource === "Bid" || t.priceSource === "Ask") && <label style={fieldGroup}>
              <span style={fieldLabel}>Book level</span>
              <input aria-label="Book level" className="field" type="number" min={1} max={60} step={1}
                placeholder="Best quote" value={t.bookLevel ?? ""} onChange={e => {
                  const level = Number(e.target.value);
                  if (!e.target.value || Number.isInteger(level) && level >= 1 && level <= 60) patch(t.id, {bookLevel: level || undefined});
                }} style={{width: 95}} />
            </label>}
            <div style={fieldGroup}>
              <span style={fieldLabel}>Offset</span>
              <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                <StepField
                  ariaLabel={`offset-${t.id}`}
                  testid={`offset-${t.id}`}
                  value={rawEdits[`${t.id}:offset`] ?? fmtOffset(t.priceOffset)}
                  onType={(v) => {
                    setRawEdit(`${t.id}:offset`, v);
                    const n = Number(v);
                    if (!Number.isNaN(n)) patch(t.id, { priceOffset: n });
                  }}
                  onStep={(dir) => {
                    patch(t.id, { priceOffset: round2(t.priceOffset + dir * OFFSET_STEP) });
                    clearRawEdit(`${t.id}:offset`);
                  }}
                  onBlur={() => clearRawEdit(`${t.id}:offset`)}
                  style={{ width: 92 }}
                />
                <select aria-label={`offset-unit-${t.id}`} className="field" value={t.priceOffsetUnit ?? "$"} onChange={(e) => patch(t.id, { priceOffsetUnit: e.target.value as PriceOffsetUnit })} style={{ width: 44 }}>
                  <option value="$">$</option><option value="%">%</option>
                </select>
              </div>
            </div>
          </div>

          <div style={fieldRow}>
            <div style={fieldGroup}>
              <span style={fieldLabel}>Size</span>
              <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                <select aria-label={`size-mode-${t.id}`} className="field" value={t.sizing.mode} onChange={(e) => patch(t.id, { sizing: modeToSpec(e.target.value as SizingMode) })} style={{ width: 96 }}>
                  {MODES.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
                </select>
                <StepField
                  ariaLabel={`size-value-${t.id}`}
                  testid={`size-value-${t.id}`}
                  value={rawEdits[`${t.id}:size`] ?? sizingValue(t.sizing)}
                  onType={(v) => {
                    setRawEdit(`${t.id}:size`, v);
                    const n = Number(v);
                    if (!Number.isNaN(n)) patch(t.id, { sizing: setSizingValue(t.sizing, n) });
                  }}
                  onStep={(dir) => {
                    patch(t.id, { sizing: nudgeSizing(t.sizing, dir) });
                    clearRawEdit(`${t.id}:size`);
                  }}
                  onBlur={() => clearRawEdit(`${t.id}:size`)}
                  style={{ width: 84 }}
                />
                {isPercentMode(t.sizing.mode) ? <span style={{ fontSize: 10, color: palette.textMuted }}>max 100</span> : null}
              </div>
            </div>
          </div>
        </>
      ) : (
        <div style={fieldRow}>
          <div style={fieldGroup}>
            <span style={fieldLabel}>Action</span>
            <select aria-label={`action-${t.id}`} className="field" value={t.action} onChange={(e) => patch(t.id, { action: e.target.value as ManagementAction })} style={{ width: 200 }}>
              {MANAGEMENT_ACTIONS.map((a) => <option key={a}>{a}</option>)}
            </select>
          </div>
        </div>
      )}

      <div style={fieldRow}>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: palette.text }}>
          <input
            type="checkbox" data-testid={`tmpl-deck-toggle-${t.id}`} aria-label={`deck-${t.id}`}
            checked={isPlaced} onChange={(e) => onToggleDeck(t.id, e.target.checked)}
          />
          Show as button
        </label>
        {isPlaced ? (
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            {DECK_COLORS.map((c) => (
              <button
                key={c} type="button" data-testid={`tmpl-deck-color-${t.id}-${c}`}
                title={c} aria-label={`deck-color-${t.id}-${c}`}
                onClick={() => patch(t.id, { deckColor: c })}
                style={swatchStyle(palette, c, (t.deckColor ?? "auto") === c)}
              />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function OrderSettingsSection({ config, globalRiskConfigured = false, onSave, toast, onClose, commands, exec }: {
  config: OrderConfig; onSave: (next: OrderConfig) => void; toast?: ToastApi; onClose?: () => void;
  globalRiskConfigured?: boolean;
  commands?: { sendCommand(name: string, args: unknown): Promise<AckMsg> } | undefined; exec?: ExecStore | undefined;
}): JSX.Element {
  const { palette } = useTheme();
  const execSnapshot = useSyncExternalStore((cb) => exec?.subscribe(cb) ?? (() => {}), () => exec?.getSnapshot() ?? null, () => null);
  const venueStatuses = execSnapshot?.status?.venues;
  const statusSnapshotRevision = execSnapshot?.statusSnapshotRevision ?? 0;
  const liveVenues = venueStatuses?.filter((v) => v.env?.toLowerCase() === "live") ?? [];
  const pending = useSyncExternalStore((listener) => {
    if (!exec) return () => {};
    const state = pendingAcknowledgements(exec);
    state.listeners.add(listener);
    return () => state.listeners.delete(listener);
  }, () => exec ? pendingAcknowledgements(exec).keys : noPendingAcknowledgements,
  () => noPendingAcknowledgements);
  const savePendingAcknowledgements = (pending: Set<string>) => {
    if (exec) publishPendingAcknowledgements(exec, pending);
  };
  const [chartDisclosure, setChartDisclosure] = useState<{ templateId: string | null; binding: ChartBinding | null } | null>(null);
  const disclosureCancelRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (chartDisclosure) disclosureCancelRef.current?.focus();
    else if (returnFocusRef.current?.isConnected) returnFocusRef.current.focus();
  }, [chartDisclosure]);
  useEffect(() => {
    if (!venueStatuses) return;
    const pending = exec ? pendingAcknowledgements(exec).keys : noPendingAcknowledgements;
    const acceptedSnapshots = exec ? acknowledgementSnapshotByExec.get(exec) : undefined;
    const next = new Set([...pending].filter((id) => {
      const [venueId, kind] = id.split("|") as [string, HeldAckKind];
      const venue = venueStatuses.find((v) => v.venue === venueId);
      const acknowledged = kind === "LIMIT_IF_TOUCHED" ? venue?.heldLimitIfTouchedAcknowledged : venue?.heldStopLimitAcknowledged;
      return !!venue && !acknowledged
        && (!acceptedSnapshots?.has(id) || acceptedSnapshots.get(id) === statusSnapshotRevision);
    }));
    if (next.size !== pending.size) {
      for (const id of pending) if (!next.has(id)) acceptedSnapshots?.delete(id);
      savePendingAcknowledgements(next);
    }
  }, [venueStatuses, statusSnapshotRevision, exec]);
  const [templates, setTemplates] = useState<ActionTemplate[]>(() => normalizeOrderConfig(config).templates.map((t) => ({ ...t })));
  const [deck, setDeck] = useState<HotkeyDeckConfig>(() => cloneHotkeyDeck(normalizeOrderConfig(config).hotkeyDeck));
  const [riskAutoSend,setRiskAutoSend] = useState(config.chartRiskAutoSend === true);
  const [addOpen, setAddOpen] = useState(false);
  // Offset and size-value are fully-controlled numeric fields whose display
  // is re-derived from the numeric model every render. Without this, typing
  // "0" then "." commits Number("0.") -> 0 back into the model and the next
  // render clobbers the trailing "." before the next digit can be typed, so
  // fractional values (e.g. 0.05) can never be entered keystroke-by-keystroke.
  // Track the in-progress raw text per cell (keyed by `${templateId}:field`)
  // and only fall back to the derived numeric string once editing ends.
  const [rawEdits, setRawEdits] = useState<Record<string, string>>({});
  // Task 6 co-mounted this section with the hotkeys BackupPanel in the same
  // "orders" pane (both share the OrderConfig context), removing the nav-
  // switch unmount/remount that used to re-run the `templates` useState
  // initializer above whenever `config` changed underneath this component.
  // Without this effect, importing hotkeys updates the shared config but this
  // component's local `templates` (what the cheat sheet and cards render
  // from) silently keeps showing the pre-import list.
  //
  // The BackupPanel import is not the only thing that can change `config`
  // while this component is mounted, though. `OrderConfigProvider`
  // (useOrderConfig.tsx) is a single app-wide context, and its
  // `setActiveVenue` is reachable from venue-selection UI in the
  // AccountPanel/OrderTicketPanel dockview panels, which sit underneath the
  // Settings modal and are never unmounted by it — the modal is an overlay,
  // not a remount boundary for them. So `config` genuinely can change here
  // for reasons that have nothing to do with templates.
  //
  // That is exactly why this effect is keyed on `[config.templates,
  // config.hotkeyDeck]` and not `[config]`: `setActiveVenue` builds its next config as
  // `{ ...c, activeVenue: v }` — a shallow spread that reuses the exact same
  // `templates` array reference — so a venue-only change does not fire this
  // effect and does not clobber an in-progress local edit (e.g. an
  // added-but-unsaved template). This only fires on a genuinely new
  // `config.templates`/`config.hotkeyDeck` references: a hotkey import, or this
  // component's own Save round-trip (re-`.map()`ing content that already
  // matches what's displayed there, a harmless no-op render).
  //
  // This safety is an invariant of `setActiveVenue`'s implementation, not of
  // the effect itself: if `setActiveVenue` (or any future `OrderConfig`
  // writer) ever starts minting a new `templates` array for a change
  // unrelated to templates, this effect will wrongly fire and silently
  // clobber in-progress local edits — the exact bug it exists to prevent.
  // The regression test "keeps an unsaved added template across a
  // venue-only config change" below pins this invariant.
  useEffect(() => {
    const normalized = normalizeOrderConfig(config);
    setTemplates(normalized.templates.map((t) => ({ ...t })));
    setDeck(cloneHotkeyDeck(normalized.hotkeyDeck));
    setRiskAutoSend(normalized.chartRiskAutoSend === true);
    setRawEdits({});
  }, [config.templates, config.hotkeyDeck, config.chartRiskAutoSend]);
  const setRawEdit = (key: string, v: string) => setRawEdits((r) => ({ ...r, [key]: v }));
  const clearRawEdit = (key: string) => setRawEdits((r) => {
    if (!(key in r)) return r;
    const next = { ...r };
    delete next[key];
    return next;
  });

  const patch = (id: string, over: Partial<ActionTemplate>) =>
    setTemplates((ts) => ts.map((t) => {
      if (t.id !== id) return t;
      const next = { ...t, ...over } as ActionTemplate;
      if (next.kind === "place" && next.type !== "STOP_LIMIT" && next.type !== "LIMIT_IF_TOUCHED") {
        const withoutStopLimitFields = { ...next };
        delete withoutStopLimitFields.chartBinding;
        delete withoutStopLimitFields.limitCushion;
        delete withoutStopLimitFields.limitCushionUnit;
        return withoutStopLimitFields;
      }
      return next;
    }));
  const clearChartBinding = (id: string) => setTemplates((ts) => ts.map((t) => {
    if (t.id !== id || t.kind !== "place") return t;
    const withoutBinding = { ...t };
    delete withoutBinding.chartBinding;
    return withoutBinding;
  }));
  const requestChartBinding = (templateId: string, binding: ChartBinding, trigger: HTMLElement) => {
    returnFocusRef.current = trigger;
    setChartDisclosure({ templateId, binding });
  };
  const reviewChartBinding = (templateId: string | null, trigger: HTMLElement) => {
    returnFocusRef.current = trigger;
    setChartDisclosure({ templateId, binding: null });
  };
  const closeChartDisclosure = (continueSetup: boolean) => {
    if (continueSetup && chartDisclosure?.templateId && chartDisclosure.binding) patch(chartDisclosure.templateId, { chartBinding: chartDisclosure.binding });
    setChartDisclosure(null);
  };
  const acknowledgeVenue = async (venue: string, kind: HeldAckKind) => {
    const pending = exec ? pendingAcknowledgements(exec).keys : noPendingAcknowledgements;
    const key = ackKey(venue, kind);
    if (!commands || !exec || !venueStatuses || pending.has(key)) return;
    savePendingAcknowledgements(new Set(pendingAcknowledgements(exec).keys).add(key));
    let waitingForStatus = false;
    try {
      const result = await commands.sendCommand(kind === "LIMIT_IF_TOUCHED" ? "AcknowledgeHeldLimitIfTouched" : "AcknowledgeHeldStopLimit", { venue });
      if (result.ambiguous) toast?.push({ level: "warn", text: `Acknowledgement outcome unknown for ${venue}; verify venue status.` });
      else if (result.status !== "accepted") toast?.push({ level: "danger", text: `Acknowledgement blocked for ${venue}: ${result.reason ?? "unknown reason"}.` });
      else {
        waitingForStatus = true;
        const status = exec?.status();
        const venueStatus = status?.venues.find((v) => v.venue === venue);
        const pending = exec ? pendingAcknowledgements(exec).keys : noPendingAcknowledgements;
        if (exec && pending.has(key) && venueStatus) {
          const acceptedSnapshots = acknowledgementSnapshotByExec.get(exec) ?? new Map<string, number>();
          acceptedSnapshots.set(key, exec.getSnapshot().statusSnapshotRevision);
          acknowledgementSnapshotByExec.set(exec, acceptedSnapshots);
        }
        toast?.push({ level: "warn", text: `Acknowledgement accepted for ${venue}; waiting for live venue status.` });
      }
    } catch {
      toast?.push({ level: "warn", text: `Acknowledgement outcome unknown for ${venue}; verify venue status.` });
    } finally {
      if (!waitingForStatus) {
        if (exec) acknowledgementSnapshotByExec.get(exec)?.delete(key);
        const pending = exec ? pendingAcknowledgements(exec).keys : noPendingAcknowledgements;
        const next = new Set(pending); next.delete(key);
        savePendingAcknowledgements(next);
      }
    }
  };
  // A later add can reuse a removed ID. Clear edits that have yet to blur
  // so the new template displays its own values.
  const removeTemplate = (id: string) => {
    setTemplates((ts) => ts.filter((t) => t.id !== id));
    setDeck((d) => ({ ...d, rows: removeDeckPlacement(d.rows, id) }));
    clearRawEdit(`${id}:offset`);
    clearRawEdit(`${id}:size`);
    clearRawEdit(`${id}:cushion`);
  };
  // Reorder (4a): swap two adjacent templates by id. Bounds-checked so the
  // move buttons are simple no-ops (never throw) if somehow clicked past the
  // array edge; the header row disables them there anyway.
  const moveTemplate = (id: string, dir: -1 | 1) =>
    setTemplates((ts) => {
      const i = ts.findIndex((t) => t.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= ts.length) return ts;
      const next = ts.slice();
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  const addPlace = () => setTemplates((ts) => [...ts, {
    kind: "place", id: nextTemplateId("tmpl", ts), label: "New", side: "BUY", type: "LIMIT", tif: "DAY", session: "AUTO",
    priceSource: "Ask", priceOffset: 0, priceOffsetUnit: "$", sizing: { mode: "Shares", shares: 100 },
  }]);
  const addManage = () => setTemplates((ts) => [...ts, {
    kind: "manage", id: nextTemplateId("mng", ts), label: "New action", action: "CancelLast",
  }]);
  const addRisk = () => setTemplates((ts) => [...ts, {
    kind: "risk", id: nextTemplateId("risk", ts), label: "Chart Risk Entry", mode: "Dollar", value: 100,
    ...(globalRiskConfigured ? { useGlobalStockRisk: true } : {}),
    buyCushion: { value: 0, unit: "$" }, sellCushion: { value: 0, unit: "$" },
  }]);
  // Reset replaces every template wholesale, so any live rawEdits entry —
  // even for an id that still exists after reset (default ids are fixed
  // strings) — must not survive it; otherwise the
  // display would keep showing pre-reset in-progress typed text instead of
  // snapping to the restored default value.
  const doReset = () => {
    const reset = normalizeOrderConfig({
      ...config,
      templates: DEFAULT_TEMPLATES.map((t) => ({ ...t })),
      hotkeyDeck: { rows: [], showHotkeyLabels: false },
    });
    setTemplates(reset.templates);
    setDeck(cloneHotkeyDeck(reset.hotkeyDeck));
    setRawEdits({});
  };
  const toggleDeck = (id: string, placed: boolean) => setDeck((d) => {
    if (!placed) return { ...d, rows: removeDeckPlacement(d.rows, id) };
    if (d.rows.some((row) => row.includes(id))) return d;
    const rows = d.rows.map((row) => [...row]);
    if (rows.length === 0) rows.push([]);
    rows[rows.length - 1].push(id);
    return { ...d, rows };
  });
  const addDeckRow = () => setDeck((d) => ({ ...d, rows: [...d.rows.map((row) => [...row]), []] }));
  const moveDeck = (id: string, targetRow: number, targetIndex: number) => setDeck((d) => ({ ...d, rows: moveDeckPlacement(d.rows, id, targetRow, targetIndex) }));
  const removeDeck = (id: string) => setDeck((d) => ({ ...d, rows: removeDeckPlacement(d.rows, id) }));
  const isPlaced = (id: string) => deck.rows.some((row) => row.includes(id));
  const places = templates.filter((t): t is PlaceOrderTemplate => t.kind === "place");

  const combos = templates.map((t) => t.hotkey ?? "").filter((c) => c !== "");
  const dupes = new Set(combos.filter((c, i) => combos.indexOf(c) !== i));
  const isDup = (t: ActionTemplate) => !!t.hotkey && dupes.has(t.hotkey);
  const chartBindings = places.map((t) => t.chartBinding ?? "").filter(Boolean);
  const duplicateChartBindings = new Set(chartBindings.filter((binding, i) => chartBindings.indexOf(binding) !== i));
  const hasConflict = dupes.size > 0 || duplicateChartBindings.size > 0;
  const manages = templates.filter((t) => t.kind === "manage");

  const sectionLabel: CSSProperties = { color: palette.textMuted, fontSize: 10, letterSpacing: 0.4, margin: "2px 0 6px" };
  const actionBtn: CSSProperties = { fontFamily: FONTS.sans };

  return (
    <div style={{ color: palette.text }}>
      <div data-testid="cheat-sheet" style={{ border: `1px solid ${palette.border}`, borderRadius: 4, padding: "6px 8px", marginBottom: 10 }}>
        <div style={{ color: palette.textMuted, fontSize: 10, letterSpacing: 0.4, marginBottom: 4 }}>CHEAT SHEET</div>
        {[{ label: "Place", rows: places }, { label: "Manage", rows: manages },{label:"Risk",rows:templates.filter(t=>t.kind === "risk")}].map((grp) => (
          <div key={grp.label} style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", marginBottom: 2 }}>
            <span style={{ width: 52, color: palette.textMuted }}>{grp.label}</span>
            {grp.rows.filter((t) => t.hotkey).map((t) => (
              <span key={t.id} style={{ display: "inline-flex", gap: 5, alignItems: "center" }}>
                <Keycap combo={t.hotkey as string} danger={isDup(t) || (t.kind === "manage" && t.action === "KillSwitch")} />
                <span style={{ color: isDup(t) ? palette.danger : palette.text }}>{t.label}</span>
              </span>
            ))}
          </div>
        ))}
      </div>

      <DeckLayoutEditor
        palette={palette} rows={deck.rows} templates={templates} showHotkeyLabels={deck.showHotkeyLabels}
        onShowHotkeyLabels={(show) => setDeck((d) => ({ ...d, showHotkeyLabels: show }))}
        onAddRow={addDeckRow} onMove={moveDeck} onRemove={removeDeck}
      />

      <div style={sectionLabel}>TEMPLATES</div>
      {templates.map((t, i) => (
        <TemplateCard
          key={t.id} t={t} globalRiskConfigured={globalRiskConfigured} palette={palette} dup={isDup(t)}
          chartBindingDup={t.kind === "place" && !!t.chartBinding && duplicateChartBindings.has(t.chartBinding)}
          isFirst={i === 0} isLast={i === templates.length - 1}
          rawEdits={rawEdits} setRawEdit={setRawEdit} clearRawEdit={clearRawEdit}
          patch={patch} clearChartBinding={clearChartBinding} requestChartBinding={requestChartBinding} reviewChartBinding={reviewChartBinding}
          isPlaced={isPlaced(t.id)} onToggleDeck={toggleDeck}
          onRemove={removeTemplate} onMove={moveTemplate}
        />
      ))}

      <div style={{ display: "flex", gap: 6, marginTop: 10, alignItems: "center", position: "relative" }}>
        <Button data-testid="add-template" onClick={() => setAddOpen((v) => !v)} style={actionBtn}>+ Add ▾</Button>
        {addOpen && (
          <>
            <Button data-testid="add-place" onClick={() => { addPlace(); setAddOpen(false); }} style={actionBtn}>Order template</Button>
            <Button data-testid="add-manage" onClick={() => { addManage(); setAddOpen(false); }} style={actionBtn}>Management action</Button>
            <Button data-testid="add-risk" onClick={() => { addRisk(); setAddOpen(false); }} style={actionBtn}>Chart Risk Entry</Button>
          </>
        )}
        <Button variant="danger" confirm confirmLabel="Confirm reset" data-testid="reset-defaults" onClick={doReset} style={actionBtn}>Reset to defaults</Button>
      </div>

      <label style={{display:"block",marginTop:12}}><input type="checkbox" checked={riskAutoSend} onChange={(e) => setRiskAutoSend(e.target.checked)} /> Auto-send Chart Risk Entry on release / second click without preview confirmation</label>
      {liveVenues.some(v => v.broker === "mexc") && <Button type="button" style={{ marginTop: 8 }}
        onClick={e => reviewChartBinding(null, e.currentTarget)}>Review MEXC Live Chart Risk Entry</Button>}
      {liveVenues.some(v => v.broker === "bingx-live") && <Button type="button" style={{ marginTop: 8 }}
        onClick={e => reviewChartBinding(null, e.currentTarget)}>Review BingX Live Chart Risk Entry</Button>}
      <SettingsActions>
        <Button
          variant="primary" size="md" data-testid="save" disabled={hasConflict}
          onClick={() => {
            onSave(normalizeOrderConfig({ ...config, templates, hotkeyDeck: deck, chartRiskAutoSend:riskAutoSend }));
            toast?.push({ level: "success", text: "Order templates & hotkeys saved." });
            onClose?.();
          }}
        >
          Save
        </Button>
      </SettingsActions>
      {chartDisclosure && <Dialog title={chartDisclosure.templateId ? "Chart Order Gesture disclosure" : liveVenues.some(v => v.broker === "bingx-live") ? "Live Perpetual Chart Risk Entry" : "MEXC Live Chart Risk Entry"}
        onClose={() => closeChartDisclosure(false)} width={540}>
          {chartDisclosure.templateId && (
          <p style={{ fontSize: 12, lineHeight: 1.5, color: palette.textMuted }}>
            The selected modifier + click places this STOP_LIMIT or LIT Action Template at the clicked chart price using the chart&apos;s Link Group Execution Venue.
            When a live order is held by eTape, there is no broker order or protection before the trigger. eTape watches primary moomoo OpenD
            Last-Eligible Prints; if the engine or feed disconnects, trigger evaluation pauses and requires manual Resume.
          </p>
          )}
          <p style={{ fontSize: 12, lineHeight: 1.5, color: palette.textMuted }}>
            Settings acknowledges each named live account separately. Enablement applies to every order-entry method for that account and does not place an order.
            Paper/sim accounts do not require an acknowledgement. Stop-Limit and LIT each require a separate account acknowledgement. Enabling is immediate and remains enabled after closing
            Settings without saving template edits; template changes still require Save.
          </p>
          {liveVenues.some(v => v.broker === "mexc") && <p style={{ fontSize: 12, lineHeight: 1.5, color: palette.textMuted }}>
            On MEXC Live, Stop-Limit enables Chart Risk Entry. eTape holds the entry and protective stop. The stop needs a running engine, a fresh MEXC fair price and reconciled positions.
            After restarting or reconnecting following a feed gap, resume the stop in Account → Open Orders.
          </p>}
          {liveVenues.some(v => v.broker === "bingx-live") && <p style={{ fontSize: 12, lineHeight: 1.5, color: palette.textMuted }}>
            On BingX Live, Stop-Limit enables Chart Risk Entry. eTape holds the stop and needs a running engine, fresh BingX mark price and reconciled position data. When triggered it sends a market close for the entire position, including same-side fills placed directly on BingX. Auto can change isolated leverage when arming a flat entry. Resume paused stops in Account → Open Orders.
          </p>}
          <div role="group" aria-label="Live accounts" style={{ display: "flex", flexDirection: "column", gap: 6, margin: "12px 0" }}>
            {!venueStatuses ? <p role="status">Live account status unavailable. Reconnect to view accounts.</p>
              : liveVenues.length === 0 ? <p>No configured live accounts. Chart gestures can still be saved.</p>
                : liveVenues.filter(v => chartDisclosure.templateId || v.broker === "mexc" || v.broker === "bingx-live").map((v) => <div key={v.venue} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12,
                    padding: 8, border: `1px solid ${palette.border}`, borderRadius: 4 }}>
                  <span>{v.broker} live · {v.venue}</span>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {(["STOP_LIMIT", "LIMIT_IF_TOUCHED"] as const).filter(kind => chartDisclosure.templateId || kind === "STOP_LIMIT").map((kind) => {
                      const key = ackKey(v.venue, kind);
                      const enabled = kind === "STOP_LIMIT" ? v.heldStopLimitAcknowledged : v.heldLimitIfTouchedAcknowledged;
                      return enabled
                        ? <span role="status" key={kind}>{kind === "LIMIT_IF_TOUCHED" ? "LIT enabled" : "Stop-Limit enabled"}</span>
                        : <Button key={kind} type="button" disabled={!commands || pending.has(key)}
                            onClick={() => void acknowledgeVenue(v.venue, kind)}>
                            {pending.has(key) ? "Waiting for account status…" : `I understand — enable ${kind === "LIMIT_IF_TOUCHED" ? "LIT" : "Stop-Limit"} for ${v.venue}`}
                          </Button>;
                    })}
                  </div>
                </div>)}
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Button ref={disclosureCancelRef} type="button" onClick={() => closeChartDisclosure(false)}>Not now</Button>
            <Button type="button" variant="primary" onClick={() => closeChartDisclosure(true)}>
              {chartDisclosure.binding ? "Continue setup" : "Done"}
            </Button>
          </div>
      </Dialog>}
    </div>
  );
}
