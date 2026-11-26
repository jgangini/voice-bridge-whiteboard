[CmdletBinding()]
param([switch]$FromStdin, [switch]$BalanceKey, [switch]$NativeSettings)

$ErrorActionPreference = 'Stop'
function Protect-KeyFile([string]$Path) {
    $acl = [Security.AccessControl.FileSecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    $currentUser = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
    foreach ($principal in @($currentUser, $system)) {
        $acl.SetAccessRule([Security.AccessControl.FileSystemAccessRule]::new($principal, 'FullControl', 'Allow'))
    }
    $file = [IO.FileInfo]::new($Path)
    if ($PSVersionTable.PSEdition -eq 'Core') {
        [IO.FileSystemAclExtensions]::SetAccessControl($file, $acl)
    } else {
        $file.SetAccessControl($acl)
    }
}

if ($BalanceKey) {
    if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA) -or -not [IO.Path]::IsPathRooted($env:LOCALAPPDATA)) {
        throw 'Could not find the Windows local app data folder.'
    }
    $directory = [IO.Directory]::CreateDirectory((Join-Path $env:LOCALAPPDATA 'CodexVoiceBridge'))
    $destination = Join-Path $directory.FullName 'soniox-balance.key'
    $prompt = 'Paste your Soniox organization Balance API key (hidden input)'
} else {
    $profilePath = Join-Path (Split-Path $PSScriptRoot -Parent) '.secrets'
    if ($NativeSettings) {
        . (Join-Path $PSScriptRoot 'native-settings.ps1')
        $profilePath = Get-BridgeNativeSettingsDirectory
    }
    $directory = [IO.Directory]::CreateDirectory($profilePath)
    $destination = Join-Path $directory.FullName 'soniox.key'
    $prompt = 'Paste your Soniox API key (hidden input)'
}
$secret = $null
$temporary = Join-Path $directory.FullName ([IO.Path]::GetRandomFileName())
try {
    if ($FromStdin) {
        if (-not [Console]::IsInputRedirected) { throw 'The app must send the key through a private pipe.' }
        [Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
        $value = [Console]::In.ReadToEnd().Trim()
    } else {
        $secret = Read-Host $prompt -AsSecureString
        $value = [Net.NetworkCredential]::new('', $secret).Password.Trim()
    }
    if (-not $value -or $value -match '[\s\p{C}]') {
        throw 'Enter a single-line API key without spaces.'
    }
    if ($BalanceKey -and ($value.Length -gt 4096 -or $value -match '[^!-~]')) {
        throw 'Enter a valid organization Balance API key.'
    }
    [IO.File]::Open($temporary, 'CreateNew', 'Write', 'None').Dispose()
    Protect-KeyFile $temporary
    [IO.File]::WriteAllText($temporary, $value, [Text.UTF8Encoding]::new($false))
    if ([IO.File]::Exists($destination)) {
        # ReplaceFile preserves the destination ACL, including on key rotation.
        Protect-KeyFile $destination
        [IO.File]::Replace($temporary, $destination, [Management.Automation.Language.NullString]::Value)
    } else {
        [IO.File]::Move($temporary, $destination)
    }
    if ($BalanceKey) {
        Write-Host 'Balance key saved for the Windows app.'
    } else {
        Write-Host 'Key saved. The engine will use it for the next audio session.'
    }
} finally {
    $value = $null
    if ($secret) { $secret.Dispose() }
    if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
}
