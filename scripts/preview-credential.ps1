[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('label', 'save', 'remove', 'read', 'temporary')][string]$Action, [ValidateSet('openai','soniox')][string]$Provider = 'openai')

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

try {
    if (![IO.Path]::IsPathRooted($env:LOCALAPPDATA)) { exit 1 }
    $directory = Join-Path $env:LOCALAPPDATA 'VoiceBridgeWhiteboard'
    $path = Join-Path $directory "$Provider.dpapi"
    $pattern = if ($Provider -eq 'openai') { '\Ask-[A-Za-z0-9_-]{12,4093}\z' } else { '\Asnx_proj_[A-Za-z0-9._~-]{1,4087}\z' }
    Add-Type -AssemblyName System.Security
    $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser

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

            [void][IO.Directory]::CreateDirectory($directory)
            $temporary = Join-Path $directory ([IO.Path]::GetRandomFileName())
            $file = [IO.File]::Open($temporary, 'CreateNew', 'Write', 'None')
            try {
                try { $file.Write($encrypted, 0, $encrypted.Length) }
                finally { $file.Dispose() }
                if ([IO.File]::Exists($path)) {
                    [IO.File]::Replace($temporary, $path, [Management.Automation.Language.NullString]::Value)
                } else {
                    [IO.File]::Move($temporary, $path)
                }
            } finally {
                [IO.File]::Delete($temporary)
            }
            if ($Provider -eq 'soniox') { [Console]::Write($value.Substring(0, [Math]::Min(11, $value.Length - 1)) + ([string][char]0x2022) * 4) }
            else { [Console]::Write('true') }
        }
        'remove' {
            if ([IO.File]::Exists($path)) { [IO.File]::Delete($path) }
        }
        { $_ -in 'read', 'label', 'temporary' } {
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
