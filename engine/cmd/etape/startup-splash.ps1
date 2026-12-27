# Runs in a separate STA PowerShell process. The launcher or engine owns the
# progress file. All content is rendered as text.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$progressFile = $env:ETAPE_STARTUP_PROGRESS
$parentID = [int]$env:ETAPE_SPLASH_PARENT
$parentProcess = $null
try { $parentProcess = [Diagnostics.Process]::GetProcessById($parentID) } catch {}
$form = New-Object Windows.Forms.Form
$form.Text = 'eTape'
$form.ClientSize = New-Object Drawing.Size(440, 155)
$form.AutoScaleMode = 'Dpi'
$form.FormBorderStyle = 'FixedDialog'
$form.StartPosition = 'CenterScreen'
$form.ShowInTaskbar = $false
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.ControlBox = $false
if ($env:ETAPE_SPLASH_ICON) {
    try { $form.Icon = New-Object Drawing.Icon($env:ETAPE_SPLASH_ICON) } catch {}
}
$mark = New-Object Windows.Forms.PictureBox
$mark.SetBounds(18, 19, 32, 32)
$mark.Image = $form.Icon.ToBitmap()
$form.Controls.Add($mark)
$title = New-Object Windows.Forms.Label
$title.Text = 'Starting eTape'
$title.Font = New-Object Drawing.Font('Segoe UI', 15)
$title.SetBounds(62, 20, 358, 29)
$form.Controls.Add($title)
$stage = New-Object Windows.Forms.Label
$stage.Text = 'Starting'
$stage.SetBounds(20, 65, 400, 40)
$form.Controls.Add($stage)
$elapsed = New-Object Windows.Forms.Label
$elapsed.SetBounds(20, 117, 210, 30)
$form.Controls.Add($elapsed)
$details = New-Object Windows.Forms.Button
$details.Text = 'Details'
$details.SetBounds(240, 112, 85, 29)
$details.Visible = $false
$form.Controls.Add($details)
$close = New-Object Windows.Forms.Button
$close.Text = 'Close'
$close.SetBounds(335, 112, 85, 29)
$close.Visible = $false
$close.Add_Click({ $form.Close() })
$form.Controls.Add($close)
$details.Add_Click({
    [void][Windows.Forms.MessageBox]::Show($form, $details.Tag, 'eTape startup details')
})
$clock = [Diagnostics.Stopwatch]::StartNew()
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 125
$timer.Add_Tick({
    $lines = @()
    try {
        $file = [IO.File]::Open($progressFile, 'Open', 'Read', 'ReadWrite, Delete')
        $reader = New-Object IO.StreamReader($file)
        try { $lines = @($reader.ReadToEnd() -split '\r?\n' | Where-Object { $_ }) }
        finally { $reader.Dispose() }
    } catch {}
    if ($lines.Count -gt 0) {
        $last = $lines[-1]
        if ($last -eq 'done') { $form.Close(); return }
        if ($last.StartsWith('error|')) {
            $stage.Text = $last.Substring(6)
            $close.Visible = $true
            $title.Text = 'eTape could not start'
        } elseif ($last.StartsWith('stage|')) {
            $stage.Text = $last.Substring(6)
        }
    }
    if ((!$parentProcess -or $parentProcess.HasExited) -and !$close.Visible) { $form.Close(); return }
    $elapsed.Text = '{0:0.0} seconds' -f $clock.Elapsed.TotalSeconds
    $details.Visible = $clock.Elapsed.TotalSeconds -ge 10 -or $close.Visible
    $details.Tag = (@($lines | ForEach-Object { $_ -replace '^(stage|error)\|', '' }) -join [Environment]::NewLine)
    if ($close.Visible) { $timer.Stop() }
})
try {
    $timer.Start()
    [void]$form.ShowDialog()
} finally {
    $timer.Dispose()
    $form.Dispose()
    if ($parentProcess) { $parentProcess.Dispose() }
    if ($env:ETAPE_SPLASH_OWNED -eq '1') {
        $dir = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($progressFile))
        if ([IO.Path]::GetDirectoryName($dir) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
            [IO.Path]::GetFileName($dir) -match '^etape-startup-\d+$') {
            try {
                [IO.File]::Delete((Join-Path $dir 'progress'))
                [IO.File]::Delete((Join-Path $dir 'etape.ico'))
                [IO.Directory]::Delete($dir)
            } catch {}
        }
    }
}
