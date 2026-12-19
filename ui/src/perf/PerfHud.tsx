// Sample the local measurements at a lower rate than the window renders.
import { useEffect, useState } from "react";
import { perf, type PerfSnapshot } from "./PerfMonitor";

const POLL_MS = 250;

export function PerfHud(): JSX.Element {
  const [snap, setSnap] = useState<PerfSnapshot>(() => perf.snapshot());

  useEffect(() => {
    const id = window.setInterval(() => setSnap(perf.snapshot()), POLL_MS);
    const measure = (event: Event): void => {
      if (!document.hidden) perf.recordInput(event.timeStamp);
    };
    const events = ["pointermove", "pointerdown", "wheel", "keydown"] as const;
    for (const event of events) window.addEventListener(event, measure, { capture: true, passive: true });
    const visibility = (): void => perf.interruptFrameSequence();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.clearInterval(id);
      for (const event of events) window.removeEventListener(event, measure, true);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);

  return (
    <div
      data-testid="perf-hud"
      style={{
        position: "fixed", top: 8, right: 8, zIndex: 999999,
        background: "rgba(0,0,0,0.78)", color: "#7CFC7C",
        fontFamily: "ui-monospace, Menlo, Consolas, monospace",
        fontSize: 11, lineHeight: 1.5, padding: "6px 9px", borderRadius: 4,
        whiteSpace: "pre", pointerEvents: "none",
      }}
    >
      {formatSnapshot(snap)}
    </div>
  );
}

function formatSnapshot(s: PerfSnapshot): string {
  if (!s.enabled) return "perf HUD (disabled)";
  const lines: string[] = [];
  const fmt = (ms: number | null) => ms === null ? "—" : ms.toFixed(1);
  lines.push("Window performance");
  lines.push(`ws ${s.wsMsgsPerSec}/s  ticks ${s.ticksPerSec}/s`);
  lines.push(`Callback gaps ${fmt(s.frame.p95)}/${fmt(s.frame.max)} ms (p95/max)`);
  lines.push(s.frame.cadenceMs === null ? "Cadence · waiting for quiet frames"
    : `Quiet cadence ${fmt(s.frame.cadenceMs)} ms  Gaps over 1.5×: ${s.frame.droppedFrames}`);
  lines.push(`Input dispatch / next frame (p95) ${fmt(s.dispatch.p95)} / ${fmt(s.nextFrame.p95)} ms`);
  lines.push(`Panel checks (p95) ${fmt(s.checks.p95)} ms`);
  lines.push(`Series reloads ${s.seriesReloads}  Unchanged updates ${s.unchangedUpdates}`);
  const ids = [...new Set([...Object.keys(s.paint), ...Object.keys(s.scan)])].sort();
  for (const id of ids) {
    const p = s.paint[id];
    const sc = s.scan[id];
    const parts: string[] = [];
    if (p) parts.push(`paint ${p.last.toFixed(1)}/${p.max.toFixed(1)}/${p.ewma.toFixed(1)}ms (last/max/ewma)`);
    if (sc) parts.push(`scan ${sc.last}/${sc.max} (last/max)`);
    lines.push(`${p?.label ?? id.split(":")[0]}  ${parts.join("  ")}`);
  }
  return lines.join("\n");
}
