# Run from the repo root with PowerShell 7. Locally, include staged files and
# tracked edits. In Actions, no scope output means run the full suite.
param([string]$Base = 'HEAD', [switch]$CI)

$ErrorActionPreference = 'Stop'
$range = @($Base)
if ($CI) {
    if ($Base -cnotmatch '^[0-9a-f]{40}$' -or $Base -eq ('0' * 40)) { return }
    $range += 'HEAD'
    # A multi-commit push can put the previous tip outside the shallow checkout.
    git cat-file -e $Base 2>$null
    if ($LASTEXITCODE -ne 0) {
        git fetch --quiet --no-tags --depth=1 origin $Base 2>$null
        if ($LASTEXITCODE -ne 0) { Write-Host 'Base unavailable. Running full CI.'; exit 0 }
    }
}

# Keep both sides of renames. Reject non-regular files, mode changes, and
# quoted/unusual paths instead of trying to infer their meaning.
$diff = @(git -c core.quotepath=false diff --raw --no-renames @range -- 2>$null)
if ($LASTEXITCODE -ne 0 -or !$diff.Count) {
    if ($CI) { Write-Host 'No complete comparison. Running full CI.'; exit 0 }
    if ($LASTEXITCODE -ne 0) { throw 'Cannot compare documentation changes' }
}
$guide = '(?x)^(
    README\.md | AGENTS\.md | CONTEXT\.md |
    (docs|\.scratch)/.+\.md |
    (scripts|prototypes|engine|ui)/README\.md |
    engine/(cmd|internal|scripts)/(.+/)?README\.md |
    ui/(src|test|e2e)/(.+/)?README\.md
)$'
$uiSource = '(?x)^ui/(
    (src|test|e2e|fixtures|mock-engine)/[\w./-]+\.(tsx?|css) |
    e2e/[\w./-]+\.mjs |
    public/fonts/[\w.-]+\.woff2 | public/licenses/[\w.-]+\.txt |
    test/golden/goldens/[\w.-]+\.png
)$'
$changed = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
$scope = 'prose'
foreach ($entry in $diff) {
    $meta, $file = $entry -split '\t', 2
    if ($file -clike '*.md') { [void]$changed.Add($file) }
    if (!$CI) { continue }
    if ($meta -cnotmatch '^:(000000 100644|100644 (100644|000000)) [a-f0-9]+ [a-f0-9]+ [AMD]$') { return }
    if ($file -cmatch $guide) { continue }

    # Narrow CI only for known component sources. Generated types, their Go
    # inputs, dependencies, tooling and shared assets need both suites.
    if ($file -cmatch $uiSource -and $file -notmatch '^ui/src/(gen|wire)/') {
        $component = 'ui'
    } elseif ($file -cmatch '^engine/(cmd|internal)/[\w./-]+\.go$' -and
              $file -notmatch '^engine/(cmd/gen-session-calendar|internal/(session|uihub/wsmsg))/') {
        $component = 'engine'
    } else {
        Write-Host 'Shared or unfamiliar input. Running full CI.'
        return
    }
    if ($scope -ne 'prose' -and $scope -ne $component) {
        Write-Host 'Both components changed. Running full CI.'
        return
    }
    $scope = $component
}

git diff --check @range --
if ($LASTEXITCODE -ne 0) { throw 'Whitespace check failed' }
if ($CI) {
    Write-Host "Selected CI scope: $scope"
    "scope=$scope" >> $env:GITHUB_OUTPUT
}
if (!$changed.Count) { return }

# Render Markdown so code examples are ignored and reference links, images
# and heading IDs work. Check inbound links too when a page is moved or removed.
$root = (Get-Location).Path
$tracked = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
foreach ($path in (git -c core.quotepath=false ls-files)) { [void]$tracked.Add($path) }
if ($LASTEXITCODE -ne 0) { throw 'Cannot list tracked files' }
$pages = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
foreach ($file in $tracked) {
    if ($file -clike '*.md' -and (Test-Path -LiteralPath $file -PathType Leaf)) {
        $pages[$file] = (ConvertFrom-Markdown -LiteralPath $file).Html
    }
}
$errors = @()
foreach ($file in $pages.Keys) {
    $dir = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($file, $root))
    foreach ($link in [regex]::Matches($pages[$file], '(?:href|src)="([^"]+)"')) {
        $url = [Net.WebUtility]::HtmlDecode($link.Groups[1].Value)
        if ($url -match '^[a-z][a-z0-9+.-]*:|^//') { continue }
        $path, $anchor = $url -split '#', 2
        $path = [Uri]::UnescapeDataString(($path -split '\?', 2)[0])
        $target = $file
        if ($path) {
            $baseDir = if ($path.StartsWith('/')) { $root } else { $dir }
            $full = [IO.Path]::GetFullPath($path.TrimStart('/'), $baseDir)
            $target = [IO.Path]::GetRelativePath($root, $full).Replace('\', '/').TrimEnd('/')
        }
        if (!$changed.Contains($file) -and !$changed.Contains($target)) { continue }
        if ($target -match '^\.\.(/|$)' -or !(Test-Path -LiteralPath $target) -or
            (!$tracked.Contains($target) -and !(Test-Path -LiteralPath $target -PathType Container))) {
            $errors += "$file -> $url"
        } elseif ($anchor -and $pages.ContainsKey($target) -and
                  !$pages[$target].Contains('id="' + [Uri]::UnescapeDataString($anchor) + '"')) {
            $errors += "$file -> $url"
        }
    }
}
if ($errors) { throw ("Broken local links" + [Environment]::NewLine + ($errors -join [Environment]::NewLine)) }
Write-Host "Checked whitespace and local links for $($changed.Count) Markdown files."
