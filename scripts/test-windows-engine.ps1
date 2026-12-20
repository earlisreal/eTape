# Keep the two longest packages together on a separate runner. Running one
# package at a time prevents other workloads from disturbing recorder timings.
param([Parameter(Mandatory)][ValidateSet('general', 'capacity')][string]$Group)

$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '../engine')
try {
    $packages = @(go list ./...)
    if ($LASTEXITCODE -ne 0) { throw 'Could not list Windows packages' }
    $capacity = @(go list ./internal/synth ./internal/tickstore)
    if ($LASTEXITCODE -ne 0 -or $capacity.Count -ne 2 -or
        ($capacity | Where-Object { $_ -cnotin $packages })) {
        throw 'Expected both capacity packages in go list ./...'
    }
    $general = @($packages | Where-Object { $_ -cnotin $capacity })
    if (!$general.Count -or $general.Count + $capacity.Count -ne $packages.Count) {
        throw 'Invalid Windows test partition'
    }

    $selected = if ($Group -eq 'capacity') { $capacity } else { $general }
    go test -p 1 @selected
    if ($LASTEXITCODE -ne 0) { throw "Windows $Group tests failed" }
} finally {
    Pop-Location
}
