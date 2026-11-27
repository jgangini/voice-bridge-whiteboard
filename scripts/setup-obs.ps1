function Get-ObsRegistryValue([Microsoft.Win32.RegistryView]$View, [string]$Subkey, [string]$Name) {
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, $View)
    try {
        $key = $base.OpenSubKey($Subkey)
        if ($key) {
            try { return $key.GetValue($Name) }
            finally { $key.Dispose() }
        }
    } finally { $base.Dispose() }
}

function Test-BridgeObsCamera {
    $camera = '{A3FCE0F5-3493-419F-958A-ABA1250EC20B}'
    $category = '{860BB310-5D01-11D0-BD3B-00A0C911CE86}'
    $classes = 'SOFTWARE\Classes\CLSID'
    foreach ($view in 'Registry64', 'Registry32') {
        $name = Get-ObsRegistryValue $view "$classes\$category\Instance\$camera" 'FriendlyName'
        $server = Get-ObsRegistryValue $view "$classes\$camera\InprocServer32" ''
        if ($name -ne 'OBS Virtual Camera' -or ![IO.File]::Exists($server)) { return $false }
    }
    return $true
}

function Install-ObsStudioPackage {
    $package = Get-AppxPackage -Name Microsoft.DesktopAppInstaller | Select-Object -First 1
    if (!$package) { throw 'Install or update Microsoft App Installer (WinGet) before running Voice Bridge Setup.' }
    $winget = Join-Path $package.InstallLocation 'winget.exe'
    if (![IO.File]::Exists($winget)) { throw 'WinGet is unavailable. Update Microsoft App Installer and run Setup again.' }

    Write-Host 'Installing OBS Studio and its virtual camera. Approve the Windows administrator prompt if shown.'
    & $winget install --id OBSProject.OBSStudio --exact --source winget --scope machine --architecture x64 --installer-type nullsoft --silent --disable-interactivity --force | Out-Host
    if ($LASTEXITCODE) { throw "OBS Studio installation failed (WinGet exit code $LASTEXITCODE). Run Setup again after resolving the WinGet error." }
}

function Initialize-BridgeObsCamera {
    if (Test-BridgeObsCamera) { return }
    Install-ObsStudioPackage
    if (!(Test-BridgeObsCamera)) {
        throw 'OBS Studio completed but Windows did not register OBS Virtual Camera. See https://obsproject.com/kb/virtual-camera-troubleshooting'
    }
}

if ($MyInvocation.InvocationName -ne '.') { Initialize-BridgeObsCamera }
