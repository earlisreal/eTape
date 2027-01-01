# eTape Agent Guide

eTape is a local-first US-stock trading platform with a Go engine and a TypeScript/React/Vite UI. moomoo OpenD supplies primary market data. Simulator, Alpaca, TradeZero, and moomoo adapters handle execution.

## Guides

- For launch, configuration, or releases, see the [user guide](README.md).
- For implementation and tests, start with the [engine](engine/README.md) or [UI](ui/README.md) guide. For providers and broker contracts, see [external APIs](docs/external-apis.md).
- For tickets, use the [local tracker](docs/agents/issue-tracker.md) and its [triage statuses](docs/agents/triage-labels.md). For design work, see the [specifications](docs/specs/README.md), [plans](docs/plans/README.md), and [domain guidance](docs/agents/domain.md).
- For an explicit skill path, check the named `SKILL.md` and read its required references even if the skill is absent from the catalog.

## Workflow

- For intermittent bugs, use available recordings and logs to locate the symptom and its timing. Reproduce the failure with a focused check when feasible and state which causes remain unconfirmed.
- For UI regressions involving streaming updates, browser layout, or multiple windows, verify the affected interaction with controlled demo data or fixtures when unit tests cannot exercise it.
- For changes to saved or imported workspaces, check that layouts from before the change still load and retain unrelated panels and settings.
- Update the guide, specification, or decision record that owns any changed flow, interface, dependency, invariant, or operation.
- In handoffs, lead with what changed for Earl and include steps to verify it in the app when applicable.

## Invariants

- Keep high-frequency data in imperative stores and controllers, outside React state. Coalesce canvas and chart rendering.
- Change the WebSocket contract in `engine/internal/uihub/wsmsg` and regenerate `ui/src/gen/wsmsg.ts` from the Go types.
- TICKER ticks build exchange-time 10-second bars and independent one-second U.S. stock chart candles. One-minute K-lines feed larger intraday bars. Weekly and monthly bars derive from fetched daily bars.
- OpenD uses raw TCP plus protobuf at the configured address. Unlock trading in the OpenD GUI.
- Keep credentials, config, and the database under `~/.eTape/`. Keep sensitive runtime data out of commits.

## Validation

Run `git diff --check` for every task. Keep successful command output short and retain failures for diagnosis. In the handoff, summarize checks and results and explain each skipped required check.

- For prose-only changes, stage new pages and run `./scripts/check-docs.ps1` from the root in PowerShell 7 for local Markdown links and whitespace.
- For code and executable inputs, run focused tests and applicable lint, type, install, and build checks for the changed behavior and its callers. Include race tests for concurrency or lifecycle changes and `gen-ts-check` for WebSocket contract changes. Broaden local checks when impact is unclear or failures reveal wider regressions.
- For routine tasks, hand off after local validation and the verified push. Link the exact pushed `main` commit and report [hosted CI](README.md#ci-equivalent-validation-on-windows) as pending unless the result is already known. Do not wait, poll, or check previous runs by default. Earl monitors failure notifications and requests repairs. Flag relevant failures you encounter without taking on unrelated repairs.
- Wait for hosted CI only for release preparation, explicit CI repairs, or when Earl requests verification. Require full CI for releases and full verification. For repairs, verify the previously failing checks actually ran and passed on the fix. Follow the [CI helpers](scripts/README.md#ci-helpers) for the exact commit and report the run link, result and elapsed time.
- During CI verification, inspect failed steps and relevant log lines first. Fix real regressions. For a likely transient failure, retry only failed jobs once and report the retry. A timeout, cancellation or skipped required job is never a pass.

## Live-order safety

Earl must explicitly authorize the current session and reconfirm the live run before any real order placement, modification, or cancellation. Read-only account checks are allowed. For an authorized live test, use a low-priced, liquid symbol during RTH. Go long one share with a marketable limit and flatten immediately.

## Git

Keep commits scoped and preserve unrelated work. Include task-owned `.scratch/` tracker files in the task commit, subject to the draft rules below. Use `docs(specs):` for approved specs and `docs(plans):` for plans. Bypassing a `main` hook requires explicit authorization for the task.

Keep specs and plans uncommitted during drafting and revision. Publish standalone specs and plans once approved. After implementing a plan, commit it with the resulting changes unless Earl asks to keep it as a draft.

After validating any task that changes repository files, including small fixes, proceed under standing authorization unless Earl asks to defer a step.

1. Commit the task's changes in its branch or worktree.
2. Fetch `origin/main`, integrate upstream changes if needed, and merge the task branch or detached worktree HEAD into local `main`, preserving unrelated work.
3. Push `main` to `origin` immediately after merging. Verify that local and remote `main` contain the task commit. Follow [Validation](#validation) for handoff.
