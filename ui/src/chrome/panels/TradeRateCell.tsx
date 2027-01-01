import { useCallback, useSyncExternalStore, type CSSProperties } from "react";
import type { ScannerTradeRateStore } from "../../data/ScannerTradeRateStore";

export function TradeRateCell({ store, symbol, style, showEstimate }: {
  store: ScannerTradeRateStore;
  symbol: string;
  style?: CSSProperties;
  showEstimate?: boolean;
}) {
  const subscribe = useCallback((notify: () => void) => store.subscribe(notify), [store]);
  const rate = useSyncExternalStore(subscribe, () => (showEstimate ? store.getScannerSnapshot() : store.getSnapshot())[symbol]);
  const seconds = useSyncExternalStore(subscribe, () => showEstimate ? store.getEstimate(symbol)?.seconds : undefined);
  const title = seconds
    ? `Estimated trades per minute from ${seconds} seconds of live ticker coverage.`
    : "Reported trades over the last 60 seconds of live ticker coverage.";
  return <td data-column="tradeRate" className="mono" style={style} title={title}>
    {rate == null ? "—" : `${seconds ? "~" : ""}${rate.toLocaleString()}`}
  </td>;
}
