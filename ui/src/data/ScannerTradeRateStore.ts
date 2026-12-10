import { ReactStore } from "./store";
import type { ScannerTradeRates, TradeRateEstimate } from "../wire/contract";

export const EMPTY_SCANNER_RATES: Readonly<Record<string, number>> = {};

export class ScannerTradeRateStore extends ReactStore<Readonly<Record<string, number>>> {
  private scannerRates = EMPTY_SCANNER_RATES;
  private estimates: Readonly<Record<string, TradeRateEstimate>> = {};

  constructor() { super(EMPTY_SCANNER_RATES); }

  clear(): void { this.apply({ rates: EMPTY_SCANNER_RATES }); }
  getScannerSnapshot() { return this.scannerRates; }
  getEstimate(symbol: string) { return this.estimates[symbol]; }

  apply(payload: ScannerTradeRates): void {
    const rates = payload.rates ?? EMPTY_SCANNER_RATES;
    this.estimates = payload.estimates ?? {};
    const scannerRates = { ...rates };
    for (const [symbol, { rate }] of Object.entries(this.estimates)) {
      scannerRates[symbol] = rate;
    }
    this.scannerRates = scannerRates;
    this.set(rates);
  }
}
