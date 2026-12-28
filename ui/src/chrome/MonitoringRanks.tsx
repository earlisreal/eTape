import { createContext, useContext, useEffect, useMemo, useRef } from "react";
import type { LinkGroup } from "./linkGroups";
import { Button } from "./controls/Button";
import { useTheme } from "./ThemeProvider";
import type { Palette } from "../render/palette";
import "./monitoringRanks.css";

export type MainGroup = Exclude<LinkGroup, null>;

export interface RankSource {
  workspace: string;
  panel: string;
  ranks: ReadonlyArray<readonly [string, number]>;
}

export interface MonitoringRanksState {
  charts: ReadonlyMap<string, string>;
  source: RankSource | null;
  chartSource: RankSource | null;
  mainGroup: MainGroup | null;
  reveal: (symbol: string) => void;
  load: (symbol: string) => void;
}

export const MonitoringRanks = createContext<MonitoringRanksState | null>(null);

export function mainGroupColor(group: MainGroup, palette: Palette): string {
  return { red: palette.linkRed, blue: palette.linkBlue, green: palette.linkGreen, yellow: palette.linkYellow }[group];
}

export function useSourceRanks(panel: string): ReadonlyMap<string, number> {
  const source = useContext(MonitoringRanks)?.source;
  return useMemo(() => new Map(source?.panel === panel ? source.ranks : []), [panel, source]);
}

export function SourceRank({ rank }: { rank: number | undefined }): JSX.Element | null {
  return rank === undefined ? null : <span className="following-row-rank" aria-label={`Rank ${rank}`}>{rank}</span>;
}

export function ChartRank({ panel, symbol }: { panel: string; symbol: string }): JSX.Element | null {
  const state = useContext(MonitoringRanks);
  const rank = state?.charts.get(panel) === symbol
    ? state.chartSource?.ranks.find(([candidate]) => candidate === symbol)?.[1]
    : undefined;
  if (rank === undefined || !state) return null;
  return <RankButton key={JSON.stringify([state.chartSource?.workspace, state.chartSource?.panel, symbol])}
    rank={rank} symbol={symbol} state={state} />;
}

function RankButton({ rank, symbol, state }: { rank: number; symbol: string; state: MonitoringRanksState }): JSX.Element {
  const { palette } = useTheme();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const firstClick = useRef(false);
  const latest = useRef(state);
  useEffect(() => { latest.current = state; }, [state]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const title = `Rank ${rank}: click to find ${symbol}; double-click to load in Main`;
  return <Button className="following-chart-rank" data-drawing-ui="true" title={title} aria-label={title}
    onPointerDown={(event) => event.stopPropagation()}
    onClick={(event) => {
      event.stopPropagation();
      clearTimeout(timer.current);
      if (event.detail === 0) state.reveal(symbol);
      if (event.detail === 1) {
        firstClick.current = true;
        timer.current = setTimeout(() => {
          firstClick.current = false;
          latest.current.reveal(symbol);
        }, 500);
      }
    }}
    onDoubleClick={(event) => {
      event.stopPropagation();
      clearTimeout(timer.current);
      if (!firstClick.current) return;
      firstClick.current = false;
      state.load(symbol);
    }}>
    {rank}
    {state.mainGroup && <span className="following-destination-dot" aria-hidden="true"
      style={{ background: mainGroupColor(state.mainGroup, palette) }} />}
  </Button>;
}
