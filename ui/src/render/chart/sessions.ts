import { closedDates, earlyCloseDates } from "../../gen/sessionCalendar";
import { etParts } from "./barBucket";

export type Session = "pre" | "rth" | "post" | "overnight" | "closed";
export interface Band { startMs: number; endMs: number; session: Session }
export interface SessionTransition { session: Session; atMs: number }

const MINUTE = 60_000;
const DAY_MS = 24 * 60 * MINUTE;
const PRE = 4 * 60, RTH = 9 * 60 + 30, POST = 16 * 60, CLOSE = 20 * 60;

function dateKey(year: number, month: number, day: number): number {
  return year * 10_000 + month * 100 + day;
}

function isTradingDate(weekday: number, key: number): boolean {
  return weekday !== 0 && weekday !== 6 && !closedDates.has(key);
}

export function sessionAt(tsMs: number): Session {
  return classify(tsMs, buildDaySegment(tsMs));
}

export function stockCycleStartMs(tsMs: number): number {
  const day = buildDaySegment(tsMs);
  return tsMs >= day.overnightMs ? day.overnightMs : day.dayStartMs - 4 * 60 * MINUTE;
}

export function nextSessionTransition(tsMs: number): SessionTransition {
  const current = sessionAt(tsMs);
  for (let boundary = nextBoundaryMs(tsMs); ; boundary = nextBoundaryMs(boundary)) {
    const session = sessionAt(boundary);
    if (session !== current) return { session, atMs: boundary };
  }
}

export function sessionBands(fromMs: number, toMs: number): Band[] {
  const bands: Band[] = [];
  let cursor = fromMs;
  while (cursor < toMs && bands.length < 10_000) {
    const session = sessionAt(cursor);
    const next = Math.min(nextSessionTransition(cursor).atMs, toMs);
    bands.push({ startMs: cursor, endMs: next, session });
    cursor = next;
  }
  return bands;
}

function nextBoundaryMs(tsMs: number): number {
  const day = buildDaySegment(tsMs);
  for (const boundary of [day.preMs, day.rthMs, day.postMs, day.closeMs, day.overnightMs]) {
    if (boundary > tsMs) return boundary;
  }
  return day.dayEndMs;
}

export interface DaySegment {
  dayStartMs: number;
  dayEndMs: number;
  tradingDay: boolean;
  overnightOpen: boolean;
  preMs: number;
  rthMs: number;
  postMs: number;
  closeMs: number;
  overnightMs: number;
}

function wallMidnight(tsMs: number, p: ReturnType<typeof etParts>): number {
  return tsMs - (p.h * 3600 + p.mi * 60 + p.s) * 1000 - ((tsMs % 1000 + 1000) % 1000);
}

// Chart rendering builds one segment per ET date. DST changes on Sunday
// before the evening reopen, so use the afternoon offset for that boundary.
export function buildDaySegment(tsMs: number): DaySegment {
  const p = etParts(tsMs);
  const dayStartMs = wallMidnight(tsMs, p);
  let eveningOffset = dayStartMs;
  if (p.wday === 0 && p.h < 4) {
    const afternoon = tsMs + 8 * 60 * MINUTE;
    eveningOffset = wallMidnight(afternoon, etParts(afternoon));
  }
  const key = dateKey(p.y, p.mo, p.d);
  const tomorrow = new Date(Date.UTC(p.y, p.mo - 1, p.d + 1));
  const nextKey = dateKey(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate());
  const early = earlyCloseDates.has(key);
  return {
    dayStartMs,
    dayEndMs: eveningOffset + DAY_MS,
    tradingDay: isTradingDate(p.wday, key),
    overnightOpen: isTradingDate((p.wday + 1) % 7, nextKey),
    preMs: dayStartMs + PRE * MINUTE,
    rthMs: dayStartMs + RTH * MINUTE,
    postMs: dayStartMs + (early ? 13 * 60 : POST) * MINUTE,
    closeMs: dayStartMs + (early ? 17 * 60 : CLOSE) * MINUTE,
    overnightMs: eveningOffset + CLOSE * MINUTE,
  };
}

// Numeric classification is used by the chart's cached per-day path.
export function classify(tsMs: number, day: DaySegment): Session {
  if (tsMs >= day.overnightMs) return day.overnightOpen ? "overnight" : "closed";
  if (!day.tradingDay) return "closed";
  if (tsMs < day.preMs) return "overnight";
  if (tsMs < day.rthMs) return "pre";
  if (tsMs < day.postMs) return "rth";
  if (tsMs < day.closeMs) return "post";
  return "closed";
}
