# Capture Change % in Scanner History

Add **Change %** immediately after **Price** in the stock Scanner History
table. Each new hit saves the session-aware percentage the source Scanner
displayed when it admitted the symbol. The price and percentage come from the
same Scanner row. For example, a premarket hit recorded at `+12.5%` still shows
`+12.5%` when the stock later trades at a different percentage.

Use the live Scanner's signed, one-decimal formatting and direction colors.
Examples include `+12.5%`, `−4.2%`, and neutral `0.0%`. Show `—` for an older
hit or an unavailable value. Give the column header the tooltip “Scanner
change at the hit.” Browse hits newest first for the selected Scanner and New
York date.

## Source and storage

The [managed poller](../../engine/internal/scan/multipanel.go) passes the
same rows it publishes to the [history recorder](../../engine/internal/scan/history.go).
Those rows already carry `ChangePct` in percentage units. The Scanner derives
the regular-session value from the previous regular close and uses its
existing provider values for extended sessions. The recorder can use that
value directly from the row. [Scanner guide](../../engine/internal/scan/README.md)

History currently saves the price and session. Older rows lack both the
percentage and its comparison price. The live board checkpoint tracks the
latest quote for the active cycle, so it cannot stand in for an admission
snapshot. [History storage](../../engine/internal/store/scannerhistory.go) ·
[Store guide](../../engine/internal/store/README.md)

## Implementation

1. Add nullable `ChangePct` to the Go History row and regenerate the TypeScript
   contract. At admission, copy any finite value from the Scanner row, including
   negatives and zero. Represent nil or non-finite values as null.
   [Wire type](../../engine/internal/uihub/wsmsg/scannerhistory.go) ·
   [History recorder](../../engine/internal/scan/history.go)
2. Add nullable SQLite `change_pct REAL` to the base schema and add it
   idempotently when opening an older database. Include it in the first-hit
   insert and the paged read. Use the existing uniqueness constraint to keep
   the first recorded value, and keep the later TPM update scoped to its sample
   fields. Use the existing batched write, refresh notice and time-and-ID
   cursor. [Schema](../../engine/internal/store/schema.go) ·
   [Store startup](../../engine/internal/store/store.go) ·
   [History storage](../../engine/internal/store/scannerhistory.go)
3. Add the **Change %** column to Scanner History. Reuse the Scanner formatter
   and direction styles, and treat an absent field from an older engine as
   unavailable. Update the UI and engine guides to describe the saved value and
   the older-row dash. [History panel](../../ui/src/chrome/panels/ScannerHistoryPanel.tsx) ·
   [Scanner formatter](../../ui/src/chrome/format.ts) ·
   [UI guide](../../ui/README.md) · [Scanner guide](../../engine/internal/scan/README.md)

## Verification

- Verify the recorder copies the published value for regular and extended
  sessions. Cover positive, negative, zero, missing and non-finite values.
- Extend the [store test](../../engine/internal/store/scannerhistory_test.go)
  to cover migration from a database with TPM and no percentage, exact
  round-tripping after reopen, and first-hit preservation through duplicate
  inserts and a later TPM sample.
- Extend the [Scanner History browser fixture](../../ui/e2e/scanner-history.spec.ts)
  to check the column position, signed values, zero and the older-row dash.
  Send a later live Scanner update and check that the recorded percentage stays
  fixed. Check newest-first paging and access to the column in a narrow dock.
- Run the focused Go and browser tests, UI lint, typecheck and build,
  `gen-ts-check`, and `git diff --check`. Verify hosted CI for the implementation
  commit.

## Rollout and rollback

The first engine start after upgrade adds the column. Existing hits open with
null percentages, and later admissions populate the field. An older build can
read and write the database through its explicit column lists if a rollback is
needed. Hits recorded by that build have a null percentage.
