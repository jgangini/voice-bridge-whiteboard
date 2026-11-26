[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('label', 'save', 'remove', 'read')][string]$Action)

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

try {
    if (![IO.Path]::IsPathRooted($env:LOCALAPPDATA)) { exit 1 }
    $directory = Join-Path $env:LOCALAPPDATA 'CodexVoiceBridge'
    $path = Join-Path $directory 'openai.dpapi'
    Add-Type -AssemblyName System.Security
    $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser

    switch ($Action) {
        'save' {
            $reader = [Console]::In
            $buffer = [char[]]::new(4097)
            $count = $reader.ReadBlock($buffer, 0, $buffer.Length)
            $value = [string]::new($buffer, 0, $count).Trim()
            if ($count -gt 4096 -or $value -cnotmatch '\Ask-[A-Za-z0-9_-]{12,4093}\z') { exit 2 }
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
                    [IO.File]::Replace($temporary, $path, $null)
                } else {
                    [IO.File]::Move($temporary, $path)
                }
            } finally {
                [IO.File]::Delete($temporary)
            }
            [Console]::Write('true')
        }
        'remove' {
            [IO.File]::Delete($path)
        }
        { $_ -in 'read', 'label' } {
            try { $file = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite,Delete') }
            catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] {
                if ($Action -eq 'label') { exit 0 }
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
                if ($value -cnotmatch '\Ask-[A-Za-z0-9_-]{12,4093}\z') { exit 1 }
                if ($Action -eq 'label') {
                    [Console]::Write($value.Substring(0, 11) + ([string][char]0x2022) * 4)
                } else {
                    [Console]::Write($value)
                }
            } finally { [Array]::Clear($bytes, 0, $bytes.Length) }
        }
    }
} catch { exit 1 }
