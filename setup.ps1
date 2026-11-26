[CmdletBinding()]
param(
    [string]$CablePack,
    [string]$DockerProject,
    [switch]$OutgoingOnly,
    [switch]$CheckOnly,
    [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'scripts/setup-cables.ps1')
. (Join-Path $PSScriptRoot 'scripts/setup-obs.ps1')
. (Join-Path $PSScriptRoot 'scripts/native-settings.ps1')

function Select-CablePack {
    Write-Host 'Select your licensed VB-CABLE A+B Windows download in the file picker.'
    Write-Host 'Get the licensed package from https://vb-audio.com/Cable/VirtualCables.htm'
    Add-Type -AssemblyName System.Windows.Forms
    $picker = [Windows.Forms.OpenFileDialog]::new()
    try {
        $picker.Title = 'Select your VB-CABLE A+B download'
        $picker.Filter = 'VB-CABLE A+B (*.zip;VBCable_AB_PackSetup.exe)|*.zip;VBCable_AB_PackSetup.exe'
        $picker.CheckFileExists = $true
        if ($picker.ShowDialog() -eq [Windows.Forms.DialogResult]::OK) { return $picker.FileName }
        throw 'No cable installer was selected. Run Setup again when you have the A+B package.'
    } finally { $picker.Dispose() }
}

function Remove-SetupDirectory([string]$Path, [string]$Programs) {
    if (![IO.Directory]::Exists($Path)) { return }
    $item = Get-Item -LiteralPath $Path
    $parent = (Get-Item -LiteralPath $Programs).FullName
    if ($item.Parent.FullName -ne $parent -or $item.Name -notmatch '^SonioxVoiceBridge-(stage|previous)-[0-9a-f]{32}$' -or
        ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Refusing to remove a directory outside the installation staging area.'
    }
    [IO.Directory]::Delete($item.FullName, $true)
}

function Install-BridgeApp([string]$PackageRoot, [string]$Destination, [string]$DockerRoot) {
    $programs = Split-Path -Parent $Destination
    $staging = Join-Path $programs ('SonioxVoiceBridge-stage-' + [guid]::NewGuid().ToString('N'))
    $previous = Join-Path $programs ('SonioxVoiceBridge-previous-' + [guid]::NewGuid().ToString('N'))
    $saved = $false
    $movedSecrets = $false
    try {
        [void][IO.Directory]::CreateDirectory($staging)
        foreach ($entry in @('bin', 'scripts', 'licenses', 'README.md')) {
            Copy-Item -LiteralPath (Join-Path $PackageRoot $entry) -Destination $staging -Recurse
        }
        foreach ($entry in @('LICENSE', 'docs')) {
            $source = Join-Path $PackageRoot $entry
            if (Test-Path -LiteralPath $source) {
                Copy-Item -LiteralPath $source -Destination $staging -Recurse
            }
        }
        if ($DockerRoot) {
            [IO.File]::WriteAllText((Join-Path $staging 'DockerProject.txt'), $DockerRoot, [Text.UTF8Encoding]::new($false))
        }
        if ([IO.Directory]::Exists($Destination)) {
            [IO.Directory]::Move($Destination, $previous)
            $saved = $true
            $oldSecrets = Join-Path $previous '.secrets'
            if ([IO.Directory]::Exists($oldSecrets)) {
                [IO.Directory]::Move($oldSecrets, (Join-Path $staging '.secrets'))
                $movedSecrets = $true
            }
        }
        [IO.Directory]::Move($staging, $Destination)
        $movedSecrets = $false
    } catch {
        if ($movedSecrets) {
            [IO.Directory]::Move((Join-Path $staging '.secrets'), (Join-Path $previous '.secrets'))
            $movedSecrets = $false
        }
        if ($saved) { [IO.Directory]::Move($previous, $Destination) }
        throw
    } finally {
        if (!$movedSecrets) { Remove-SetupDirectory $staging $programs }
    }
    if ($saved) {
        $extra = @(Get-ChildItem -LiteralPath $previous -Force | Where-Object { $_.Name -notin @('bin','scripts','licenses','README.md','DockerProject.txt','LICENSE','docs') })
        if ($extra.Count) { Write-Host "Additional files from the previous install are in $previous" }
        else { Remove-SetupDirectory $previous $programs }
    }
}

try {
    if ([Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
        throw 'This Voice Bridge package is for Windows x64.'
    }
    foreach ($entry in @('bin/soniox-desktop.exe', 'bin/soniox-voice-bridge-ui.exe', 'bin/soniox-bridge.exe', 'bin/zoom-host-bridge.exe', 'scripts/set-key.ps1', 'scripts/start-audio.ps1', 'licenses', 'README.md')) {
        if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot $entry))) {
            throw 'Extract the complete Soniox Voice Bridge setup ZIP before running setup.cmd.'
        }
    }
    $audioHost = Join-Path $PSScriptRoot 'bin/zoom-host-bridge.exe'
    $inventory = Get-BridgeAudioInventory -HostExecutable $audioHost
    $pairs = @(Get-BridgeCablePairs -Inventory $inventory)
    $requiredPairs = if ($OutgoingOnly) { 1 } else { 2 }
    if ($CheckOnly) {
        Write-Host "Package ready. Independent cable pairs detected: $($pairs.Count) / $requiredPairs."
        foreach ($pair in $pairs) { Write-Host "$($pair.Id): $($pair.Playback.name) -> $($pair.Recording.name)" }
        $camera = if (Test-BridgeObsCamera) { 'registered' } else { 'not registered' }
        Write-Host "OBS Virtual Camera: $camera."
        exit 0
    }

    $local = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
    if (!$local -or ![IO.Path]::IsPathRooted($local)) { throw 'Could not locate Local AppData.' }
    $destination = [IO.Path]::GetFullPath((Join-Path $local 'Programs/SonioxVoiceBridge'))
    if ((Get-Item -LiteralPath $destination -ErrorAction SilentlyContinue).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'The install folder must be a regular local directory.'
    }
    $previousProfile = Join-Path $destination 'DockerProject.txt'
    if (!$PSBoundParameters.ContainsKey('DockerProject') -and [IO.File]::Exists($previousProfile)) {
        $DockerProject = [IO.File]::ReadAllText($previousProfile).Trim()
    }
    if ($DockerProject) {
        $DockerProject = (Get-Item -LiteralPath $DockerProject).FullName
        foreach ($entry in @('compose.yaml','scripts/set-key.ps1','scripts/start-audio.ps1')) {
            if (!(Test-Path -LiteralPath (Join-Path $DockerProject $entry) -PathType Leaf)) {
                throw 'Select an existing Voice Bridge Docker project folder.'
            }
        }
    }

    if ([IO.Directory]::Exists($destination) -and ![IO.File]::Exists((Join-Path $destination 'bin/soniox-desktop.exe'))) {
        throw 'The installation path is already occupied by a different folder.'
    }
    $running = Get-Process -Name @('soniox-desktop','soniox-voice-bridge-ui','soniox-bridge','zoom-host-bridge') -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -and $_.Path.StartsWith($destination + '\', [StringComparison]::OrdinalIgnoreCase) }
    if ($running) { throw 'Close the installed Voice Bridge app before running setup again.' }
    $created = $false
    $mutex = [Threading.Mutex]::new($false, 'Local\SonioxVoiceBridgeSetup', [ref]$created)
    if (!$created) { throw 'Another Voice Bridge setup is already running.' }

    $installedDrivers = $false
    if ($pairs.Count -lt $requiredPairs) {
        if (!$CablePack) {
            $localPack = Join-Path $PSScriptRoot 'VBCABLE_A_B_Driver_Pack45.zip'
            $CablePack = if ([IO.File]::Exists($localPack)) { $localPack } else { Select-CablePack }
        }
        $installedDrivers = Install-BridgeCableDrivers -HostExecutable $audioHost -CablePack $CablePack
        if (!$installedDrivers) { throw 'The required independent audio cables are unavailable.' }
    }

    Initialize-BridgeObsCamera
    Write-Host 'OBS Virtual Camera is registered.'

    Install-BridgeApp $PSScriptRoot $destination $DockerProject
    if (!$DockerProject) { Initialize-BridgeNativeSettings $destination $local }
    $app = Join-Path $destination 'bin/soniox-desktop.exe'
    $startMenu = [Environment]::GetFolderPath([Environment+SpecialFolder]::Programs)
    $shell = New-Object -ComObject WScript.Shell
    $link = $shell.CreateShortcut((Join-Path $startMenu 'Soniox Voice Bridge.lnk'))
    $link.TargetPath = $app
    $link.WorkingDirectory = $destination
    $link.Save()
    $whiteboard = $shell.CreateShortcut((Join-Path $startMenu 'Soniox Voice Bridge Whiteboard.lnk'))
    $whiteboard.TargetPath = Join-Path $destination 'bin/soniox-voice-bridge-ui.exe'
    $whiteboard.WorkingDirectory = $destination
    $whiteboard.Save()
    Write-Host 'Soniox Voice Bridge is installed. Open it from the Windows Start menu.'
    if ($installedDrivers) {
        Write-Host 'Restart Windows, then open Soniox Voice Bridge and choose the devices shown in its Zoom tab.'
    } elseif (!$NoLaunch) {
        Start-Process -FilePath $app -WorkingDirectory $destination
    }
} catch {
    Write-Error -Message $_.Exception.Message -ErrorAction Continue
    exit 1
} finally {
    if ($mutex) { $mutex.Dispose() }
}
