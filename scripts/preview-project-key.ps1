[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('project_key', 'save_project_key', 'board_speech_key', 'remove_project_key')][string]$Action)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$project = Split-Path $PSScriptRoot -Parent
if ($env:SONIOX_BRIDGE_ROOT) {
    if (![IO.Path]::IsPathRooted($env:SONIOX_BRIDGE_ROOT)) { exit 1 }
    $project = $env:SONIOX_BRIDGE_ROOT
}
try {
    $directory = Join-Path $project '.secrets'
    $useNative = $false
    if (!$env:SONIOX_BRIDGE_ROOT -and [IO.Path]::IsPathRooted($env:LOCALAPPDATA)) {
        . (Join-Path $PSScriptRoot 'native-settings.ps1')
        $nativeSettings = Get-BridgeNativeSettingsDirectory
        $useNative = [IO.Directory]::Exists($nativeSettings)
        if ($useNative) { $directory = $nativeSettings }
    }
    $path = Join-Path $directory 'soniox.key'
    if ($Action -eq 'remove_project_key') {
        try { [IO.File]::Delete($path) } catch [IO.DirectoryNotFoundException] {}
        exit 0
    }
    if ($Action -eq 'save_project_key') {
        & (Join-Path $project 'scripts/set-key.ps1') -FromStdin -NativeSettings:$useNative *> $null
    }
    try {
        $file = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite,Delete')
    } catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] {
        if ($Action -eq 'project_key') { exit 0 }
        exit 2
    }
    try {
        if ($Action -ne 'board_speech_key') {
            if ($file.Length -eq 0) { exit 0 }
            $count = if ($file.Length -ge 32) { 12 } elseif ($file.Length -ge 8) { 4 } else { 0 }
            $bytes = [byte[]]::new($count)
            if ($file.Read($bytes, 0, $count) -ne $count) { exit 1 }
            $prefix = [Text.Encoding]::ASCII.GetString($bytes)
            if ($prefix -notmatch '^[!-~]*$') { $prefix = '' }
            [Console]::Write($prefix + ([string][char]0x2022) * 4)
            exit 0
        }
        if ($file.Length -lt 1 -or $file.Length -gt 4096) { exit 2 }
        $reader = [IO.StreamReader]::new($file)
        try { $key = $reader.ReadToEnd().Trim() } finally { $reader.Dispose() }
        if ($key -notmatch '^[!-~]+$') { exit 2 }
    } finally { $file.Dispose() }
    try {
        $session = Invoke-RestMethod -Method Post -Uri 'https://api.soniox.com/v1/auth/temporary-api-key' -MaximumRedirection 0 -TimeoutSec 15 -ContentType 'application/json' -Headers @{Authorization = "Bearer $key"} -Body '{"usage_type":"transcribe_websocket","expires_in_seconds":60,"single_use":true,"max_session_duration_seconds":3600}'
    } catch {
        if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -in 401,403) { exit 3 }
        exit 4
    }
    if ($session.api_key -cnotmatch '^snx_temp_[A-Za-z0-9._~-]{1,2039}$' -or $session.api_key -eq $key) { exit 3 }
    [Console]::Write($session.api_key)
} catch { exit 1 }
