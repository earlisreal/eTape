import { useContext, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { scannerSyncStatusText } from "../scannerSync";
import { PanelHeaderSlotContext } from "./headerSlot";
import type { PanelProps } from "./registry";
import { IconGear, IconVolume, IconVolumeOff } from "./tv/tvIcons";
import "./scanner.css";

export function ScannerHeader({ following, refreshAvailable, refreshing, onRefresh, muted, onMute, filtersOpen, onFilters, filterTriggerRef, children }: {
  following: PanelProps["scannerSync"];
  refreshAvailable: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  muted: boolean;
  onMute: () => void;
  filtersOpen: boolean;
  onFilters: () => void;
  filterTriggerRef: Ref<HTMLButtonElement>;
  children?: ReactNode;
}): JSX.Element | null {
  const headerSlot = useContext(PanelHeaderSlotContext);
  const soundLabel = muted ? "Unmute Scanner sounds" : "Mute Scanner sounds";
  const controls = (
    <div className="scanner-header-controls" data-testid="scanner-header-controls">
      {following && <ScannerSyncToggle label="Follow Scanner" showLabel enabled={following.enabled}
        onClick={following.selected ? following.onToggle : following.onSelect} />}
      <span className="scanner-spacer" />
      <button type="button" className="scanner-header-icon scanner-refresh" aria-label="Refresh Scanner"
        title="Refresh Scanner" aria-busy={refreshing} disabled={!refreshAvailable || refreshing} onClick={onRefresh}>
        <span aria-hidden="true">↻</span>
      </button>
      <button type="button" className="scanner-header-icon scanner-sound" aria-label={soundLabel}
        aria-pressed={muted} title={soundLabel} onClick={onMute}>
        {muted ? <IconVolumeOff size={13} /> : <IconVolume size={13} />}
      </button>
      <button type="button" className="scanner-header-icon" aria-label="filters" aria-expanded={filtersOpen}
        title="Filters" ref={filterTriggerRef} onClick={onFilters}>
        <IconGear size={13} />
      </button>
      {children}
    </div>
  );
  if (headerSlot === undefined) return controls;
  return headerSlot ? createPortal(controls, headerSlot) : null;
}

function ScannerSyncToggle({ label, showLabel, enabled, onClick }: { label: string; showLabel?: boolean; enabled: boolean; onClick: () => void }): JSX.Element {
  return (
    <button type="button" className="mono scanner-sync-toggle" aria-label={label}
      aria-pressed={enabled} title={label} onClick={onClick}>
      {showLabel && <span className="scanner-truncate">{label}</span>}
      <span className="scanner-sync-track" aria-hidden="true"><span /></span>
      <span>{enabled ? "ON" : "OFF"}</span>
    </button>
  );
}

export function ScannerSyncControl({ sync, sourceLabel = "Monitoring source", sourceName = "Scanner" }: {
  sync: NonNullable<PanelProps["scannerSync"]>;
  sourceLabel?: string;
  sourceName?: "Scanner" | "List" | "Watchlist";
}): JSX.Element {
  if (sync.selectionOnly) {
    const label = `Use this ${sourceName}`;
    return (
      <button type="button" className="mono scanner-sync-source"
        aria-pressed={sync.selected} disabled={sync.enabled} onClick={sync.onSelect}>{label}</button>
    );
  }
  const { status } = sync;
  const syncName = sourceName === "Watchlist" ? "Watchlist Sync" : "Scanner Sync";
  const toggleLabel = `${sync.enabled ? "Disable" : "Enable"} ${syncName}`;
  const waitingForWatchlist = sourceName === "Watchlist" && status.kind === "paused" && status.reason === "source";
  const statusText = (sync.statusVisible ?? sync.selected) && status.kind !== "disabled"
    && (status.targetCount > 0 || status.kind === "paused")
    ? waitingForWatchlist ? "Waiting for Watchlist" : status.kind === "paused" ? "Paused" : `${status.availableCount}/${status.targetCount}`
    : null;
  return (
    <div className="scanner-sync" data-testid="scanner-sync-control">
      {sync.selected ? <>
        <span className="mono scanner-truncate">Sync to Following</span>
        <ScannerSyncToggle label={toggleLabel} enabled={sync.enabled} onClick={sync.onToggle} />
        <span className="scanner-spacer" />
      </> : <>
        <span className="mono scanner-truncate">{sourceLabel}</span>
        <span className="scanner-spacer" />
        <button type="button" className="mono scanner-sync-source" aria-label={`Use this ${sourceName} as Monitoring Source`}
          title={`Use this ${sourceName} as the Monitoring Source`} onClick={sync.onSelect}>Use this {sourceName}</button>
      </>}
      {statusText && <span className="mono scanner-sync-status" aria-live="polite"
        title={waitingForWatchlist ? "Waiting for Watchlist" : scannerSyncStatusText(status)}>{statusText}</span>}
    </div>
  );
}
