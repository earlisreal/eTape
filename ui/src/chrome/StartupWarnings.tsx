import { useSyncExternalStore } from "react";
import type { HealthStore } from "../data/HealthStore";
import type { ExecStatus } from "../wire/contract";
import { useTheme } from "./ThemeProvider";

export function StartupWarnings({ health, execution }: { health: HealthStore; execution: ExecStatus | null }): JSX.Element | null {
  const { palette } = useTheme();
  const { recordingWarning } = useSyncExternalStore((notify) => health.subscribe(notify), () => health.getSnapshot());
  const unverified = (execution?.venues ?? []).filter((venue) => venue.positionDataReady === false);
  if (!recordingWarning && unverified.length === 0) return null;
  return (
    <aside role="status" style={{ padding: "5px 12px", fontSize: 12, color: palette.warn, borderBottom: `1px solid ${palette.border}` }}>
      {unverified.length > 0 && <div>Broker state unverified · {unverified.map((venue) => venue.venue).join(", ")}</div>}
      {recordingWarning && <div>{recordingWarning}</div>}
    </aside>
  );
}
