import { useSyncExternalStore } from "react";
import type { HealthStore } from "../data/HealthStore";
import type { BootStore } from "../data/BootStore";
import type { ConnState } from "../wire/WsClient";
import { useTheme } from "./ThemeProvider";
import { Button } from "./controls/Button";

// Slim, unmissable notice strip shown under the top bar when the OpenD feed
// explicitly reports down while the UI's own WebSocket is genuinely open. If
// the WS itself isn't open, the app already shows a full-screen ReconnectOverlay
// for that outage — this banner must stay hidden then to avoid a double-message.
export function FeedStatusBanner(
  { health, boot, engineState, onOpenConnection }:
  { health: HealthStore; boot: BootStore; engineState: ConnState; onOpenConnection: () => void },
): JSX.Element | null {
  const { palette } = useTheme();
  const state = useSyncExternalStore(health.subscribe.bind(health), health.getSnapshot.bind(health));
  const bootState = useSyncExternalStore(boot.subscribe.bind(boot), boot.getSnapshot.bind(boot));

  if (bootState.phase !== "ready") return null; // expected boot maintenance — the neutral BootStatusBanner owns this window
  if (engineState !== "open") return null;
  if (state.feedConnected === true) return null;
  if (state.feedConnected === null) {
    return (
      <div role="status" style={{ padding: "5px 12px", fontSize: 12, color: palette.textMuted }}>
        Connecting to market data…
      </div>
    );
  }

  return (
    <div
      data-testid="feed-status-banner"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
        padding: "5px 12px",
        background: "rgba(168,30,48,.10)",
        borderBottom: `1px solid ${palette.danger}`,
      }}
    >
      <span className="serif" style={{ fontSize: 12, color: palette.danger, display: "flex", alignItems: "center", gap: 6 }}>
        <span aria-hidden="true">⚠</span>
        moomoo OpenD disconnected — live market data unavailable. Reconnecting…
      </span>
      <Button
        data-testid="feed-banner-open-connection"
        onClick={onOpenConnection}
        style={{ fontSize: 11, color: palette.danger, borderColor: palette.danger }}
      >
        Connection ▸
      </Button>
    </div>
  );
}
