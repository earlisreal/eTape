import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import type { ExecStore } from "../../data/ExecStore";
import type { AckMsg } from "../../wire/contract";
import { Button } from "../controls/Button";
import { useDismissibleLayer } from "../controls/useDismissibleLayer";
import { CHART_RISK_MODES, isChartRiskMode, validChartRiskValue, type ChartRiskMode } from "./globalChartRisk";
import { useOrderConfig } from "./useOrderConfig";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const amount = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 15 });

export function GlobalChartRiskControl({ exec, venue, sendCommand, onManagePresets }: {
  exec: ExecStore;
  venue: string | undefined;
  sendCommand: (name: string, args: unknown) => Promise<AckMsg>;
  onManagePresets: () => void;
}): JSX.Element {
  const { config, loaded, globalRisk, saveGlobalRisk } = useOrderConfig();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<ChartRiskMode>("Dollar");
  const [rawValue, setRawValue] = useState("");
  const [pending, setPending] = useState(false);
  const [, expireBalance] = useState(0);
  const [error, setError] = useState("");
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const layer = useRef<HTMLFormElement>(null);
  const picker = useRef<HTMLSelectElement>(null);
  const id = useId();
  const subscribe = useCallback((listener: () => void) => open && mode !== "Dollar" && venue
    ? exec.subscribe(listener) : () => {}, [exec, mode, open, venue]);
  const account = useSyncExternalStore(subscribe, () =>
    open && mode !== "Dollar" && venue ? exec.getSnapshot().accounts.get(venue) : undefined);

  useDismissibleLayer(layer, () => setOpen(false), { enabled: open, anchor, dismissible: !pending });
  useEffect(() => {
    if (open) picker.current?.focus();
  }, [open]);
  useEffect(() => {
    if (!account) return;
    const remaining = account.tsMs + 30001 - Date.now();
    if (remaining <= 0) return;
    const timeout = window.setTimeout(() => expireBalance((n) => n + 1), remaining);
    return () => window.clearTimeout(timeout);
  }, [account]);
  useEffect(() => {
    if (!open || !venue || mode === "Dollar") return;
    const panelId = "global-chart-risk";
    void sendCommand("SetAccountDemand", { panelId, venue }).catch(() => {});
    return () => { void sendCommand("SetAccountDemand", { panelId, venue: "" }).catch(() => {}); };
  }, [open, venue, mode, sendCommand]);

  const setEditorMode = (next: ChartRiskMode) => {
    setMode(next);
    setRawValue(globalRisk?.values[next]?.toString() ?? "");
    setError("");
  };
  const apply = async () => {
    const value = Number(rawValue);
    if (pending || !validChartRiskValue(mode, value)) return;
    setPending(true);
    setError("");
    try {
      await saveGlobalRisk(mode, value);
      setOpen(false);
      anchor?.focus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save Global Risk.");
    } finally {
      setPending(false);
    }
  };

  const balance = mode === "CashPct" ? account?.availableCash : account?.buyingPower;
  const age = account ? Date.now() - account.tsMs : Infinity;
  const riskAmount = Number(rawValue);
  const balanceIsFresh = balance !== undefined && Number.isFinite(balance) && balance >= 0 && age >= -1000 && age <= 30000;
  const equivalent = balanceIsFresh && validChartRiskValue(mode, riskAmount) ? riskAmount / 100 * balance : undefined;
  const activeValue = globalRisk?.values[globalRisk.mode];
  const summary = !globalRisk || activeValue === undefined ? "" : globalRisk.mode === "Dollar"
    ? "$" + amount.format(activeValue)
    : amount.format(activeValue) + "% " + CHART_RISK_MODES[globalRisk.mode].suffix;
  const stockPresets = config.templates.filter(t => t.kind === "risk" && !t.perpetual);
  const linkedCount = stockPresets.filter(t => t.kind === "risk" && t.useGlobalStockRisk).length;

  return <>
    <Button ref={setAnchor} className={globalRisk ? "global-chart-risk-active" : undefined}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => {
        if (pending) return;
        if (!open) setEditorMode(globalRisk?.mode ?? "Dollar");
        setOpen(!open);
      }}>
      Chart Risk{summary && <> <span className="mono">{summary}</span></>}
    </Button>
    {open && <form ref={layer} id={id} role="dialog" aria-label="Global chart risk" className="popover global-chart-risk"
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) event.stopPropagation();
      }}
      onSubmit={(event) => { event.preventDefault(); void apply(); }}>
      <strong>Global chart risk</strong>
      <div className="global-chart-risk-presets">
        <span className="global-chart-risk-note">{!loaded ? "Loading stock presets…" : stockPresets.length
          ? `${linkedCount} of ${stockPresets.length} stock ${stockPresets.length === 1 ? "preset" : "presets"} linked`
          : "No U.S. stock risk presets"}</span>
        <Button variant="quiet" disabled={pending} onClick={() => {
          anchor?.focus();
          setOpen(false);
          onManagePresets();
        }}>
          Manage stock presets
        </Button>
      </div>
      <div className="global-chart-risk-fields">
        <label>Risk mode<select ref={picker} className="field" value={mode} disabled={pending}
          onChange={(event) => { if (isChartRiskMode(event.target.value)) setEditorMode(event.target.value); }}>
          {Object.entries(CHART_RISK_MODES).map(([key, option]) => <option key={key} value={key}>{option.label}</option>)}
        </select></label>
        <label>{mode === "Dollar" ? "Risk in USD" : "Risk percentage"}
          <input type="number" className="field" required step="any" max={mode === "Dollar" ? undefined : 100}
            disabled={pending} value={rawValue} onChange={(event) => { setRawValue(event.target.value); setError(""); }} />
        </label>
      </div>
      <div className="global-chart-risk-footer">
        {mode !== "Dollar" && <span className="global-chart-risk-note">
          {!venue ? "Focus a linked stock chart for a dollar estimate." : equivalent !== undefined
            ? `${usd.format(equivalent)} at ${usd.format(balance ?? 0)} ${mode === "CashPct" ? "available cash" : "buying power"} · ${venue}`
            : `Dollar estimate unavailable · ${venue}`}
        </span>}
        <Button type="submit" variant="primary" disabled={pending || !validChartRiskValue(mode, riskAmount)}>
          {pending ? "Applying…" : "Apply"}
        </Button>
      </div>
      {error && <span role="alert" style={{ color: "var(--danger)" }}>{error}</span>}
    </form>}
  </>;
}
