---
status: accepted
---

# Reconstruct one-second stock history from recorded trades

Use the [tick archive](../../engine/internal/tickstore/README.md) as the
durable source for [one-second stock charts](../plans/2026-12-26-one-second-stock-charts.md)
and keep their working candles in bounded memory. A second permanent
candle archive would add writes for every watched stock and could retain
data after the underlying trade evidence expires. Reusing recorded trades
also recovers activity captured before a chart opened, at the cost of
rebuilding history in the background.

## Consequences

Live candles remain available with recording disabled. After restart,
recovery depends on retained reports, their eligibility and evidence of
continuous coverage. Preserve that evidence in new recordings because a
later reader cannot distinguish silence from a missing feed using trade
timestamps alone. Leave uncertain empty intervals blank and mark the
history partial.
