// Action templates: one saved recipe, two triggers (a hotkey binding and a ticket
// preset button), edited in one settings screen and stored engine-side under the
// config key `orderConfig`. (ui-design §Order entry & hotkeys.)
import type { Side, OrderType, TIF, OrderSession, VenueID, LimitCushion, TrailConfig } from "../../wire/contract";
import type { SizingSpec } from "./sizing";
import type { PriceSource, PriceOffsetUnit } from "./priceSource";
import {newTrailConfig} from "./trailing";

export type DeckColor = "auto" | "green" | "red" | "bronze" | "neutral" | "danger";
export type ChartBinding = "Ctrl" | "Alt" | "Shift" | "Ctrl+Alt" | "Ctrl+Shift" | "Alt+Shift";
export const CHART_BINDINGS: ChartBinding[] = ["Ctrl", "Alt", "Shift", "Ctrl+Alt", "Ctrl+Shift", "Alt+Shift"];

export interface HotkeyDeckConfig {
  rows: string[][];
  showHotkeyLabels: boolean;
}

export function validBookLevel(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 60 ? value : undefined;
}

export interface PlaceOrderTemplate {
  bookLevel?: number | undefined;
	trail?: TrailConfig;
  kind: "place";
  id: string; label: string;
  side: Side; type: OrderType; tif: TIF;
  session?: OrderSession;   // absent => "AUTO" (every persisted config is already valid)
  priceSource: PriceSource; priceOffset: number;
  priceOffsetUnit?: PriceOffsetUnit;   // absent => "$" (every persisted config is already valid)
  limitCushion?: number;               // STOP_LIMIT/LIT; absent => 0
  limitCushionUnit?: PriceOffsetUnit;  // STOP_LIMIT/LIT; absent => "$"
  chartBinding?: ChartBinding;         // conditional orders only; unique exact modifier+click binding
  sizing: SizingSpec;
  hotkey?: string;   // normalized combo, e.g. "Ctrl+1" (see hotkeys.ts)
  deck?: boolean;   // absent => hotkey-only, not shown in deck
  deckColor?: DeckColor;   // absent => "auto"
}
export const MANAGEMENT_ACTIONS = ["CancelLast", "CancelAllFocused", "CancelAllEverything", "KillSwitch"] as const;
export type ManagementAction = typeof MANAGEMENT_ACTIONS[number];
export interface ManagementTemplate { kind: "manage"; id: string; label: string; action: ManagementAction; hotkey?: string; deck?: boolean; deckColor?: DeckColor }
export const defaultLeverageCap = 10;
export interface PerpetualRiskLeverage {
  leverage?: number;
  leverageCap?: number;
  bingxExchangeLeverage?: boolean;
}
export interface CandleRiskEntry {
  side: "BUY" | "SHORT";
  entryTicks?: number;
  protectionTicks?: number;
}

export interface ImmediateStockRiskEntry {
  direction: "AUTO" | "BUY" | "SHORT";
  selection: "price" | "candle";
  protectionTicks?: number | undefined;
  cancelAfterMs: number;
}

export function candleOffsetTicks(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 1;
}

export interface RiskEntryTemplate {
  immediate?: ImmediateStockRiskEntry | undefined;
  candle?: CandleRiskEntry | undefined;
  auto?: PerpetualRiskLeverage | undefined;
  perpetual?: (PerpetualRiskLeverage & { side: "BUY" | "SHORT" }) | undefined;
	protection?: TrailConfig | undefined;
  kind: "risk"; id: string; label: string; hotkey?: string; deck?: boolean; deckColor?: DeckColor;
  mode: "Dollar" | "CashPct" | "BuyingPowerPct"; value: number;
  useGlobalStockRisk?: boolean | undefined;
  buyCushion: LimitCushion; sellCushion: LimitCushion;
  marketOnTriggerRth?: boolean | undefined;
  entryStopDistancePct?: number | undefined;
  protectionStopDistancePct?: number | undefined;
}
export type ActionTemplate = PlaceOrderTemplate | ManagementTemplate | RiskEntryTemplate;

export const CHART_RISK_ENTRY_EVENT = "etape-chart-risk-entry";
export function initiateChartRiskEntry(template: RiskEntryTemplate): boolean {
  const detail = { template, handled: false };
  window.dispatchEvent(new CustomEvent(CHART_RISK_ENTRY_EVENT, { detail }));
  return detail.handled;
}

// The whole editable order-entry config; persisted as one blob (fewer round-trips).
export interface OrderConfig {
  chartRiskAutoSend?: boolean;
  templates: ActionTemplate[];
  activeVenue: VenueID;
  extHoursMarketBufferPct?: number;   // absent => 1.0; clamped [0.1, 10] in normalizeOrderConfig
  autoUnlockOnStartup?: boolean;   // absent => false (trading boots locked, the safe default)
  hotkeyDeck?: HotkeyDeckConfig;   // absent at the type boundary for legacy configs
}
export const ORDER_CONFIG_KEY = "orderConfig";

// Shared constants for ext-hours market buffer percentage editing, used by
// normalizeOrderConfig clamping logic and by UI components (OrderSettingsSection, etc.)
export const EXT_BUFFER_MIN = 0.1;
export const EXT_BUFFER_MAX = 10;
export const EXT_BUFFER_STEP = 0.1;

// Intentionally empty: eTape ships with NO default order templates or hotkeys.
// A fresh install (engine has no stored `orderConfig`) starts blank; the user
// builds templates/hotkeys in Settings → Orders & hotkeys. Do not re-seed.
export const DEFAULT_TEMPLATES: ActionTemplate[] = [];

export const DEFAULT_ORDER_CONFIG: OrderConfig = { templates: DEFAULT_TEMPLATES, activeVenue: "" };

function unusedTemplateId(baseId: string, usedIds: ReadonlySet<string>): string {
  let id = baseId;
  for (let suffix = 2; usedIds.has(id); suffix++) id = `${baseId}-${suffix}`;
  return id;
}

export function nextTemplateId(prefix: string, templates: readonly ActionTemplate[]): string {
  const count = templates.length;
  return unusedTemplateId(`${prefix}-${count + 1}-${Math.max(1, count)}`, new Set(templates.map((t) => t.id)));
}

// normalizeOrderConfig is the single migration point applied where a config
// enters the app (OrderConfigProvider on load, and to DEFAULT_ORDER_CONFIG).
// It converts legacy PositionFraction `fraction` to `pct`, defaults a missing
// price-offset unit to "$", defaults a missing session to "AUTO" (a
// config saved before this feature landed keeps today's clock-inferred
// submit behavior), and defaults a missing `extHoursMarketBufferPct` to 1.0
// (clamped [0.1, 10]). Idempotent; manage templates pass through.
function normalizeTemplate(t: ActionTemplate): ActionTemplate {
  if (t.kind === "risk") {
    const cushion = (c: LimitCushion | undefined): LimitCushion => ({value: Number.isFinite(c?.value) ? Math.max(0,c!.value) : 0, unit: c?.unit === "%" ? "%" : "$", ...(!t.perpetual && validBookLevel(c?.bookLevel) ? {bookLevel:c!.bookLevel} : {})});
    const sellCushion=cushion(t.sellCushion);
    const mode = t.mode === "CashPct" || t.mode === "BuyingPowerPct" ? t.mode : "Dollar";
    const candle = !t.auto && !t.perpetual && (t.candle?.side === "BUY" || t.candle?.side === "SHORT")
      ? {side: t.candle.side, entryTicks: candleOffsetTicks(t.candle.entryTicks), protectionTicks: candleOffsetTicks(t.candle.protectionTicks)}
      : undefined;
    const raw = t.immediate;
    const immediate: ImmediateStockRiskEntry | undefined = raw && !t.auto && !t.perpetual && !candle ? {
      direction: raw.direction === "BUY" || raw.direction === "SHORT" ? raw.direction : "AUTO",
      selection: raw.selection === "candle" ? "candle" : "price",
      protectionTicks: candleOffsetTicks(raw.protectionTicks),
      cancelAfterMs: Number.isSafeInteger(raw.cancelAfterMs) && raw.cancelAfterMs >= 0 && raw.cancelAfterMs <= 9_223_372_036_854
        ? raw.cancelAfterMs : 2000,
    } : undefined;
    return {...t, candle, immediate, mode: t.auto && mode === "BuyingPowerPct" ? "CashPct" : mode,
      useGlobalStockRisk: !t.perpetual && t.useGlobalStockRisk === true ? true : undefined,
      value: Number.isFinite(t.value) ? Math.max(0, t.mode === "Dollar" ? t.value : Math.min(100,t.value)) : 0,
      buyCushion: cushion(t.buyCushion), sellCushion,
      marketOnTriggerRth: !t.perpetual && t.marketOnTriggerRth === true ? true : undefined,
      entryStopDistancePct: typeof t.entryStopDistancePct === "number" && Number.isFinite(t.entryStopDistancePct) && t.entryStopDistancePct >= 0 ? t.entryStopDistancePct : undefined,
      protectionStopDistancePct: typeof t.protectionStopDistancePct === "number" && Number.isFinite(t.protectionStopDistancePct) && t.protectionStopDistancePct >= 0 ? t.protectionStopDistancePct : undefined,
      ...(t.protection?{protection:normalizeTrail({...t.protection,cushion:sellCushion},{...newTrailConfig(),pricing:"CUSHION",cushion:sellCushion})}:{})};
  }
  if (t.kind !== "place") return t;
  let sizing = t.sizing;
  if (sizing.mode === "PositionFraction" && sizing.pct === undefined) {
    sizing = { ...sizing, pct: sizing.fraction === "half" ? 50 : 100 };
  }
  const base = { ...t };
  const level = validBookLevel(t.bookLevel);
  delete base.bookLevel;
  if (level && (t.type === "STOP_LIMIT" || t.type === "LIMIT_IF_TOUCHED" ||
      t.type === "LIMIT" && (t.priceSource === "Bid" || t.priceSource === "Ask"))) base.bookLevel = level;
  if(t.type==="TRAILING_STOP")base.trail=normalizeTrail(t.trail,newTrailConfig(t.side==="COVER"?"COVER":"SELL"));
  delete base.chartBinding;
  delete base.limitCushion;
  delete base.limitCushionUnit;
  if (t.type !== "STOP_LIMIT" && t.type !== "LIMIT_IF_TOUCHED") return { ...base, priceOffsetUnit: t.priceOffsetUnit ?? "$", session: t.session ?? "AUTO", sizing };
  const cushion = Number.isFinite(t.limitCushion) ? Math.max(0, t.limitCushion ?? 0) : 0;
  const binding = normalizeChartBinding(t.chartBinding);
  return {
    ...base,
    priceOffsetUnit: t.priceOffsetUnit ?? "$", session: t.session ?? "AUTO", sizing,
    limitCushion: cushion, limitCushionUnit: t.limitCushionUnit === "%" ? "%" : "$",
    ...(binding ? { chartBinding: binding } : {}),
  };
}

function normalizeTrail(value:unknown,defaults:TrailConfig):TrailConfig {
  const raw=isRecord(value)?value:{};
  const text=(key:string,fallback:string)=>typeof raw[key]==="string"?raw[key]:fallback;
  const amount=(key:string):LimitCushion=>{
    const input=isRecord(raw[key])?raw[key]:{};
    const fallback=key==="cushion"?defaults.cushion:{value:0,unit:"$"};
    return {value:typeof input.value==="number"&&Number.isFinite(input.value)?input.value:fallback.value,unit:typeof input.unit==="string"?input.unit:fallback.unit,...(validBookLevel(input.bookLevel)?{bookLevel:input.bookLevel as number}:{})};
  };
  const sessions=isRecord(raw.sessions)?{pre:raw.sessions.pre===true,rth:raw.sessions.rth===true,post:raw.sessions.post===true}:defaults.sessions;
  return {mode:text("mode",defaults.mode),value:typeof raw.value==="number"&&Number.isFinite(raw.value)?raw.value:0,
    pricing:text("pricing",defaults.pricing),quoteSide:text("quoteSide",defaults.quoteSide??"BID"),timeframe:text("timeframe",defaults.timeframe??"1m"),
    ...(validBookLevel(raw.bookLevel)?{bookLevel:raw.bookLevel as number}:{}),sessions,cushion:amount("cushion"),buffer:amount("buffer"),offset:amount("offset")};
}

export function normalizeChartBinding(value: unknown): ChartBinding | undefined {
  if (typeof value !== "string") return undefined;
  const modifiers = value.split("+");
  if (modifiers.length < 1 || modifiers.length > 2 || modifiers.some((modifier) => !["Ctrl", "Alt", "Shift"].includes(modifier))) return undefined;
  if (new Set(modifiers).size !== modifiers.length) return undefined;
  const canonical = ["Ctrl", "Alt", "Shift"].filter((modifier) => modifiers.includes(modifier)).join("+");
  return CHART_BINDINGS.includes(canonical as ChartBinding) ? canonical as ChartBinding : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeHotkeyDeck(raw: unknown, templates: ActionTemplate[]): HotkeyDeckConfig {
  const explicit = raw !== undefined;
  const source = isRecord(raw) && Array.isArray(raw.rows) ? raw.rows : !explicit
    ? [templates.filter((t) => t.deck).map((t) => t.id)]
    : [];
  const templateIds = new Set(templates.map((t) => t.id));
  const placed = new Set<string>();
  const rows: string[][] = [];

  for (const row of source) {
    if (!Array.isArray(row)) continue;
    const next: string[] = [];
    for (const id of row) {
      if (typeof id !== "string" || !templateIds.has(id) || placed.has(id)) continue;
      placed.add(id);
      next.push(id);
    }
    if (next.length > 0) rows.push(next);
  }

  return { rows, showHotkeyLabels: isRecord(raw) && raw.showHotkeyLabels === true };
}

export function normalizeOrderConfig(config: OrderConfig): OrderConfig {
  const raw = config.extHoursMarketBufferPct;
  const extHoursMarketBufferPct = raw === undefined || Number.isNaN(raw) ? 1.0 : Math.min(EXT_BUFFER_MAX, Math.max(EXT_BUFFER_MIN, raw));
  const normalized = config.templates.filter(t=>t.kind!=="manage" || MANAGEMENT_ACTIONS.includes(t.action)).map(normalizeTemplate);
  const usedChartBindings = new Set<ChartBinding>();
  const templates = normalized.map((template) => {
    if (template.kind !== "place" || !template.chartBinding) return template;
    if (usedChartBindings.has(template.chartBinding)) {
      const withoutBinding = { ...template };
      delete withoutBinding.chartBinding;
      return withoutBinding;
    }
    usedChartBindings.add(template.chartBinding);
    return template;
  });
  const hotkeyDeck = normalizeHotkeyDeck((config as { hotkeyDeck?: unknown }).hotkeyDeck, templates);
  const placed = new Set(hotkeyDeck.rows.flat());
  // The Deck resolves duplicate IDs to the last template with that ID. Keep
  // that ID on the same template so repairing settings preserves the action.
  const lastIndexById = new Map(templates.map((t, index) => [t.id, index]));
  const usedIds = new Set(lastIndexById.keys());
  return {
    ...config,
    chartRiskAutoSend: config.chartRiskAutoSend === true,
    extHoursMarketBufferPct,
    templates: templates.map((t, index) => {
      const id = lastIndexById.get(t.id) === index ? t.id : unusedTemplateId(t.id, usedIds);
      usedIds.add(id);
      return { ...t, id, deck: placed.has(id) };
    }),
    hotkeyDeck,
  };
}
