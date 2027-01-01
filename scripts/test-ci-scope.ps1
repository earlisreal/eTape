# Exercise real diffs and Markdown checks in one PowerShell process. The Node
# test owns the temporary directory and removes it even on failure.
param([Parameter(Mandatory)][string]$TempDir)

$ErrorActionPreference = 'Stop'
$repo = New-Item -ItemType Directory -Path (Join-Path $TempDir 'repo')

function Invoke-FixtureGit {
    git @args
    if ($LASTEXITCODE) { throw "Fixture git command failed: $args" }
}

function Write-Fixture($Path, $Text) {
    $full = Join-Path $repo.FullName $Path
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($full))
    [IO.File]::WriteAllText($full, $Text + "`n")
}

function Save-Fixture {
    Invoke-FixtureGit add -A
    Invoke-FixtureGit -c user.name=CI -c user.email=ci@example.org commit -qm fixture
    Invoke-FixtureGit rev-parse HEAD
}

function Assert-Scope($Base, $Expected, $ErrorMessage) {
    $env:GITHUB_OUTPUT = Join-Path $TempDir ([IO.Path]::GetRandomFileName())
    try {
        & "$PSScriptRoot/check-docs.ps1" -CI -Base $Base
    } catch {
        if ($ErrorMessage -and $_.Exception.Message.StartsWith($ErrorMessage)) { return }
        throw
    }
    $actual = 'full'
    if (Test-Path $env:GITHUB_OUTPUT) {
        $actual = (Get-Content -Raw $env:GITHUB_OUTPUT).Trim() -creplace '^scope=', ''
    }
    if ($actual -cne $Expected) { throw "Diff from $Base expected $Expected, got $actual" }
}

Push-Location $repo.FullName
try {
    Invoke-FixtureGit init -q
    Invoke-FixtureGit config core.autocrlf false
    Invoke-FixtureGit config core.filemode false
    Write-Fixture main.go 'package main'
    Write-Fixture README.md '# Hello'
    $initial = Save-Fixture
    Write-Fixture docs/guide.md '[Home](../README.md#hello)'
    $guide = Save-Fixture
    Assert-Scope $initial prose
    Assert-Scope ('a' * 40) full
    Assert-Scope ('0' * 40) full
    Assert-Scope $guide full # Empty comparison.

    Write-Fixture README.md '# Changed'
    $heading = Save-Fixture
    Assert-Scope $guide error 'Broken local links' # Broken inbound link.
    Write-Fixture docs/guide.md "[Home](../README.md#changed)  `t"
    $whitespace = Save-Fixture
    Assert-Scope $heading error 'Whitespace check failed'
    Invoke-FixtureGit mv main.go docs/example.md
    $renamed = Save-Fixture
    Assert-Scope $whitespace full
    Write-Fixture unknown.md 'unknown'
    $unknown = Save-Fixture
    Assert-Scope $renamed full
    Write-Fixture main.go 'package main'
    Write-Fixture docs/guide.md '[Home](../README.md#changed)'
    $base = Save-Fixture
    Assert-Scope $unknown full

    Write-Fixture ui/src/Panel.tsx 'export const panel = 1;'
    Write-Fixture ui/src/style.css 'body {}'
    Write-Fixture ui/e2e/chart-order-layout.mjs 'export {};'
    Write-Fixture ui/public/fonts/font.woff2 'font'
    Write-Fixture ui/public/licenses/font.txt 'license'
    Write-Fixture docs/guide.md '[Updated](../README.md#changed)'
    $ui = Save-Fixture
    Assert-Scope $base ui
    Write-Fixture engine/internal/exec/order.go 'package exec'
    Write-Fixture engine/README.md 'Engine'
    $engine = Save-Fixture
    Assert-Scope $ui engine
    Assert-Scope $base full # Multi-commit push touching both components.
    Invoke-FixtureGit mv engine/internal/exec/order.go ui/src/order.ts
    $base = Save-Fixture
    Assert-Scope $engine full # Both sides of a rename count.

    Write-Fixture ui/src/order.ts 'export {};'
    $onlyUI = Save-Fixture
    Assert-Scope $base ui
    Invoke-FixtureGit update-index --chmod=+x ui/src/order.ts
    Invoke-FixtureGit -c user.name=CI -c user.email=ci@example.org commit -qm mode
    $base = Invoke-FixtureGit rev-parse HEAD
    Assert-Scope $onlyUI full # Even known paths must be regular, non-executable files.

    foreach ($file in @(
        'engine/internal/uihub/wsmsg/payloads.go', 'engine/internal/session/calendar.go',
        'engine/cmd/gen-session-calendar/main.go', 'ui/src/gen/wsmsg.ts', 'ui/src/wire/WsClient.ts',
        'ui/public/favicon.ico', 'ui/vitest.config.ts', 'ui/package-lock.json', 'engine/go.sum',
        '.github/workflows/ci.yml'
    )) {
        Write-Fixture $file 'shared input'
        $next = Save-Fixture
        Assert-Scope $base full
        $base = $next
    }
} finally {
    Pop-Location
}
Write-Output 'Scope checks complete'
