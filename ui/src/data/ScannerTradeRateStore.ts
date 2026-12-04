import { ReactStore } from "./store";
import type { ScannerTradeRates } from "../wire/contract";

export const EMPTY_SCANNER_RATES: Readonly<Record<string, number>> = {};

export class ScannerTradeRateStore extends ReactStore<Readonly<Record<string, number>>> {
  constructor() { super(EMPTY_SCANNER_RATES); }

  clear(): void { this.set(EMPTY_SCANNER_RATES); }

  apply(payload: ScannerTradeRates): void {
    this.set(payload.rates ?? EMPTY_SCANNER_RATES);
  }
}
