# Lock Trading button visibility

Approved on 2026-12-10.

## Goal and scope

Add **Show Lock Trading button** under **Settings → General → Trading**,
beside **Automatically unlock trading on startup**. The checkbox starts
checked and saves immediately. One choice applies across workspace windows
and persists after reopening eTape.

| Trading state | Checkbox checked | Checkbox unchecked |
| --- | --- | --- |
| Unlocked | Show **Lock Trading** | Reclaim the button's space |
| Locked | Show **Unlock Trading** | Show **Unlock Trading** |

Use the help text “Unlock Trading is always available when trading is locked.”
With the checkbox unchecked, turn it back on to use **Lock Trading** manually.
After Kill Switch or a risk-triggered lock, **Unlock Trading** appears as soon
as the workspace receives the locked state.

The preference governs Top Bar visibility. The engine owns the trading lock,
and the startup checkbox independently governs automatic unlocking. A
visibility change sends only a preference save. Broker unlock, per-venue
arming, and Kill Switch behavior are outside this change.

## Current code and implementation

1. The [Top Bar](../../ui/src/chrome/TopBar.tsx) already switches one button's
   label and icon between the two states. Pass the display preference from
   [AppShell](../../ui/src/chrome/AppShell.tsx) and render that button when
   trading is locked or the preference is checked. Keep the existing button
   click handler and derive the lock state from the execution status.
2. Bind the checkbox in [General settings](../../ui/src/chrome/GeneralSection.tsx)
   to a dedicated boolean in the engine's existing configuration store. Use
   the [app-wide preference pattern](../../ui/src/chrome/ChartPreferencesProvider.tsx)
   and [cross-window config notifications](../../ui/src/configSync.ts). Only an
   explicit `false` hides the button. A dedicated key keeps workspace layout
   operations and Orders & hotkeys saves independent of this setting.
3. Make the write readable by other windows when its acknowledgement arrives.
   Follow the existing flush-before-ack pattern in
   [config commands](../../engine/internal/uihub/commands.go), then notify open
   workspaces to re-read the setting. Use the existing `GetConfig` and
   `SetConfig` messages.
4. Document the setting and where to restore the manual lock button in the
   [UI guide](../../ui/README.md) and [Top Bar guide](../../ui/src/chrome/README.md).

## Verification

- Cover all four state combinations, including an older config with no saved
  preference. Check that the checkbox saves only the display preference and
  that **Unlock Trading** still sends the existing unlock command.
- Use a Practice or mock-engine browser session with two open workspaces.
  While unlocked, uncheck the setting in one window and confirm **Lock Trading**
  disappears in both. Reload a window and confirm it stays hidden. Trigger a
  lock through Kill Switch or a controlled execution status update and confirm
  **Unlock Trading** appears in both. Unlock from one workspace, confirm the
  button disappears again, then recheck the setting and confirm it returns.
  Use the [two-workspace browser test](../../ui/e2e/global-chart-risk.spec.ts)
  as a reference for configuration propagation.
- Run focused UI and config-command tests, the browser scenario, UI lint,
  typecheck and build, Markdown link checks, and `git diff --check`. Verify
  hosted CI for the implementation on `main`.

## Rollout and rollback

New installs and existing settings without the preference keep the button
visible. If a workspace misses a preference update, reopening it reloads the
saved value. Turning the checkbox back on restores the original Top Bar
behavior. Rolling back to the prior app version also restores the always-visible
button.
