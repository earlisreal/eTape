import { useMemo, useState, useSyncExternalStore } from "react";
import type { PanelProps } from "./registry";
import { useTheme } from "../ThemeProvider";
import { formatTapeTime } from "../../render/format";
import type { Palette } from "../../render/palette";
import { openNewsWindow } from "../windows";
import { formatDollarTurnover } from "../format";

// Mirrors the engine default; classification stays exclusively in the engine.
const CATALYST_MIN_SCORE = 50;

/** Classifies a news item's effective timestamp as "today" (bronze fresh treatment) vs an older, muted date. */
export function newsDateLabel(seenAtISO: string, nowMs: number): { label: string; today: boolean } {
  const d = new Date(seenAtISO);
  const now = new Date(nowMs);
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) return { label: "today", today: true };
  return { label: d.toLocaleDateString("en-US", { month: "short", day: "numeric" }), today: false };
}

function newsMeta(item: { published_at: string; published_precision: string; seen_at: string }, nowMs: number): { label: string; detail: string; today: boolean } {
  if (item.published_precision === "unknown" || !item.published_at) {
    return { label: "time unavailable", detail: `seen ${formatTapeTime(item.seen_at)}`, today: false };
  }
  const date = newsDateLabel(item.published_at, nowMs);
  return { label: date.label, detail: item.published_precision === "date" ? `seen ${formatTapeTime(item.seen_at)}` : formatTapeTime(item.published_at), today: date.today };
}

/** Bracket-style mono news-type tag — the ledger/tape vocabulary stand-in for a colored pill badge.
 * Falls back to "news" styling for any unrecognized type, matching the engine's own defensive default. */
function typeBadge(type: string, palette: Palette): JSX.Element {
  const kind = type === "notice" || type === "rating" ? type : "news";
  const cfg = kind === "notice"
    ? { label: "[NOTICE]", border: palette.border, color: palette.text }
    : kind === "rating"
    ? { label: "[RATING]", border: palette.accent, color: palette.accent } // the one spot of bronze in the news list — a rating is opinion, not fact
    : { label: "[NEWS]", border: palette.border, color: palette.textMuted };
  return (
    <span className="mono" style={{ fontSize: 9, border: `1px solid ${cfg.border}`, color: cfg.color, padding: "0 3px", marginRight: 4 }}>
      {cfg.label}
    </span>
  );
}

function catalystBadge(category: string, palette: Palette): JSX.Element | null {
  const labels: Record<string, string> = { earnings: "EARNINGS", guidance: "GUIDANCE", offering: "OFFERING", financing: "FINANCING", fda_clinical: "FDA", contract: "CONTRACT", merger_acquisition: "M&A", bankruptcy: "BANKRUPTCY", regulatory: "REGULATORY", analyst: "ANALYST", corporate_action: "CORP ACTION", halt: "HALT" };
  const label = labels[category];
  return label ? <span className="mono" style={{ fontSize: 9, border: `1px solid ${palette.accent}`, color: palette.accent, padding: "0 3px", marginRight: 4 }}>[{label}]</span> : null;
}

export function StockInfoPanel({ config, stores, linkGroups, group: groupProp, symbol: symbolProp, onConfigChange }: PanelProps): JSX.Element {
  const { palette } = useTheme();
  const snap = useSyncExternalStore((cb) => stores.news.subscribe(cb), () => stores.news.getSnapshot());
  const group = groupProp === undefined ? config.group : groupProp;
  const linkedSymbol = useSyncExternalStore(
    (cb) => linkGroups.subscribe(cb),
    () => linkGroups.symbolFor(group),
  );
  const configuredSymbol = typeof config.settings.symbol === "string" ? config.settings.symbol : undefined;
  const symbol = symbolProp ?? linkedSymbol ?? configuredSymbol;
  const detail = useSyncExternalStore(
    (cb) => stores.stockDetail.subscribe(cb),
    () => symbol ? stores.stockDetail.detailFor(symbol) : undefined,
  );
  const [catalystsOnly, setCatalystsOnly] = useState<boolean>(() => (config.settings.catalystsOnly as boolean) ?? true);
  const items = useMemo(() => (symbol ? stores.news.itemsFor(symbol) : []), [snap, symbol, stores.news]);
  // Derived from `items`, never mutates it — something else may reasonably
  // re-derive from the unfiltered list later.
  const visibleItems = useMemo(() => catalystsOnly ? items.filter((it) => it.catalyst_score >= CATALYST_MIN_SCORE && it.catalyst_category !== "other") : items, [items, catalystsOnly]);
  const cap = formatDollarTurnover(detail?.marketCap ?? null);
  const fields = detail ? [
    detail.exchange, detail.country, detail.industry, detail.sector,
    `${cap === "—" ? cap : `$${cap}`} Mkt Cap`,
  ].filter(Boolean) : [];
  return (
    <div style={{ height: "100%", overflow: "auto", background: palette.bg, color: palette.text, fontSize: 12 }}>
      {/* Reserved slot for high-salience halt banners (v2 feed) — empty in v1. */}
      <div data-testid="halt-slot" />
      {!symbol && <div style={{ padding: "6px 8px", color: palette.textMuted }}>No symbol focused</div>}
      {fields.length > 0 && (
        <div className="stock-info-fundamentals" title={fields.join(" · ")} data-testid="stock-info-fundamentals">
          {fields.map((field, index) => (
            <span key={index}>{index > 0 && " · "}<span className="stock-info-field">{field}</span></span>
          ))}
        </div>
      )}
      {symbol && <div style={{ borderBottom: `1px solid ${palette.borderStrong}` }} />}

      {symbol && (
        <>
          <div style={{ background: palette.surface, display: "flex", alignItems: "center", gap: 8, padding: "4px 8px", borderBottom: `1px solid ${palette.border}` }}>
            <label style={{ display: "flex", alignItems: "center", gap: 4, cursor: "pointer", color: catalystsOnly ? palette.text : palette.textMuted }}>
              <input type="checkbox" checked={catalystsOnly} onChange={(e) => { const next = e.target.checked; setCatalystsOnly(next); onConfigChange({ catalystsOnly: next }); }} style={{ width: 12, height: 12 }} />
              Catalysts only
            </label>
          </div>

          {items.length === 0 && (
            <div style={{ padding: 12, color: palette.textMuted }}>No news for {symbol}.</div>
          )}
          {items.length > 0 && visibleItems.length === 0 && (
            <div style={{ padding: 12, color: palette.textMuted }}>No catalyst news for {symbol}.</div>
          )}
          {visibleItems.map((it) => {
            const meta = newsMeta(it, Date.now());
            return (
              <div key={it.id}
                style={{
                  padding: "6px 8px", borderBottom: `1px solid ${palette.border}`,
                  ...(meta.today ? { background: "rgba(154,106,27,.08)", boxShadow: "inset 2px 0 0 var(--accent)" } : {}),
                }}>
                {typeBadge(it.type, palette)}
                {catalystBadge(it.catalyst_category, palette)}
                <a href={it.url} onClick={(e) => { e.preventDefault(); openNewsWindow(it.url); }}
                  style={{ color: palette.accent, textDecoration: "none", cursor: "pointer" }}>{it.headline}</a>
                <div className="mono" style={{ marginTop: 2 }}>
                  <span style={{ color: meta.today ? palette.accent : palette.textMuted }}>{meta.label}</span>
                  {meta.detail && <span style={{ color: palette.textMuted }}> · {meta.detail}</span>}
                  {it.source && <span style={{ color: palette.textMuted }}> · {it.source}</span>}
                </div>
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}
