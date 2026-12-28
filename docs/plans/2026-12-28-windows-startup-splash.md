# Refresh the Windows startup splash

## Goal and scope

Show the eTape wordmark and official logo on a light splash, with the current
startup step above a slim progress bar. Reveal elapsed time and step timings
through **Details** after 10 seconds or on a startup failure. Apply the design
to the shared Windows splash used by `run.cmd` and the packaged executable.
Use the existing startup and workspace handoff events as the boundaries for
progress. [Startup behavior](2026-12-27-faster-startup.md)

## Current behavior

- The source launcher opens the splash before checking the build. It writes
  build messages to a private progress file and hands that file to the engine.
  A direct Windows launch creates its own file and starts the same splash.
  [Source launcher](../../run.ps1), [Direct launch](../../engine/cmd/etape/startup_windows.go)
- The engine reports configuration, store, execution, and workspace steps.
  Archive restoration and broker checks add labels when they run. The splash
  currently shows an elapsed timer, opens **Details** for slow launches, and
  dismisses on `done`. Fatal errors expose **Details** and **Close**.
  [Engine entry point](../../engine/cmd/etape/main.go), [Execution recovery](../../engine/internal/exec/core.go), [Splash](../../engine/cmd/etape/startup-splash.ps1)

## Design

- Aim for a client area around 540 by 270 logical pixels. Set the navy eTape
  wordmark on the left and the transparent green-and-raspberry mark on the
  right, on warm ivory. Give the current stage and green track a white footer.
  Use `#FAF6EE` for the artwork background, `#172334` for text, `#E0E2DC`
  for the track, and `#177A58` for its fill. Allow long messages to wrap and
  keep the recovery controls keyboard-accessible at Windows display scaling.
  [Official transparent mark](../../ui/public/icon-512.png)
- Advance the fill when eTape enters the next major stage, so it represents
  the stages already completed. Use six engine stages, with an extra build
  stage for the source launcher. Display finer-grained labels within their
  stage, including a rebuild, restoring recordings, and broker check counts.
- While a step is still running after two seconds, gently pulse the color at
  the current fill edge. Stop the pulse when the step changes or startup ends.
  The elapsed clock drives the pulse and **Details** visibility. Completed
  stages alone determine the fill width.
- Close the splash as soon as the existing workspace handoff reports success.
  On startup failure, stop the pulse, retain the last completed progress, and
  show the error with **Details** and **Close**. Include elapsed time and
  per-step durations in **Details**. Use the existing headless and adopted
  workspace launch paths to suppress the splash where applicable.

### Major stages

| Phase ID | Opening signal | Examples of step labels |
| --- | --- | --- |
| `build` | Source launcher begins its build check | Checking build, Building workspace, Checking engine build, Starting engine |
| `configuration` | Engine begins loading configuration | Loading configuration |
| `local-store` | Engine begins opening the store | Opening local store, Checking bar retention, Restoring recordings |
| `execution-venues` | Engine begins preparing venues | Preparing execution venues |
| `order-recovery` | Execution recovery starts | Reading execution journal, Restoring Closed Orders, Checking brokers, Reconciling orders and protection |
| `workspace-server` | Engine begins binding the server | Binding workspace server |
| `workspace-window` | Engine begins opening Main | Opening workspace |

The first stage starts with zero stages completed. Each later stage start
completes the preceding stage. The `done` event completes the workspace window
stage and dismisses the splash immediately.

## Implementation

1. Add `phase|<id>|<label>` to the existing progress file. Emit it at the build
   check and at the engine boundaries above. Continue reporting substeps as
   `stage|<label>` with the existing timing summaries and launch ID. Read only
   complete records. Repeated phase records and substep updates hold the fill
   position, and `done` and `error|` retain their terminal behavior.
   [Source launcher](../../run.ps1), [Progress writer](../../engine/cmd/etape/startup.go), [Engine entry point](../../engine/cmd/etape/main.go)
2. Replace the dialog layout in the shared WinForms script. Use the exact
   existing transparent mark in both launch paths. Include a corresponding
   generated asset in the engine embed and have the icon generator copy it
   from the canonical PNG export. Pass the asset through the existing
   per-launch splash setup, dispose the image with the form, and clean up the
   temporary asset with the other splash files.
   [Splash](../../engine/cmd/etape/startup-splash.ps1), [Windows launch](../../engine/cmd/etape/startup_windows.go), [Icon generator](../../scripts/gen-icons.sh)
3. Check the Windows command-line length of the embedded script and keep the
   native splash responsive while it polls. Route visual and asset-loading
   failures through the existing best-effort splash behavior so the workspace
   can still start. Update the startup descriptions when implementing the
   change. [User guide](../../README.md#windows), [Engine command guide](../../engine/cmd/etape/README.md), [Previous startup plan](2026-12-27-faster-startup.md)

## Verification

- Replay synthetic progress records for a fast packaged launch, a source
  rebuild, a slow broker check, and a fatal recovery error. Check the fill at
  every phase boundary, the pulse during the slow check, **Details** at 10
  seconds and immediately on error, and prompt dismissal on `done`. Replay
  a repeated phase record and a partial line to check that the bar holds and
  terminal actions wait for a complete record. Use the prepared fixture
  before running the app.
- Inspect the shared dialog with controlled records at 100% and 150% Windows
  display scaling. Check the logo, wrapping of a long error, and keyboard
  access to **Details** and **Close**. Check the packaged and source demo
  launches against isolated data, then confirm that a headless demo produces
  no splash. Note the time to the first visible workspace on warm launches.
- Run focused Go tests for the progress writer, the Windows launcher
  regression, an embedded Windows build, and the docs and whitespace checks.
  Verify successful hosted CI on the pushed implementation commit.
  [Windows launcher regression](../../scripts/test-windows-launcher.ps1), [Repo validation](../../AGENTS.md#validation)

## Rollout and rollback

Ship the renderer and both progress writers together. Missing or malformed
phase records leave the textual status available and hold the current fill.
If the shared renderer or progress reporting regresses startup, revert the
splash commit to restore the previous screen and progress file handling.
