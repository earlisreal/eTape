export const ENTRY_VALUE_COLUMN = {
  col: "entryValue", label: "Entry Value", defaultWidth: 108, minWidth: 96,
  align: "right", sortable: true,
} as const;

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function entryValue(price: number, qty: number): number | null {
  const value = price * Math.abs(qty);
  return price > 0 && value > 0 && Number.isFinite(value) ? value : null;
}

export function formatEntryValue(price: number, qty: number): string {
  const value = entryValue(price, qty);
  return value === null ? "—" : usd.format(value);
}
