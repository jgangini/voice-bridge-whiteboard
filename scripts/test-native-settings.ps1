$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'native-settings.ps1')

$fixture = Join-Path ([IO.Path]::GetTempPath()) ('voice-bridge-settings-' + [guid]::NewGuid().ToString('N'))
$previousLocal = $env:LOCALAPPDATA
$previousProject = $env:SONIOX_BRIDGE_ROOT
try {
    $env:LOCALAPPDATA = Join-Path $fixture 'user'
    $env:SONIOX_BRIDGE_ROOT = $null
    $install = Join-Path $env:LOCALAPPDATA 'Programs/SonioxVoiceBridge'
    $legacy = Join-Path $install '.secrets'
    [void][IO.Directory]::CreateDirectory($legacy)
    [IO.File]::WriteAllText((Join-Path $legacy 'soniox.key'), 'test-native-project-key')
    [IO.File]::WriteAllText((Join-Path $legacy 'languages.json'), '{}')

    Initialize-BridgeNativeSettings $install $env:LOCALAPPDATA
    $native = Get-BridgeNativeSettingsDirectory
    $key = Join-Path $native 'soniox.key'
    if ([IO.File]::ReadAllText($key) -cne 'test-native-project-key' -or ![IO.File]::Exists((Join-Path $native 'languages.json'))) {
        throw 'The native settings were not migrated.'
    }
    if ([IO.Directory]::Exists($legacy)) { throw 'The native settings stayed in the install folder.' }

    $development = Join-Path $fixture 'development'
    $developmentScripts = Join-Path $development 'scripts'
    $developmentSecrets = Join-Path $development '.secrets'
    [void][IO.Directory]::CreateDirectory($developmentScripts)
    [void][IO.Directory]::CreateDirectory($developmentSecrets)
    foreach ($script in 'native-settings.ps1', 'preview-project-key.ps1', 'set-key.ps1') {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $script) -Destination $developmentScripts
    }
    [IO.File]::WriteAllText((Join-Path $developmentSecrets 'soniox.key'), 'dock-fixture-project-key')
    $preview = Join-Path $developmentScripts 'preview-project-key.ps1'
    $shell = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
    $mask = [string][char]0x2022 * 4

    $label = & $shell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $preview -Action project_key
    if ($LASTEXITCODE -or $label -cne ('test' + $mask)) { throw 'Browser did not use the migrated Windows key.' }
    'next-fixture-key' | & $shell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $preview -Action save_project_key | Out-Null
    if ($LASTEXITCODE -or [IO.File]::ReadAllText($key) -cne 'next-fixture-key') { throw 'Browser did not update the native key.' }

    [void][IO.Directory]::CreateDirectory($legacy)
    [IO.File]::WriteAllText((Join-Path $legacy 'soniox.key'), 'old-key-should-stay-unused')
    Initialize-BridgeNativeSettings $install $env:LOCALAPPDATA
    if ([IO.File]::ReadAllText($key) -cne 'next-fixture-key') { throw 'An upgrade overwrote the current native key.' }

    & $shell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $preview -Action remove_project_key
    Initialize-BridgeNativeSettings $install $env:LOCALAPPDATA
    $label = & $shell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $preview -Action project_key
    if ($LASTEXITCODE -or [IO.File]::Exists($key) -or $label) { throw 'The removed key reappeared.' }

    $env:SONIOX_BRIDGE_ROOT = $development
    $label = & $shell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $preview -Action project_key
    if ($LASTEXITCODE -or $label -cne ('dock' + $mask)) { throw 'The explicit project did not keep its key.' }
    Write-Host 'Native migration, upgrade, rotation, removal and explicit project settings passed.'
} finally {
    $env:LOCALAPPDATA = $previousLocal
    $env:SONIOX_BRIDGE_ROOT = $previousProject
    if (Test-Path -LiteralPath $fixture) {
        $directory = Get-Item -LiteralPath $fixture
        if ($directory.Parent.FullName -eq (Get-Item -LiteralPath ([IO.Path]::GetTempPath())).FullName) {
            Remove-Item -LiteralPath $directory.FullName -Recurse -Force
        }
    }
}
