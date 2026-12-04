import { useCallback, useSyncExternalStore, type CSSProperties } from "react";
import type { ScannerTradeRateStore } from "../../data/ScannerTradeRateStore";

export function TradeRateCell({ store, symbol, style }: {
  store: ScannerTradeRateStore;
  symbol: string;
  style?: CSSProperties;
}) {
  const subscribe = useCallback((notify: () => void) => store.subscribe(notify), [store]);
  const rate = useSyncExternalStore(subscribe, () => store.getSnapshot()[symbol]);
  return <td className="mono" style={style} title="Reported trades over the last 60 seconds of live ticker coverage.">
    {rate?.toLocaleString() ?? "—"}
  </td>;
}
