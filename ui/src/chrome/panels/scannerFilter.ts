import type { ScannerRow } from "../../wire/contract";

export interface ScannerThresholds {
  minChangePct: number;          // magnitude floor on % change (0 = off)
  floatCapShares: number | null; // max float in shares (null = off)
  minVolume: number;             // min latest daily volume (0 = off)
  minSessionVolume: number;      // min active-session volume (0 = off)
  minTurnover: number;           // min latest daily dollar turnover (0 = off)
  minRelativeVolume: number;     // min full-day Relative Volume (0 = off)
  minPrice: number;              // min Scanner Last (0 = off)
  maxPrice: number;              // max Scanner Last (0 = off)
}

/** Client-side filter atop the engine's coarse server filters. A row with no
 *  print yet (null changePct) fails any positive min-%-change floor. A row with
 *  unknown float (null) is never excluded by the float cap. */
export function applyScannerFilters<T extends ScannerRow>(rows: T[], t: ScannerThresholds): T[] {
  return rows.filter((r) => {
    if (t.minVolume > 0 && (r.volume == null || r.volume < t.minVolume)) return false;
    if (t.minSessionVolume > 0 && (r.sessionVolume == null || r.sessionVolume < t.minSessionVolume)) return false;
    if (t.minTurnover > 0 && (r.turnover == null || !Number.isFinite(r.turnover) || r.turnover < t.minTurnover)) return false;
    if (t.minRelativeVolume > 0 && (r.relativeVolume == null || r.relativeVolume < t.minRelativeVolume)) return false;
    if ((t.minPrice > 0 || t.maxPrice > 0) && (r.last == null || !Number.isFinite(r.last) || r.last <= 0 || t.minPrice > 0 && r.last < t.minPrice || t.maxPrice > 0 && r.last > t.maxPrice)) return false;
    if (t.floatCapShares !== null && r.floatShares !== null && r.floatShares > t.floatCapShares) return false;
    if (t.minChangePct > 0 && (r.changePct === null || Math.abs(r.changePct) < t.minChangePct)) return false;
    return true;
  });
}

/** Highest % change first; no-print rows (null) sort last. Pure (copies input). */
export function sortByChangeDesc<T extends ScannerRow>(rows: T[]): T[] {
  return [...rows].sort((a, b) => (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity));
}
