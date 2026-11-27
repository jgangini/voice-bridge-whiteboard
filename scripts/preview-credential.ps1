[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('label', 'save', 'remove', 'read', 'temporary')][string]$Action, [ValidateSet('openai','soniox')][string]$Provider = 'openai')

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

function Write-ProtectedFile([byte[]]$Data, [switch]$Import) {
    [void][IO.Directory]::CreateDirectory($directory)
    $temporary = Join-Path $directory ([IO.Path]::GetRandomFileName())
    $file = [IO.File]::Open($temporary, 'CreateNew', 'Write', 'None')
    try {
        try { $file.Write($Data, 0, $Data.Length) } finally { $file.Dispose() }
        if (!$Import -and [IO.File]::Exists($path)) {
            [IO.File]::Replace($temporary, $path, [Management.Automation.Language.NullString]::Value)
        } else {
            try { [IO.File]::Move($temporary, $path) }
            catch [IO.IOException] {
                if (![IO.File]::Exists($path)) { throw }
                if (!$Import) { [IO.File]::Replace($temporary, $path, [Management.Automation.Language.NullString]::Value) }
            }
        }
    } finally { [IO.File]::Delete($temporary) }
}

function Test-RegularLegacyFile([string]$Source) {
    if ($Source -notmatch '^[A-Za-z]:[\\/]' -or $Source -match '(^|[\\/])\.\.([\\/]|$)') { return }
    $ancestors = [Collections.Generic.Stack[string]]::new()
    for ($current = [IO.FileInfo]::new($Source).Directory; $current; $current = $current.Parent) {
        $ancestors.Push($current.FullName)
    }
    foreach ($ancestor in $ancestors) {
        $directoryInfo = Get-Item -Force -LiteralPath $ancestor -ErrorAction Ignore
        if (!$directoryInfo -or ($directoryInfo.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
    }
    $item = Get-Item -Force -LiteralPath $Source -ErrorAction Ignore
    return $item -and !$item.PSIsContainer -and !($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
}

function Read-LegacyFile([string]$Source, [int]$Limit) {
    if (!(Test-RegularLegacyFile $Source)) { return }
    $stream = [IO.File]::Open($Source, 'Open', 'Read', 'ReadWrite,Delete')
    try {
        $length = $stream.Length
        if ($length -lt 1 -or $length -gt $Limit) { return }
        $reader = [IO.BinaryReader]::new($stream)
        return ,$reader.ReadBytes([int]$length)
    } finally { $stream.Dispose() }
}

function Import-LegacyKey {
    if ([IO.File]::Exists($path)) { return }
    if ($Provider -eq 'openai') {
        $sources = @(Join-Path $env:LOCALAPPDATA 'CodexVoiceBridge/openai.dpapi')
    } else {
        $installed = Join-Path $env:LOCALAPPDATA 'Programs/SonioxVoiceBridge'
        $pointer = Read-LegacyFile (Join-Path $installed 'DockerProject.txt') 4096
        $sources = @(
            if ($env:SONIOX_BRIDGE_ROOT -match '^[A-Za-z]:[\\/]') { Join-Path $env:SONIOX_BRIDGE_ROOT '.secrets/soniox.key' }
            if ($pointer) {
                $folder = [Text.Encoding]::UTF8.GetString($pointer).Trim()
                if ($folder -match '^[A-Za-z]:[\\/]' -and (Test-RegularLegacyFile (Join-Path $folder 'compose.yaml'))) {
                    Join-Path $folder '.secrets/soniox.key'
                }
            }
            Join-Path $env:LOCALAPPDATA 'CodexVoiceBridge/native-settings/soniox.key'
            Join-Path $installed '.secrets/soniox.key'
            if (!$env:SONIOX_BRIDGE_ROOT) { Join-Path (Split-Path $PSScriptRoot -Parent) '.secrets/soniox.key' }
        )
    }
    foreach ($source in $sources) {
        if ($Provider -eq 'openai') {
            $old = Read-LegacyFile $source 16384
            if (!$old) { continue }
            try { $clear = [Security.Cryptography.ProtectedData]::Unprotect($old, $null, $scope) }
            catch [Security.Cryptography.CryptographicException] { continue }
        } else { $clear = Read-LegacyFile $source 4096 }
        if (!$clear) { continue }
        try {
            $text = [Text.Encoding]::UTF8.GetString($clear).Trim()
            if ($text -cnotmatch $pattern) { continue }
            $keyBytes = [Text.Encoding]::ASCII.GetBytes($text)
            try { $protected = [Security.Cryptography.ProtectedData]::Protect($keyBytes, $null, $scope) }
            finally { [Array]::Clear($keyBytes, 0, $keyBytes.Length) }
            Write-ProtectedFile $protected -Import
            return
        } finally { [Array]::Clear($clear, 0, $clear.Length) }
    }
}

try {
    if (![IO.Path]::IsPathRooted($env:LOCALAPPDATA)) { exit 1 }
    $directory = Join-Path $env:LOCALAPPDATA 'VoiceBridgeWhiteboard'
    $path = Join-Path $directory "$Provider.dpapi"
    $pattern = if ($Provider -eq 'openai') { '\Ask-[A-Za-z0-9_-]{12,4093}\z' } else { '\Asnx_proj_[A-Za-z0-9._~-]{1,4087}\z' }
    Add-Type -AssemblyName System.Security
    $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
    $removed = 'whiteboard-key-removed-v1'

    switch ($Action) {
        'save' {
            $reader = [Console]::In
            $buffer = [char[]]::new(4097)
            $count = $reader.ReadBlock($buffer, 0, $buffer.Length)
            $value = [string]::new($buffer, 0, $count).Trim()
            if ($count -gt 4096 -or $value -cnotmatch $pattern) { exit 2 }
            $bytes = [Text.Encoding]::ASCII.GetBytes($value)
            try { $encrypted = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope) }
            finally { [Array]::Clear($bytes, 0, $bytes.Length) }

            Write-ProtectedFile $encrypted
            if ($Provider -eq 'soniox') { [Console]::Write($value.Substring(0, [Math]::Min(11, $value.Length - 1)) + ([string][char]0x2022) * 4) }
            else { [Console]::Write('true') }
        }
        'remove' {
            Write-ProtectedFile ([Text.Encoding]::ASCII.GetBytes($removed))
        }
        { $_ -in 'read', 'label', 'temporary' } {
            Import-LegacyKey
            try { $file = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite,Delete') }
            catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] {
                if ($Action -eq 'label') { exit 0 }
                if ($Provider -eq 'soniox') { exit 2 }
                exit 3
            }
            try {
                if ($file.Length -lt 1 -or $file.Length -gt 16384) { exit 1 }
                $encrypted = [byte[]]::new($file.Length)
                $count = 0
                while ($count -lt $encrypted.Length) {
                    $received = $file.Read($encrypted, $count, $encrypted.Length - $count)
                    if ($received -eq 0) { exit 1 }
                    $count += $received
                }
            } finally { $file.Dispose() }
            if ($encrypted.Length -eq $removed.Length -and [Text.Encoding]::ASCII.GetString($encrypted) -ceq $removed) {
                if ($Action -eq 'label') { exit 0 }
                if ($Provider -eq 'soniox') { exit 2 }
                exit 3
            }
            $bytes = [Security.Cryptography.ProtectedData]::Unprotect($encrypted, $null, $scope)
            try {
                $value = [Text.Encoding]::ASCII.GetString($bytes)
                if ($value -cnotmatch $pattern) { exit 1 }
                if ($Action -eq 'temporary' -and $Provider -eq 'soniox') {
                    try {
                        $session = Invoke-RestMethod -Method Post -Uri 'https://api.soniox.com/v1/auth/temporary-api-key' -MaximumRedirection 0 -TimeoutSec 15 -ContentType 'application/json' -Headers @{Authorization = "Bearer $value"} -Body '{"usage_type":"transcribe_websocket","expires_in_seconds":60,"single_use":true,"max_session_duration_seconds":3600}'
                    } catch {
                        if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -in 401,403) { exit 3 }
                        exit 4
                    }
                    if ($session.api_key -cnotmatch '^snx_temp_[A-Za-z0-9._~-]{1,2039}$' -or $session.api_key -eq $value) { exit 3 }
                    [Console]::Write($session.api_key)
                } elseif ($Action -eq 'label') {
                    [Console]::Write($value.Substring(0, [Math]::Min($value.Length - 1, 11)) + ([string][char]0x2022) * 4)
                } elseif ($Provider -eq 'openai' -and $Action -eq 'read') {
                    [Console]::Write($value)
                }
            } finally { [Array]::Clear($bytes, 0, $bytes.Length) }
        }
    }
} catch { exit 1 }
