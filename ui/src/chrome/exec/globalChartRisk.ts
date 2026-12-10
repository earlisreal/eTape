import type { RiskEntryTemplate } from "./actionTemplate";

export const GLOBAL_CHART_RISK_KEY = "globalChartRisk";
export type ChartRiskMode = RiskEntryTemplate["mode"];

export const CHART_RISK_MODES = {
  Dollar: { label: "Fixed dollar", suffix: "" },
  CashPct: { label: "Available cash %", suffix: "cash" },
  BuyingPowerPct: { label: "Buying power %", suffix: "BP" },
} satisfies Record<ChartRiskMode, { label: string; suffix: string }>;

export interface GlobalChartRisk {
  mode: ChartRiskMode;
  values: Partial<Record<ChartRiskMode, number>>;
}

export function isChartRiskMode(value: unknown): value is ChartRiskMode {
  return typeof value === "string" && Object.hasOwn(CHART_RISK_MODES, value);
}

export function validChartRiskValue(mode: ChartRiskMode, value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && (mode === "Dollar" || value <= 100);
}

export function normalizeGlobalChartRisk(raw: unknown): GlobalChartRisk | undefined {
  const risk = raw as Partial<GlobalChartRisk> | null | undefined;
  if (!isChartRiskMode(risk?.mode) || !validChartRiskValue(risk.mode, risk.values?.[risk.mode])) return undefined;
  const values: GlobalChartRisk["values"] = {};
  for (const mode of Object.keys(CHART_RISK_MODES).filter(isChartRiskMode)) {
    const value = risk.values?.[mode];
    if (validChartRiskValue(mode, value)) values[mode] = value;
  }
  return { mode: risk.mode, values };
}
