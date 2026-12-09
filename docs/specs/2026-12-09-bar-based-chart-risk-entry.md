# Bar-based Chart Risk Entry

Press a Long or Short preset hotkey on a linked U.S. stock chart. Hover over a [Reference Candle](../../CONTEXT.md#order-entry) to review its risk-sized setup at the bottom of the chart. Click that candle to arm the entry immediately.

## Presets and trigger prices

Long and Short are separate candle-based Chart Risk Entry presets. Each has its own hotkey, risk budget, entry offset, protective offset, Limit Cushion settings, and Protection Mode.

| Preset | Entry trigger | Initial Stop Price |
| --- | --- | --- |
| Long | BUY above the candle high | SELL below the candle low |
| Short | SHORT below the candle low | COVER above the candle high |

Each offset is configured in valid price increments and defaults to one increment. The first increment is the first valid price strictly outside the candle edge, including when an edge lies between valid prices. For example, a $10.20 high and a $10.00 low give a $10.21 BUY trigger and a $9.99 SELL stop with the default offsets on a one-cent grid. A Short preset with the same offsets uses $9.99 for SHORT and $10.21 for COVER. The offsets set the trigger prices. The Limit Cushion determines the execution limit on a limit-priced leg.

## Candle selection and hover

- Select a candle by its time slot in the price plot. Candlestick and OHLC Bar views support every timeframe, including historical and still-forming candles. A flat candle with valid high and low prices can be selected. A Data Gap or empty chart space has no selectable candle.
- Route the order through the chart's Link Group and its selected stock Execution Venue. A pinned chart prompts the trader to choose a Link Group. [Execution Venue ownership](../adr/0005-link-group-owned-execution-venue.md)
- Show **▲ Candle Long** or **▼ Candle Short** beside the pointer when the preset starts, including over empty chart space. Keep the label inside the price plot, offset it from the candle, and clear it when selection completes or is dismissed.
- Show direction, share estimate, estimated loss, entry trigger, and Initial Stop Price at the bottom of the chart. Update the readout when a forming candle makes a new high or low, including while the pointer stays still. Show the reason when existing Chart Risk Entry rules block the setup.
- A click needs a valid readout for the candle under the pointer. It completes the selection and starts arming with the displayed trigger prices and share estimate. Later candle revisions cannot change those prices. The displayed share estimate caps the requested quantity, subject to the current capacity and eligibility checks.
- Escape or a change to the chart's order context dismisses the selection.

## Activation and protection

- Follow the existing Chart Risk Entry admission, trigger, and execution rules for the selected stock venue. If a fresh Last-Eligible Price is already at or through the entry trigger, show **BUY WILL TRIGGER NOW** or **SHORT WILL TRIGGER NOW** during hover and allow the entry to activate as soon as it is armed. The preset's execution settings determine the order sent at activation.
- Apply the selected Protection Mode to confirmed fills. Use the existing shared-stop rules for eligible same-side adds. A Long add can keep or raise the shared SELL stop. A Short add can keep or lower the shared COVER stop. [Chart Risk Entry workflow](../../ui/README.md)

## Acceptance checks

- With separate Long and Short hotkeys, hover and click the same candle in a linked chart. Verify that each preset uses its own settings and that the entry trigger and Initial Stop Price are on the correct sides of the candle.
- Hover historical and forming candles across intraday and higher timeframes. Move the forming candle's range with the pointer stationary, click, and verify that the armed prices match the readout. Test valid flat candles, Data Gaps, empty space, and pinned charts.
- In Simulator or Alpaca Paper, exercise a resting entry, an already-crossed entry, and a same-side add for each direction. Verify the existing venue checks, quantity ceiling, fill protection, and the shared-stop rule.
