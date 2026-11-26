[CmdletBinding()]
param(
    [ValidateSet('Preview', 'Outgoing', 'Incoming')]
    [string]$Mode = 'Preview',
    [string]$InputDevice,
    [string]$OutputDevice,
    [string]$BridgePath = (Join-Path $PSScriptRoot '..\..\codex-zoom\apps\host-bridge\target\debug\zoom-host-bridge.exe'),
    [switch]$ListDevices,
    [switch]$Remember,
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $BridgePath -PathType Leaf)) {
    throw 'Could not find zoom-host-bridge.exe. Pass the pilot executable path with -BridgePath.'
}
$BridgePath = (Resolve-Path -LiteralPath $BridgePath).ProviderPath

function Show-Devices($Devices) {
    for ($i = 0; $i -lt $Devices.Count; $i++) {
        Write-Host ("  [{0}] {1}  ({2} Hz)" -f ($i + 1), $Devices[$i].name, $Devices[$i].sample_rate)
    }
}

function Select-Endpoint($Devices, [string]$Name, [string]$Role) {
    if (-not $Devices.Count) { throw "No devices are available for $Role." }
    if (-not $Name) {
        Write-Host $Role
        Show-Devices $Devices
        $selection = 0
        if (-not [int]::TryParse((Read-Host 'Device number'), [ref]$selection) -or
            $selection -lt 1 -or $selection -gt $Devices.Count) {
            throw 'Choose a number from the list.'
        }
        $Name = $Devices[$selection - 1].name
    }
    # The pilot accepts substrings and silently falls back to the Windows default.
    $exact = @($Devices | Where-Object { [string]::Equals($_.name, $Name, 'OrdinalIgnoreCase') })
    if ($exact.Count -ne 1) {
        throw "The name '$Name' must match exactly one device for $Role. Run -ListDevices."
    }
    $first = $Devices | Where-Object { $_.name.IndexOf($Name, [StringComparison]::OrdinalIgnoreCase) -ge 0 } | Select-Object -First 1
    if ($first.name -cne $exact[0].name) {
        throw "The pilot would select '$($first.name)' for '$Name'. Rename the device in Windows."
    }
    return $exact[0]
}

$originalEncoding = [Console]::OutputEncoding
try {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $inventory = & $BridgePath --list-devices
    if ($LASTEXITCODE -ne 0) { throw 'The pilot could not list Windows audio devices.' }
    $devices = ($inventory -join "`n") | ConvertFrom-Json
} finally {
    [Console]::OutputEncoding = $originalEncoding
}
if ($ListDevices) {
    Write-Host 'Inputs'
    Show-Devices $devices.inputs
    Write-Host 'Outputs'
    Show-Devices $devices.outputs
    return
}

$configDir = Join-Path $env:LOCALAPPDATA 'CodexVoiceBridge'
$settingsFile = Join-Path $configDir "$Mode.json"
if ((-not $InputDevice -or -not $OutputDevice) -and (Test-Path -LiteralPath $settingsFile -PathType Leaf)) {
    try {
        $saved = [IO.File]::ReadAllText($settingsFile) | ConvertFrom-Json
    } catch {
        throw "Could not read $settingsFile. Set -InputDevice and -OutputDevice with -Remember to replace it."
    }
    if (-not $InputDevice) { $InputDevice = $saved.input }
    if (-not $OutputDevice) { $OutputDevice = $saved.output }
}

$inputRole = 'Input: physical microphone'
$outputRole = 'Output: headphones'
$route = '/ws/audio'
switch ($Mode) {
    'Outgoing' {
        $outputRole = 'Output: playback end of the cable used as the Zoom microphone'
        Write-Host 'In Zoom, choose the recording end of the outgoing cable as your microphone.'
    }
    'Incoming' {
        $route = '/ws/listen'
        $inputRole = 'Input: recording end of the cable receiving Zoom speaker audio'
        Write-Host 'In Zoom, choose the playback end of a second cable as your speaker. Use a separate cable for the Zoom microphone.'
    }
    'Preview' { Write-Host 'Local preview: wear headphones to keep translated audio out of your microphone.' }
}
$source = Select-Endpoint $devices.inputs $InputDevice $inputRole
$sink = Select-Endpoint $devices.outputs $OutputDevice $outputRole
$cablePattern = '^(CABLE(?:-[A-Z])?)\s+(?:Input|Output|In|Out)\b'
if ($source.name -match $cablePattern) {
    $inputCable = $Matches[1]
    if ($sink.name -match $cablePattern -and $Matches[1] -eq $inputCable) {
        throw "Both endpoints belong to $inputCable. Use separate routes to prevent feedback."
    }
}
if ($source.sample_rate -le 0 -or $source.sample_rate -gt 65535) {
    throw 'Select an input rate of 65535 Hz or less in Windows, such as 48000 Hz.'
}
if ($sink.sample_rate -ne 48000) {
    throw 'Set your output device to 48000 Hz in Windows. The pilot plays samples at their original rate.'
}
if ($Remember) {
    [void][IO.Directory]::CreateDirectory($configDir)
    $settings = @{ input = $source.name; output = $sink.name } | ConvertTo-Json
    [IO.File]::WriteAllText($settingsFile, $settings, [Text.UTF8Encoding]::new($false))
}
Write-Host "$inputRole -> $($source.name)"
Write-Host "$outputRole -> $($sink.name)"
if ($CheckOnly) { return }

try {
    $health = Invoke-RestMethod -Uri 'http://127.0.0.1:18765/health' -TimeoutSec 4
} catch {
    throw 'The local engine is offline. Run docker compose up -d --build from the project folder.'
}
if ($health.key_configured -isnot [bool] -or -not $health.key_configured) {
    throw 'The engine needs a Soniox API key. Save one in Settings or run .\scripts\set-key.ps1, then try again.'
}

$cableEndpoint = if ($Mode -eq 'Incoming') { $source.name } else { $sink.name }
$cableLock = $null
try {
    if ($cableEndpoint -match $cablePattern) {
        $cable = $Matches[1].ToUpperInvariant()
        $created = $false
        $cableLock = [Threading.Mutex]::new($false, "Local\CodexVoiceBridge-$cable", [ref]$created)
        if (-not $created) { throw "$cable is in use by another route. Use a separate cable for each direction." }
    }
    Write-Host "Starting $Mode. Press Ctrl+C in this console to stop audio."
    & $BridgePath --headless --engine "ws://127.0.0.1:18765$route" --control-host 127.0.0.1 --control-port 0 --input $source.name --output $sink.name
    if ($LASTEXITCODE -ne 0) { throw "The Windows bridge exited with code $LASTEXITCODE." }
} finally {
    if ($cableLock) { $cableLock.Dispose() }
}
