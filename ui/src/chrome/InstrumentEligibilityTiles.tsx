import type { Palette } from "../render/palette";

export type EligibilityTileState = boolean | "locate" | null | undefined;
export type EligibilityTile = {
  letter: string;
  name: string;
  state: EligibilityTileState;
  label: string;
  warning?: boolean;
};

export function InstrumentEligibilityTiles({ tiles, palette }: {
  tiles: EligibilityTile[]; palette: Palette;
}): JSX.Element | null {
  if (tiles.length === 0) return null;
  return (
    <span className="top-bar-eligibility" data-testid="venue-instrument-eligibility" role="group"
      aria-label="Venue Instrument Eligibility"
      style={{ display: "inline-flex", alignItems: "center", gap: 3, flex: "0 0 auto" }}>
      <span aria-hidden="true" style={{ width: 1, height: 13, background: palette.borderStrong, margin: "0 2px" }} />
      {tiles.map(({ letter, name, state, label, warning }) => {
        const background = state === "locate" ? palette.warn : state == null ? palette.textMuted : state ? palette.ok : palette.danger;
        return (
          <span key={name} data-testid={`eligibility-${name.toLowerCase()}`} role="img" aria-label={label} title={label}
            style={{ position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center",
              width: 16, height: 16, borderRadius: 3, background, color: palette.bg,
              fontFamily: "IBM Plex Mono, ui-monospace, monospace", fontSize: 10, fontWeight: 700 }}>
            <span aria-hidden="true">{letter}</span>
            {state === false && <span aria-hidden="true" style={{ position: "absolute", width: 17, height: 1,
              background: palette.bg, transform: "rotate(-45deg)" }} />}
            {warning && <span aria-hidden="true" style={{ position: "absolute", right: 0, top: -3, fontSize: 9,
              lineHeight: "9px", background: palette.warn, color: palette.bg, borderRadius: 2, padding: "0 1px" }}>!</span>}
          </span>
        );
      })}
    </span>
  );
}
