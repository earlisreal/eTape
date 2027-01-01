# Plans

Create one focused Markdown file per approved change. Name `YYYY-MM-DD-short-feature.md`. Include goal, non-goals, current-code evidence, design decisions, file-level steps, tests, rollout/rollback, and risks. Remove completed task narration; move durable outcomes into subsystem guides or [specifications](../specs/README.md).

**Approved**

- [One-second U.S. stock charts](2026-12-26-one-second-stock-charts.md)
- [Move a protective stop with a modifier and chart click](2026-12-16-chart-protective-stop-move.md)

Implemented:

- [Move Add symbol into the Watchlist header](2027-01-01-watchlist-add-symbol-header.md)

- [Customize Workspace table columns](2027-01-01-workspace-table-columns.md)

- [Remove Volume Profile](2026-12-29-remove-volume-profile.md)

- [Match stock Simulator Account P&L to stock brokers](2026-12-29-stock-simulator-account-pnl.md)

- [Compact chart legends and Stock Info](2026-12-29-compact-chart-legends-and-stock-info.md)

- [Compact stock Chart Risk Entry preview](2026-12-29-compact-chart-risk-entry-preview.md)

- [Customize Scanner History columns](2026-12-29-scanner-history-columns.md)

- [U.S. stock overnight trading](2026-12-05-us-stock-overnight-trading.md)

- [Put Turnover beside Volume in stock chart legends](2026-12-29-chart-legend-turnover-layout.md)

- [Capture Change % in Scanner History](2026-12-29-scanner-history-change-pct.md)

- [Monitoring chart ranks and Main shortcut](2026-12-28-monitoring-following-rank-shortcut.md)
- [Dollar Turnover in stock chart legends](2026-12-28-chart-bar-turnover.md)

- [Refresh the Windows startup splash](2026-12-28-windows-startup-splash.md)
- [Open eTape faster and recover tick recording safely](2026-12-27-faster-startup.md)
- [Entry Value for stock positions and closed trades](2026-12-27-account-entry-value.md)

- [Use consistent precision for stock chart prices](2026-12-26-sub-dollar-chart-price-labels.md)

- [Simplify stock Simulator history and clear it on reset](2026-12-22-simulator-history-reset.md)
- [Restore chart indicators after a timeframe change](2026-12-20-chart-indicators-on-timeframe-switch.md)
- [Persistent stock paper account and realistic fills](2026-12-20-stock-paper-simulator.md)

- [Keep charts and Time & Sales responsive during regular trading hours](2026-12-19-rth-window-performance.md)
- [Retire protective stops when a Position Cycle closes](2026-12-19-retire-protective-stops-at-flat.md)
- [Size Immediate Chart Risk Entry from the last eligible trade](2026-12-19-immediate-chart-risk-last-price-sizing.md)
- [Immediate Chart Risk Entry](2026-12-18-immediate-chart-risk-entry.md)
- [Refresh Alpaca eligibility in the Top Bar](2026-12-18-alpaca-top-bar-eligibility.md)
- [Refresh a Scanner Board](2026-12-17-scanner-refresh.md)
- [Lock Trading button visibility](2026-12-10-lock-trading-button-visibility.md)
- [Crossed-book pricing for eTape-held stock stops](2026-12-05-crossed-book-stop-pricing.md)
- [Account Fills Diff](2026-12-05-account-fill-diff.md)
- [Scanner Trades/min](2026-12-04-scanner-trade-rate.md)
- [Scanner History](2026-12-04-scanner-history.md)

- [Responsive chart timeframe selection](2026-11-30-responsive-chart-timeframes.md)

- [Watchlist Following pages](2026-11-30-watchlist-following-pages.md)

- [Chart trade marker visibility](2026-11-28-chart-trade-marker-visibility.md)

- [Watchlist session columns](2026-11-24-watchlist-session-columns.md)

- [Window-scoped stock Following](2026-11-23-window-scoped-stock-following.md)

- [Stock Chart Risk Entry cushion as a percent of stop distance](2026-11-22-stock-stop-distance-cushion.md)

- [Watchlist Sync to Following](2026-11-21-watchlist-following.md)
- [Alpaca margin in Stock Info](2026-11-21-alpaca-stock-info-margin.md)
- [BingX Chart Risk Entry](2026-11-20-bingx-chart-risk-entry.md)
- [BingX private order updates](2026-11-20-bingx-fill-websocket.md)
- [DOM Ladder stripes for Engine-Held Stop-Limits](2026-11-13-dom-ladder-engine-held-stop-limit.md)
- [Chart Risk Entry position adds](2026-11-05-chart-risk-position-adds.md)
- [Volume Overlap](2026-11-03-volume-overlap.md)
- [Alert and Watchlist symbol navigation](2026-10-21-alert-panel-symbol-navigation.md)
- [Protective-stop spike filtering](2026-10-20-protective-stop-spike-filter.md)
- [Selected Execution Venue badges](2026-10-19-live-venue-indicators.md)
- [Sub-dollar prices in tables](2026-10-16-sub-dollar-table-prices.md)
- [Chart Risk Entry error toasts](2026-10-16-chart-risk-entry-error-toasts.md)
- [Price-only Order Price Pills](2026-10-16-price-only-order-pills.md)
- [Chart Risk Entry acceptance without a recent trade](2026-10-15-chart-risk-accept-without-ticks.md)
- [Chart price-label priority](2026-10-14-chart-price-label-priority.md)
- [Account protection verification](2026-10-14-account-protection-verification.md)
- [Visible Range Volume Profile Indicator](2026-10-10-volume-profile-indicator.md)
- [Tick recording for wick investigations and future order-flow charts](2026-10-08-tick-recording.md)

## Completion checklist

- Implementation and proportional tests complete.
- Owning documentation updated as described in the [repository workflow](../../AGENTS.md#workflow).
- Generated sources regenerated from owners, never hand-edited.
- Markdown links and code references validated.
- No credentials, account identifiers, balances, live keys, or capture secrets added.
- `git diff --check` clean; commits scoped; complete main integration and push per [AGENTS.md](../../AGENTS.md#git).
