# Convenience launcher for eTape on Windows. Mirrors run.sh. Three modes:
#   live  - real engine against %USERPROFILE%\.eTape\config.toml (live OpenD feed + venues)
#   demo  - real engine against a live synthetic market (no OpenD/broker needed)
#   dev   - mock WS engine + Vite dev server, hot reload for UI work
#
# Prefer invoking via run.cmd (it sets the PowerShell execution policy for you).
# Direct: powershell -ExecutionPolicy Bypass -File run.ps1 <mode> [options]
$ErrorActionPreference = 'Stop'

$Root      = $PSScriptRoot
$EngineDir = Join-Path $Root 'engine'
$EngineExe = Join-Path $EngineDir 'etape.exe'
$UIDir     = Join-Path $Root 'ui'
$Dist      = Join-Path $UIDir 'dist'

function Log($msg) { [Console]::Error.WriteLine("run.ps1: $msg") }

$script:ProgressFile = $null
$script:Step = $null
$script:StepClock = [Diagnostics.Stopwatch]::StartNew()
function Write-StartupProgress([string]$Line) {
    if ($script:ProgressFile) {
        try { [IO.File]::AppendAllText($script:ProgressFile, "$Line`n", (New-Object Text.UTF8Encoding($false))) }
        catch { Log 'startup progress unavailable' }
    }
}
function Set-StartupStage([string]$Stage, [string]$Phase) {
    if ($script:Step) {
        $summary = '{0} ({1:0} ms)' -f $script:Step, $script:StepClock.Elapsed.TotalMilliseconds
        Log "$env:ETAPE_STARTUP_ID $summary"
        Write-StartupProgress "  $summary"
    }
    $script:Step = $Stage
    $script:StepClock.Restart()
    if ($Phase) { Write-StartupProgress "phase|$Phase|$Stage" }
    else { Write-StartupProgress "stage|$Stage" }
}

function Get-BuildKey([string]$Kind, [string]$Directory, [string[]]$Extra = @()) {
    $scriptPath = Join-Path $Root 'scripts/windows-build-key.mjs'
    if (!(Test-Path -LiteralPath $scriptPath)) { return $null }
    $ErrorActionPreference = 'Continue'
    $key = & node $scriptPath $Kind $Directory @Extra 2>$null
    if ($LASTEXITCODE -eq 0 -and $key -match '^[a-f0-9]{64}$') { return $key }
    return $null
}

function Get-VerifiedHash([string]$Path) {
    if (Test-Path -LiteralPath $Path -PathType Leaf) {
        $stream = [IO.File]::OpenRead($Path)
        $algorithm = [Security.Cryptography.SHA256]::Create()
        try { return [BitConverter]::ToString($algorithm.ComputeHash($stream)) }
        finally { $stream.Dispose(); $algorithm.Dispose() }
    }
}

function Test-BuildRecord([string]$Path, [string]$InputKey, [string]$OutputKey) {
    return !$ForceRebuild -and $InputKey -and $OutputKey -and
        (Test-Path -LiteralPath $Path -PathType Leaf) -and
        ([IO.File]::ReadAllText($Path) -ceq "$InputKey $OutputKey")
}

function Save-BuildRecord([string]$Path, [string]$InputKey, [string]$OutputKey) {
    if ($InputKey -and $OutputKey) {
        [IO.File]::WriteAllText($Path, "$InputKey $OutputKey")
    }
}

function Show-Usage {
    Write-Output @'
Usage: run.cmd <mode> [options]     (or: powershell -File run.ps1 <mode> [options])

Modes:
  live               Build the UI, then run the real engine against
                     %USERPROFILE%\.eTape\config.toml (live OpenD feed + real
                     venues). Requires OpenD already running and logged in. Extra
                     args are passed through to the engine, e.g.:
                       run.cmd live -no-open -log C:\temp\etape.log

  demo [SEED]        Build the UI, then run the engine against a live
                     synthetic market -- no OpenD or broker required. A
                     random universe/seed is drawn per launch; pass SEED to
                     pin it to the same reproducible universe/day.

  dev [FIXTURE]      Run the mock WS engine + Vite dev server with hot
                     reload, for UI iteration. FIXTURE selects a
                     ui\fixtures\<name>.json (default: session-basic).

Examples:
  run.cmd live
  run.cmd demo
  run.cmd demo 42
  run.cmd dev ladder-tape
'@
}

function Build-UI {
    $record = Join-Path $Dist '.etape-build-key'
    $key = Get-BuildKey 'ui' $UIDir
    if (Test-BuildRecord $record $key (Get-BuildKey 'dist' $Dist)) { return }
    if (Test-Path -LiteralPath $record) { Remove-Item -LiteralPath $record }
    Set-StartupStage 'Building workspace'
    Push-Location $UIDir
    try {
        & npm run build
        if ($LASTEXITCODE -ne 0) { throw 'Workspace build failed. See the console.' }
        if ($key -ceq (Get-BuildKey 'ui' $UIDir)) {
            Save-BuildRecord $record $key (Get-BuildKey 'dist' $Dist)
        }
    } finally {
        Pop-Location
    }
}

function Build-WindowsEngine {
    Push-Location $EngineDir
    try {
        $tool = 'github.com/josephspurrier/goversioninfo/cmd/goversioninfo@v1.7.0'
        $flags = @('-64','-arm=false','-icon','cmd/etape/assets/etape.ico','-o','cmd/etape/etape_windows_amd64.syso','cmd/etape/versioninfo.json')
        $resource = Join-Path $EngineDir 'cmd/etape/etape_windows_amd64.syso'
        $record = Join-Path $EngineDir '.etape-icon-key'
        $goVersion = & go version
        if ($LASTEXITCODE -ne 0) { throw 'Could not identify the Go toolchain.' }
        $key = Get-BuildKey 'icon' (Join-Path $EngineDir 'cmd/etape') (@($goVersion, $tool) + $flags)
        if (!(Test-BuildRecord $record $key (Get-VerifiedHash $resource))) {
            if (Test-Path -LiteralPath $record) { Remove-Item -LiteralPath $record }
            Set-StartupStage 'Building Windows icon'
            & go run $tool @flags
            if ($LASTEXITCODE -ne 0) { throw 'Windows icon build failed. See the console.' }
            if ($key -ceq (Get-BuildKey 'icon' (Join-Path $EngineDir 'cmd/etape') (@($goVersion, $tool) + $flags))) {
                Save-BuildRecord $record $key (Get-VerifiedHash $resource)
            }
        }
        # Explorer keeps taskbar shortcuts after go run's temporary executable disappears.
        Set-StartupStage 'Checking engine build'
        $candidate = "$EngineExe.$PID.exe"
        try {
            if ($ForceRebuild) { & go build -a -o $candidate ./cmd/etape }
            else { & go build -o $candidate ./cmd/etape }
            if ($LASTEXITCODE -ne 0) { throw 'Engine build failed. See the console.' }
            if ((Get-VerifiedHash $candidate) -cne (Get-VerifiedHash $EngineExe)) {
                if (Test-Path -LiteralPath $EngineExe) {
                    [IO.File]::Replace($candidate, $EngineExe, "$candidate.bak")
                    Remove-Item -LiteralPath "$candidate.bak"
                }
                else { [IO.File]::Move($candidate, $EngineExe) }
            }
        } finally {
            if (Test-Path -LiteralPath $candidate) { Remove-Item -LiteralPath $candidate }
        }
    } finally {
        Pop-Location
    }
}

function Invoke-EtapeLaunch([string[]]$EngineFlags) {
    $splash = $null
    $splashDir = $null
    $mutex = $null
    $held = $false
    $code = 1
    $env:ETAPE_STARTUP_ID = [guid]::NewGuid().ToString('N')
    try {
        $headless = @($EngineFlags -match '^--?no-open(=true|=1|=t)?$').Count -gt 0 -or
            ($env:ETAPE_NO_OPEN -and $env:ETAPE_NO_OPEN -notin @('0','false'))
        if (!$headless) {
            try {
                $splashDir = Join-Path ([IO.Path]::GetTempPath()) ('etape-startup-' + [guid]::NewGuid())
                [void][IO.Directory]::CreateDirectory($splashDir)
                $script:ProgressFile = Join-Path $splashDir 'progress'
                $env:ETAPE_STARTUP_PROGRESS = $script:ProgressFile
                $env:ETAPE_SPLASH_PARENT = [string]$PID
                $env:ETAPE_SPLASH_ICON = Join-Path $EngineDir 'cmd/etape/assets/etape.ico'
                $env:ETAPE_SPLASH_MARK = Join-Path $EngineDir 'cmd/etape/assets/splash-mark.png'
                $env:ETAPE_SPLASH_SOURCE = '1'
                $env:ETAPE_SPLASH_OWNED = '0'
                $scriptPath = Join-Path $EngineDir 'cmd/etape/startup-splash.ps1'
                $splash = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -ArgumentList "-NoProfile -ExecutionPolicy Bypass -NonInteractive -STA -File `"$scriptPath`"" -WindowStyle Hidden -PassThru
            } catch { Log 'startup splash unavailable' }
        }
        Set-StartupStage 'Checking build' 'build'
        $algorithm = [Security.Cryptography.SHA256]::Create()
        try { $mutexKey = [BitConverter]::ToString($algorithm.ComputeHash([Text.Encoding]::UTF8.GetBytes($Root.ToUpperInvariant()))) }
        finally { $algorithm.Dispose() }
        $mutex = New-Object Threading.Mutex($false, "Local\eTape-build-$mutexKey")
        try { $held = $mutex.WaitOne() }
        catch [Threading.AbandonedMutexException] { $held = $true }
        Build-UI
        Build-WindowsEngine
        Set-StartupStage 'Starting engine'
        Set-Location $EngineDir
        # Release the build lock before waiting on the foreground engine.
        if ($script:ProgressFile) { $env:ETAPE_STARTUP_PROGRESS = $script:ProgressFile }
        $mutex.ReleaseMutex()
        $held = $false
        & $EngineExe -dist $Dist @EngineFlags
        $code = $LASTEXITCODE
        if ($code -ne 0) {
            if (!$script:ProgressFile -or !([IO.File]::ReadAllText($script:ProgressFile) -match '(?m)^error\|')) {
                Write-StartupProgress 'error|Engine startup failed. See the eTape log or console.'
            }
        }
        else { Write-StartupProgress 'done' }
    } catch {
        Log $_.Exception.Message
        Write-StartupProgress 'error|Could not build or launch eTape. See the console.'
    } finally {
        if ($held) { $mutex.ReleaseMutex() }
        if ($mutex) { $mutex.Dispose() }
        if ($splash -and $code -ne 0) { $splash.WaitForExit() }
        if ($splash -and !$splash.HasExited) { Write-StartupProgress 'done'; [void]$splash.WaitForExit(1000) }
        if ($script:ProgressFile) { Remove-Item -LiteralPath $script:ProgressFile -ErrorAction SilentlyContinue }
        if ($splashDir) { try { [IO.Directory]::Delete($splashDir) } catch {} }
    }
    exit $code
}

# Parse args WITHOUT a param() block so engine flags like -log=... pass
# through verbatim (PowerShell parameter binding would try to interpret them).
$Mode = 'live'
$Rest = @()
if ($args.Count -ge 1) { $Mode = [string]$args[0] }
if ($args.Count -ge 2) { $Rest = @($args[1..($args.Count - 1)]) }
$ForceRebuild = $Rest -contains '--rebuild'
$Rest = @($Rest | Where-Object { $_ -cne '--rebuild' })

switch ($Mode) {
    'live' {
        $env:SLOG_LEVEL = 'info'
        Invoke-EtapeLaunch $Rest
    }

    'demo' {
        # Optional leading positional SEED (any non-flag first arg); everything
        # else (e.g. -no-open, -log ...) passes through to the engine untouched.
        $seed = ''
        if ($Rest.Count -ge 1 -and [string]$Rest[0] -notlike '-*') {
            $seed = [string]$Rest[0]
            $Rest = @($Rest | Select-Object -Skip 1)
        }

        $env:SLOG_LEVEL = 'debug'
        if ($seed) {
            Invoke-EtapeLaunch (@('-demo','-demo-seed',$seed) + $Rest)
        } else {
            Invoke-EtapeLaunch (@('-demo') + $Rest)
        }
    }

    'dev' {
        $fixture = if ($Rest.Count -ge 1) { [string]$Rest[0] } else { 'session-basic' }
        Set-Location $UIDir

        Log "starting mock engine (fixture: $fixture)"
        # Launch via cmd.exe so npm resolves without guessing npm.cmd vs npm.ps1,
        # and so taskkill /T can tear down the whole cmd -> npm -> node tree.
        $mock = Start-Process -FilePath 'cmd.exe' `
            -ArgumentList @('/c', 'npm', 'run', 'mock-engine', '--', $fixture) `
            -NoNewWindow -PassThru

        $code = 1
        try {
            Log 'starting Vite dev server'
            & npm run dev
            $code = $LASTEXITCODE
        } finally {
            if ($mock -and -not $mock.HasExited) {
                Log "stopping mock engine (pid $($mock.Id))"
                & taskkill /T /F /PID $mock.Id 2>$null | Out-Null
            }
        }
        exit $code
    }

    { $_ -in @('-h', '--help', 'help') } {
        Show-Usage
        exit 0
    }

    default {
        Log "unknown mode '$Mode'"
        Show-Usage
        exit 1
    }
}
