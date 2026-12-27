import { ReactStore } from "./store";
import type { HealthLink, HealthSnapshot, SysEvent, QuotaInfo, SnapshotMsg, DeltaMsg } from "../wire/contract";

interface HealthState {
  links: HealthLink[];
  events: SysEvent[];
  feedConnected: boolean | null;
  recordingWarning?: string | undefined;
  quota?: QuotaInfo;
}
const MAX_EVENTS = 500;

export class HealthStore extends ReactStore<HealthState> {
  // The engine's last sys.health snapshot, verbatim (null-normalized).
  private engineLinks: HealthLink[] = [];
  // The engine's last quota snapshot (undefined until the quota poller has a
  // reading). No UI-side override concept — it passes straight through.
  private engineQuota: QuotaInfo | undefined = undefined;
  // The UI's own override for the "ui-engine" link (its WebSocket ping RTT,
  // set by App.tsx) — null until the UI has computed one. The engine's
  // sys.health always reports "ui-engine" as down (a permanent v1 stub on
  // the engine side), so this override is the only source of truth for that
  // one link once set.
  private uiEngine: HealthLink | null = null;

  constructor() { super({ links: [], events: [], feedConnected: null }); }

  apply(m: SnapshotMsg | DeltaMsg): void {
    const cur = this.getSnapshot();
    if (m.topic === "sys.health") {
      // The engine's zero-value HealthSnapshot (before the first health poll,
      // e.g. every subscriber during a -demo boot) marshals a nil Go slice
      // as JSON null. Normalize to [] so state.links is always an array.
      const snap = m.payload as HealthSnapshot;
      this.engineLinks = snap.links ?? [];
      this.engineQuota = snap.quota ?? this.engineQuota; // keep prior value if a frame omits it
      this.recompute();
      return;
    }
    if (m.topic === "sys.events") {
      // Same zero-value story as sys.health: the engine's nil `events` slice
      // (before the first event is ever recorded, e.g. every subscriber during
      // a -demo boot with no sys events) marshals as JSON null. Normalize to
      // [] rather than wrapping it as a single (null) event.
      const incoming =
        m.payload == null ? [] : Array.isArray(m.payload) ? (m.payload as SysEvent[]) : [m.payload as SysEvent];
      const events = [...cur.events, ...incoming];
      let feedConnected = cur.feedConnected;
      let recordingWarning = m.kind === "snapshot" ? undefined : cur.recordingWarning;
      for (const event of incoming) {
        if (event.kind === "feed-up") feedConnected = true;
        if (event.kind === "feed-down") feedConnected = false;
        if (event.kind === "recording-unavailable") recordingWarning = event.detail;
        if (event.kind === "recording-recovered") recordingWarning = undefined;
      }
      this.set({ ...cur, events: events.slice(Math.max(0, events.length - MAX_EVENTS)), feedConnected, recordingWarning });
    }
  }

  // A non-empty live tape delta is positive evidence even if the low-frequency
  // feed transition has not arrived yet. Do not emit React updates per tick.
  markFeedAlive(): void {
    const cur = this.getSnapshot();
    if (cur.feedConnected === true) return;
    this.set({ ...cur, feedConnected: true });
  }

  // Sets (or clears, via null) the UI-computed override for the "ui-engine"
  // link. Passing null falls back to whatever the engine's own sys.health
  // snapshot reports for that link.
  setUiEngine(link: HealthLink | null): void {
    this.uiEngine = link;
    this.recompute();
  }

  // Rebuilds the public `links` field from engineLinks plus the uiEngine
  // override, so every consumer (LatencyReadout chips, ConnectionStatusPanel)
  // sees one consistent value for "ui-engine".
  private recompute(): void {
    const cur = this.getSnapshot();
    const override = this.uiEngine;
    const engine = this.engineLinks;
    let links: HealthLink[];
    if (override == null) {
      links = engine;
    } else {
      const hasEntry = engine.some((l) => l.link === "ui-engine");
      links = hasEntry
        ? engine.map((l) => (l.link === "ui-engine" ? override : l))
        : [override, ...engine];
    }
    // exactOptionalPropertyTypes forbids assigning `quota: undefined` outright
    // (the optional key must be omitted, not present-with-undefined), so spread
    // it in only when the engine has ever reported a quota reading.
    this.set({ ...cur, links, ...(this.engineQuota === undefined ? {} : { quota: this.engineQuota }) });
  }
}
