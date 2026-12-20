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
  compares the previous push tip or PR base with the checkout and selects
  lightweight checks only for recognized prose.
- `./scripts/test-windows-engine.ps1 -Group capacity` runs `synth` and
  `tickstore`. `-Group general` runs all other packages discovered by
  `go list ./...`. Run them one at a time on a single machine.
- `node --test scripts/ci.test.mjs` exercises the watcher with simulated
  responses and checks documentation routing in a temporary Git repository.
- `node scripts/wait-for-ci.mjs <full-pushed-main-sha>` needs Node 24 and
  `gh` with Actions read access. Copy the SHA from `git rev-parse main` at
  push time. The watcher gives GitHub two minutes to index the push and
  waits up to 15 minutes overall. It returns nonzero on failure, cancellation,
  timeout or API errors. Recheck the same SHA if monitoring is interrupted.
  Inspect the reported failed steps before retrying. After a targeted rerun,
  append the previous attempt number (for example, `1`) to ignore the old
  result. The watcher never triggers a rerun.

## Linux release smoke check

Run it from the repository root with a staged archive:

```bash
bash scripts/smoke-linux-release.sh eTape-<version>-linux-amd64.tar.gz
```

The check extracts only the archive into temporary state, runs the embedded-UI
binary with `-demo -no-open` outside the source tree, verifies startup/version,
HTTP `index.html`, its referenced JavaScript asset, and clean SIGTERM shutdown.
