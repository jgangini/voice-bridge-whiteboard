function Get-BridgeNativeSettingsDirectory([string]$LocalAppData = $env:LOCALAPPDATA) {
    if ([string]::IsNullOrWhiteSpace($LocalAppData) -or ![IO.Path]::IsPathRooted($LocalAppData)) {
        throw 'Could not find the Windows local app data folder.'
    }
    Join-Path $LocalAppData 'CodexVoiceBridge/native-settings'
}

function Initialize-BridgeNativeSettings([string]$InstallRoot, [string]$LocalAppData) {
    $destination = Get-BridgeNativeSettingsDirectory $LocalAppData
    $legacy = Join-Path $InstallRoot '.secrets'
    foreach ($directory in @($destination, $legacy)) {
        $item = Get-Item -LiteralPath $directory -ErrorAction SilentlyContinue
        if ($item -and (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
            throw 'Voice Bridge settings must be in a regular local directory.'
        }
    }
    if ([IO.Directory]::Exists($destination)) { return }
    if ([IO.Directory]::Exists($legacy)) {
        [void][IO.Directory]::CreateDirectory((Split-Path -Parent $destination))
        [IO.Directory]::Move($legacy, $destination)
    } else {
        [void][IO.Directory]::CreateDirectory($destination)
    }
}
