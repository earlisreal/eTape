import { useEffect, useRef, useState } from "react";
import type { ExecStore } from "../data/ExecStore";
import type { QueryTopBarEligibilityArgs, TopBarEligibility, TopBarSession } from "../gen/wsmsg";
import type { Palette } from "../render/palette";
import type { TopBarCommands } from "./TopBar";
import { InstrumentEligibilityTiles, type EligibilityTileState } from "./InstrumentEligibilityTiles";

type WarningTile = "Tradable" | "Shortable";
type Tile = { letter: string; name: string; state: EligibilityTileState; detail?: string | undefined };
type History = { checkedMs?: number; warnings?: Partial<Record<WarningTile, { detail: string; selection: string }>> };

function remember(history: Map<string, History>, key: string, entry: History): void {
  history.delete(key);
  history.set(key, entry);
  const oldest = history.keys().next().value;
  if (history.size > 128 && oldest !== undefined) history.delete(oldest);
}

const CHECK_TIME = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", dateStyle: "short", timeStyle: "medium",
});
const SESSION_NAMES: Record<string, string> = {
  pre: "Pre-market", rth: "Regular hours", post: "After-hours", overnight: "Overnight", closed: "Closed",
};

function rejectionTile(reason: string): WarningTile | undefined {
  if (/\basset\s+[^\s]+\s+is not trade?able\b/i.test(reason)) return "Tradable";
  if (/\b(cannot be sold short|(?:is )?not shortable)\b/i.test(reason)) return "Shortable";
}

function yesNo(value: boolean | null | undefined): string {
  return value == null ? "Unknown" : value ? "Yes" : "No";
}

function alpacaTiles(value: TopBarEligibility | undefined, phase: string): Tile[] {
  const flags = value?.flags;
  const inactive = value?.status === "inactive";
  const tradable = inactive ? false : flags?.tradable;
  const shortable = flags?.shortable;
  let short: EligibilityTileState;
  if (tradable === false || shortable === false) short = false;
  else if (value?.status === "active" && tradable && shortable) {
    if (value.borrow === "easy_to_borrow") short = true;
    if (value.borrow === "hard_to_borrow") short = "locate";
  }
  const borrow = value?.borrow === "easy_to_borrow" ? "Easy to borrow"
    : value?.borrow === "hard_to_borrow" ? `Hard to borrow${short === "locate" ? ". A locate is required for a short" : ""}`
      : "Borrow classification unknown";
  const fractionable = flags?.fractionable;
  const fractionalEH = flags?.fractionalEhEnabled;
  const fractional = phase === "rth" ? fractionable
    : phase === "pre" || phase === "post" ? fractionable === false || fractionalEH === false
      ? false : fractionable && fractionalEH : undefined;
  return [
    { letter: "T", name: "Tradable", state: tradable, detail: inactive ? "Tradable: No (inactive)" : undefined },
    { letter: "M", name: "Marginable", state: flags?.marginable },
    { letter: "S", name: "Shortable", state: short,
      detail: `Shortable: ${yesNo(shortable)}. ${borrow}${tradable === false ? ". Asset is not tradable" : ""}` },
    { letter: "F", name: "Fractionable", state: fractional,
      detail: `Fractionable in ${SESSION_NAMES[phase] ?? "current session"}: ${yesNo(fractional)}` },
  ];
}

export function AlpacaEligibilityTiles({ venue, symbol, selection, commands, connected, exec, palette, windowId }: {
  venue: string | undefined; symbol: string | undefined; selection: string | undefined;
  commands: TopBarCommands | undefined; connected: boolean; exec: ExecStore | undefined; palette: Palette;
  windowId: string | undefined;
}): JSX.Element | null {
  const stock = symbol?.trim().toUpperCase();
  const key = venue && stock?.startsWith("US.") && selection ? `${venue}\u0000${stock}` : "";
  const currentSelection = key ? selection : undefined;
  const [phase, setPhase] = useState("");
  const [rejection, setRejection] = useState<{ key: string; selection: string; refresh: string }>();
  const history = useRef(new Map<string, History>());
  const lastRequest = useRef<{ selection: string; online: boolean } | undefined>(undefined);
  const visit = useRef(0);
  const usedRejections = useRef(new Set<string>());
  const rejectionRefresh = rejection?.key === key && rejection.selection === currentSelection ? rejection.refresh : undefined;
  const refresh = rejectionRefresh ?? currentSelection;
  const [display, setDisplay] = useState<{ key: string; refresh: string; value?: TopBarEligibility; message?: string }>();
  const sendQuery = commands?.sendQueryIfOpen ?? commands?.sendQuery;

  useEffect(() => {
    if (!exec || !key || !currentSelection) return;
    return exec.onOrderRejected((order) => {
      if (order.venue !== venue || order.symbol.toUpperCase() !== stock) return;
      const tile = rejectionTile(order.rejectReason);
      if (!tile) return;
      const refreshID = `reject:${order.id}:${order.updatedMs}`;
      if (usedRejections.current.has(refreshID)) return;
      usedRejections.current.add(refreshID);
      if (usedRejections.current.size > 128) {
        usedRejections.current.delete(usedRejections.current.values().next().value!);
      }
      const previous = history.current.get(key);
      remember(history.current, key, { ...previous, warnings: {
        ...previous?.warnings, [tile]: { detail: order.rejectReason, selection: currentSelection },
      } });
      setRejection({ key, selection: currentSelection, refresh: refreshID });
    });
  }, [exec, key, currentSelection, venue, stock]);

  const hasTarget = !!key;
  useEffect(() => {
    if (!hasTarget || !connected || !sendQuery) return;
    let active = true;
    let timer: number | undefined;
    const update = async () => {
      try {
        const session = await sendQuery("QueryTopBarSession", {}) as TopBarSession;
        if (!active) return;
        setPhase(session.phase);
        if (session.phaseRefreshMs > 0) timer = window.setTimeout(() => void update(), session.phaseRefreshMs);
      } catch {
        if (active) setPhase("");
      }
    };
    void update();
    return () => { active = false; window.clearTimeout(timer); };
  }, [hasTarget, connected, sendQuery]);

  useEffect(() => {
    if (!key || !venue || !stock || !currentSelection || !refresh) {
      lastRequest.current = undefined;
      return;
    }
    const prior = lastRequest.current;
    lastRequest.current = { selection: currentSelection, online: connected };
    if (!connected || !sendQuery) {
      setDisplay(undefined);
      return;
    }

    let active = true;
    let timer: number | undefined;
    let retried429 = false;
    const args: QueryTopBarEligibilityArgs = { venue, symbol: stock, refresh };
    if (prior?.selection === currentSelection && !prior.online) {
      args.reconnect = true;
      if (windowId) {
        args.window = windowId;
        args.visit = ++visit.current;
      }
    }
    setDisplay({ key, refresh, message: "Checking with Alpaca" });
    const update = async () => {
      try {
        const value = await sendQuery("QueryTopBarEligibility", args) as TopBarEligibility;
        if (!active || venue !== value.venue || stock !== value.symbol || refresh !== value.refresh) return;
        if (value.retryMs) {
          setDisplay({ key, refresh, message: "Waiting for Alpaca request capacity" });
          if (!value.rateLimited || !retried429) {
            retried429 ||= !!value.rateLimited;
            timer = window.setTimeout(() => void update(), value.retryMs);
          }
          return;
        }
        if (value.error || value.checkedMs == null) {
          setDisplay({ key, refresh, message: value.error ?? "Alpaca eligibility unavailable" });
          return;
        }
        const warnings = history.current.get(key)?.warnings;
        const retainedWarnings = Object.fromEntries(Object.entries(warnings ?? {})
          .filter(([, warning]) => warning.selection === currentSelection));
        remember(history.current, key, { checkedMs: value.checkedMs, warnings: retainedWarnings });
        setDisplay({ key, refresh, value });
      } catch {
        if (active) setDisplay({ key, refresh, message: "Alpaca eligibility unavailable" });
      }
    };
    void update();
    return () => { active = false; window.clearTimeout(timer); };
  }, [key, venue, stock, currentSelection, refresh, connected, sendQuery, windowId]);

  if (!key) return null;
  const current = display?.key === key && display.refresh === refresh ? display : undefined;
  const shown = connected ? current?.value : undefined;
  const message = connected ? current?.message ?? "Checking with Alpaca" : "Disconnected";
  const previous = history.current.get(key);
  const checked = previous?.checkedMs == null ? "Never checked" : `Last checked ${CHECK_TIME.format(previous.checkedMs)} ET`;
  const tiles = alpacaTiles(shown, phase).map(({ letter, name, state, detail }) => {
    const warning = name === "Tradable" || name === "Shortable" ? previous?.warnings?.[name] : undefined;
    const status = shown ? detail ?? `${name}: ${yesNo(state === "locate" ? true : state)}` : `${name}: ${message}`;
    const label = `${status}\n${checked}${warning ? `\nAlpaca rejected the order: ${warning.detail}` : ""}`;
    return { letter, name, state, label, warning: !!warning };
  });
  return <InstrumentEligibilityTiles tiles={tiles} palette={palette} />;
}
