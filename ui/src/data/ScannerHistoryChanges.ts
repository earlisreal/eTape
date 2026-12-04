import type { ScannerHistoryChanged } from "../wire/contract";

export class ScannerHistoryChanges {
  private listeners = new Set<(notice: ScannerHistoryChanged) => void>();

  subscribe(listener: (notice: ScannerHistoryChanged) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(notice: ScannerHistoryChanged): void {
    for (const listener of this.listeners) listener(notice);
  }
}
