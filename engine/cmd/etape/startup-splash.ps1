# Runs in a separate STA PowerShell process. The launcher or engine owns the
# progress file. Treat labels from the file as plain text.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$progressFile = $env:ETAPE_STARTUP_PROGRESS
$parentID = [int]$env:ETAPE_SPLASH_PARENT
$parentProcess = $null
try { $parentProcess = [Diagnostics.Process]::GetProcessById($parentID) } catch {}
$form = New-Object Windows.Forms.Form
$form.Text = 'eTape'
$form.ClientSize = New-Object Drawing.Size(540, 270)
$form.AutoScaleDimensions = New-Object Drawing.SizeF(96, 96)
$form.AutoScaleMode = 'Dpi'
$form.FormBorderStyle = 'None'
$form.StartPosition = 'CenterScreen'
$form.ShowInTaskbar = $false
$form.BackColor = [Drawing.Color]::White
$form.ForeColor = [Drawing.Color]::FromArgb(23, 35, 52)
$icon = $null
if ($env:ETAPE_SPLASH_ICON) {
    try {
        $icon = New-Object Drawing.Icon($env:ETAPE_SPLASH_ICON)
        $form.Icon = $icon
    } catch {}
}
$branding = New-Object Windows.Forms.Panel
$branding.SetBounds(0, 0, 540, 210)
$branding.BackColor = [Drawing.Color]::FromArgb(250, 246, 238)
$form.Controls.Add($branding)
$mark = New-Object Windows.Forms.PictureBox
$mark.SetBounds(304, 6, 198, 198)
$mark.SizeMode = 'Zoom'
if ($env:ETAPE_SPLASH_MARK) {
    try { $mark.Image = [Drawing.Image]::FromFile($env:ETAPE_SPLASH_MARK) } catch {}
}
if (!$mark.Image -and $icon) { $mark.Image = $icon.ToBitmap() }
$branding.Controls.Add($mark)
$labelBrush = [Drawing.SolidBrush]::new($form.ForeColor)
$paintLabel = {
    param($sender, $eventArgs)
    # Use grayscale antialiasing to keep the edges free of color fringes.
    $eventArgs.Graphics.TextRenderingHint = 'AntiAliasGridFit'
    $bounds = [Drawing.RectangleF]::new(0, 0, $sender.ClientSize.Width, $sender.ClientSize.Height)
    $eventArgs.Graphics.DrawString($sender.AccessibleName, $sender.Font, $labelBrush, $bounds, $sender.Tag)
}
$title = New-Object Windows.Forms.Label
$title.AccessibleName = 'eTape'
$titleFont = New-Object Drawing.Font('Segoe UI', 48, [Drawing.FontStyle]::Bold)
$titleFormat = [Drawing.StringFormat]::new()
$titleFormat.LineAlignment = 'Center'
$title.Tag = $titleFormat
$title.Font = $titleFont
$title.SetBounds(17, 0, 282, 198)
$title.Add_Paint($paintLabel)
$branding.Controls.Add($title)
$stage = New-Object Windows.Forms.Label
$stage.AccessibleName = 'Starting eTape'
$stageFont = New-Object Drawing.Font('Segoe UI Semibold', 10)
$stageFormat = [Drawing.StringFormat]::new()
$stage.Tag = $stageFormat
$stage.Font = $stageFont
$stage.SetBounds(13, 215, 406, 39)
$stage.Add_Paint($paintLabel)
$form.Controls.Add($stage)
$track = New-Object Windows.Forms.Panel
$track.SetBounds(15, 254, 510, 6)
$track.BackColor = [Drawing.Color]::FromArgb(224, 226, 220)
$form.Controls.Add($track)
$fill = New-Object Windows.Forms.Panel
$fill.Dock = 'Left'
$fill.Width = 0
$fill.BackColor = [Drawing.Color]::FromArgb(23, 122, 88)
$track.Controls.Add($fill)
$pulse = New-Object Windows.Forms.Panel
$pulse.Visible = $false
$track.Controls.Add($pulse)
$pulse.BringToFront()
$details = New-Object Windows.Forms.Button
$details.Text = 'Details'
$details.SetBounds(432, 215, 93, 28)
$details.Visible = $false
$form.Controls.Add($details)
$close = New-Object Windows.Forms.Button
$close.Text = 'Close'
$close.SetBounds(432, 215, 93, 28)
$close.Visible = $false
$close.Add_Click({ $form.Close() })
$form.Controls.Add($close)
$details.Add_Click({
    [void][Windows.Forms.MessageBox]::Show($form, $details.Tag, 'eTape startup details')
})
$clock = [Diagnostics.Stopwatch]::StartNew()
$phases = @('configuration', 'local-store', 'execution-venues', 'order-recovery', 'workspace-server', 'workspace-window')
if ($env:ETAPE_SPLASH_SOURCE -eq '1') { $phases = @('build') + $phases }
$state = @{ completed = 0; stepAt = 0.0; snapshot = ''; history = @(); failed = $false }
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 125
$timer.Add_Tick({
    $snapshot = $state.snapshot
    try {
        $file = [IO.File]::Open($progressFile, 'Open', 'Read', 'ReadWrite, Delete')
        $reader = New-Object IO.StreamReader($file)
        try { $snapshot = $reader.ReadToEnd() }
        finally { $reader.Dispose() }
    } catch {}
    $elapsed = $clock.Elapsed.TotalSeconds
    if ($snapshot -cne $state.snapshot) {
        $state.snapshot = $snapshot
        $history = [Collections.Generic.List[string]]::new()
        $label = $stage.AccessibleName
        # The writer may be appending the final line while we read.
        $lines = $snapshot -split '\r?\n'
        for ($i = 0; $i -lt $lines.Count - 1; $i++) {
            $record = $lines[$i]
            if ($record -ceq 'done') { $form.Close(); return }
            if ($record -cmatch '^phase\|([^|]+)\|(.+)$') {
                $state.completed = [Math]::Max($state.completed, [Array]::IndexOf($phases, $Matches[1]))
                $label = $Matches[2]
                $history.Add($label)
            } elseif ($record.StartsWith('stage|')) {
                $label = $record.Substring(6)
                $history.Add($label)
            } elseif ($record.StartsWith('error|')) {
                $label = $record.Substring(6)
                $history.Add($label)
                $state.failed = $true
                break
            } elseif ($record.StartsWith('  ')) {
                $history.Add($record)
            }
        }
        $state.history = $history
        if ($label -cne $stage.AccessibleName) {
            $state.stepAt = $elapsed
            $stage.AccessibleName = $label
            $stage.Invalidate()
        }
    }
    if (!$state.failed -and (!$parentProcess -or $parentProcess.HasExited)) { $form.Close(); return }
    $fill.Width = [int]($track.ClientSize.Width * $state.completed / $phases.Count)
    $stepAge = $elapsed - $state.stepAt
    $pulse.Visible = !$state.failed -and $stepAge -ge 2
    if ($pulse.Visible) {
        $edgeWidth = [Math]::Min($track.ClientSize.Height, $track.ClientSize.Width)
        $pulse.SetBounds([Math]::Max(0, $fill.Width - $edgeWidth), 0, $edgeWidth, $track.ClientSize.Height)
        $light = [int](16 * (1 + [Math]::Sin($stepAge * 4)))
        $pulse.BackColor = [Drawing.Color]::FromArgb(23 + $light, 122 + $light, 88 + $light)
    }
    $details.Visible = $elapsed -ge 10 -or $state.failed
    if ($details.Visible) {
        $details.Tag = (@(('Elapsed time: {0:0.0} seconds' -f $elapsed)) + @($state.history)) -join [Environment]::NewLine
    }
    if ($state.failed) {
        $form.Text = 'eTape could not start'
        $stage.Width = $track.Width
        $stage.Height = 2 * $close.Height
        $track.Top = $stage.Bottom
        $margin = [int]($track.Left / 2)
        $close.Top = $track.Bottom + $margin
        $details.Top = $close.Top
        $details.Left = $close.Left - $close.Width - $track.Left
        $form.ClientSize = New-Object Drawing.Size($form.ClientSize.Width, ($close.Bottom + $margin))
        $close.Visible = $true
        $form.CancelButton = $close
        $timer.Stop()
    }
})
try {
    $timer.Start()
    [void]$form.ShowDialog()
} finally {
    $timer.Dispose()
    if ($mark.Image) { $mark.Image.Dispose() }
    $form.Dispose()
    $stageFormat.Dispose()
    $titleFormat.Dispose()
    $labelBrush.Dispose()
    $titleFont.Dispose()
    $stageFont.Dispose()
    if ($icon) { $icon.Dispose() }
    if ($parentProcess) { $parentProcess.Dispose() }
    if ($env:ETAPE_SPLASH_OWNED -eq '1') {
        $dir = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($progressFile))
        if ([IO.Path]::GetDirectoryName($dir) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
            [IO.Path]::GetFileName($dir) -match '^etape-startup-\d+$') {
            try {
                [IO.File]::Delete((Join-Path $dir 'progress'))
                [IO.File]::Delete((Join-Path $dir 'etape.ico'))
                [IO.File]::Delete((Join-Path $dir 'splash-mark.png'))
                [IO.Directory]::Delete($dir)
            } catch {}
        }
    }
}
