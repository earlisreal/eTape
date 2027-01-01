# Repository Scripts

Repository-level build, packaging, and asset helpers. `gen-icons.sh` derives icon artifacts from source artwork. `smoke-linux-release.sh` validates an extracted Linux release archive in demo mode. Root `run.sh`/`run.cmd` own normal launch flows.

Inputs: checked-in sources/toolchains; outputs: generated/build artifacts. Generated outputs must not become hand-maintained. Verify affected build or generation command after changes.

`bash scripts/gen-icons.sh` requires `rsvg-convert` and ImageMagick 7 (`magick`).
It renders every favicon and transparent manifest icon at its final size from
`ui/public/favicon.svg`, and generates the separate tiled Windows `.exe`/tray/taskbar
icon from `engine/cmd/etape/assets/etape-mark.svg`. Its mark fills 75% of the tile's
width. Native 16/20/24/32/40/48/64/96/128/256 px ICO entries are rendered separately
for Windows DPI scaling. The Apple touch icon stays tiled.

`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-windows-launcher.ps1`
checks the real Windows launch flow with a tiny fixture engine. Live, seeded
demo, and unseeded demo launches must rebuild and execute at the same persistent
path, retain the executable after exit for Explorer, and forward engine flags
including paths with spaces. UI building and icon-tool downloads are stubbed;
the engine compilation and launch use the installed Go toolchain. This check
also runs in the Windows CI job.

## CI helpers

Run these commands from the repository root. The [CI workflow](../.github/workflows/ci.yml)
and [validation guide](../AGENTS.md#validation) describe when to use them.

- `./scripts/check-docs.ps1` uses PowerShell 7 to check the working tree
  against `HEAD`, including staged changes. Stage new pages first. It checks
  whitespace, links in changed pages and links into those pages, including
  Markdown headings. External URLs are skipped. In Actions, `-CI -Base <sha>`
  compares the previous push tip or PR base with the checkout. Only a
  complete, recognized diff selects `prose`, `ui` or `engine`. No scope
  output means both suites run. See the [routing rules](../README.md#ci-equivalent-validation-on-windows).
- `./scripts/test-windows-engine.ps1 -Group capacity` runs `synth` and
  `tickstore`. `-Group general` runs all other packages discovered by
  `go list ./...`. Run them one at a time on a single machine.
- `node --test scripts/ci.test.mjs` exercises the watcher with simulated
  responses and checks scope selection and links in a temporary Git repository.

### Verify a specific commit

Skip the watcher for routine handoffs. When verification is required, use
Node 24 and the GitHub CLI with Actions read access. Record the full SHA with
`git rev-parse main` at push time.

- For the push, run `node scripts/wait-for-ci.mjs <sha>`. For a CI repair,
  confirm the affected job ran and passed. A scoped run can skip jobs.
- For full verification, use a run that exercised both suites. If needed,
  start one with `gh workflow run ci.yml --ref main` (Actions write access).
  Select the new manual run in Actions and use
  `node scripts/wait-for-ci.mjs <sha> --manual <run-id>`. The watcher rejects
  a different commit if `main` moved. The release workflow already runs full
  CI for its own revision.

Share the link and let the watcher finish quietly. It allows two minutes for
push indexing and 15 minutes overall. Failure, cancellation, timeout and
repeated API errors return nonzero. Inspect failed steps before retrying.
After rerunning failed jobs, append the previous attempt number (for example,
`1`) to either command. The watcher itself only reads status.

## Linux release smoke check

Run it from the repository root with a staged archive:

```bash
bash scripts/smoke-linux-release.sh eTape-<version>-linux-amd64.tar.gz
```

The check extracts only the archive into temporary state, runs the embedded-UI
binary with `-demo -no-open` outside the source tree, verifies startup/version,
HTTP `index.html`, its referenced JavaScript asset, and clean SIGTERM shutdown.
