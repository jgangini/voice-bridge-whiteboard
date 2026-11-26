$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'setup-cables.ps1')

function Assert-CableTest($Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

function Assert-CableFailure([scriptblock]$Action, [string]$Message) {
    try { & $Action } catch {
        if ($_.Exception.Message -like "*$Message*") { return }
        throw
    }
    throw "Expected a failure containing '$Message'."
}

function New-TestDevice([string]$Name) {
    [pscustomobject]@{ name = $Name; sample_rate = 48000 }
}

$baseInventory = [pscustomobject]@{
    inputs = @(New-TestDevice 'CABLE Output (VB-Audio Virtual Cable)')
    outputs = @(
        New-TestDevice 'CABLE In 16ch (VB-Audio Virtual Cable)'
        New-TestDevice 'CABLE Input (VB-Audio Virtual Cable)'
    )
}
$pairs = @(Get-BridgeCablePairs -Inventory $baseInventory)
Assert-CableTest ($pairs.Count -eq 1 -and $pairs[0].Id -eq 'CABLE') 'The 16-channel endpoint was counted as another cable.'
Assert-CableTest ($pairs[0].Playback.name -like 'CABLE Input*') 'The primary playback endpoint was not selected.'

$duplexInventory = [pscustomobject]@{
    inputs = $baseInventory.inputs + @(New-TestDevice 'CABLE-A Output (VB-Audio Cable A)')
    outputs = $baseInventory.outputs + @(New-TestDevice 'CABLE-A Input (VB-Audio Cable A)')
}
$pairs = @(Get-BridgeCablePairs -Inventory $duplexInventory)
Assert-CableTest (($pairs.Id -join ',') -eq 'CABLE,CABLE-A') 'A separate A cable was not detected.'

$partialInventory = [pscustomobject]@{
    inputs = $baseInventory.inputs
    outputs = $duplexInventory.outputs
}
Assert-CableTest (@(Get-BridgeCablePairs -Inventory $partialInventory).Count -eq 1) 'An unpaired A endpoint was counted as usable.'

Add-Type -AssemblyName System.IO.Compression.FileSystem
function Write-CableFixture([string]$Path, [string[]]$Entries) {
    $archive = [IO.Compression.ZipFile]::Open($Path, 'Create')
    try {
        foreach ($entry in $Entries) {
            $writer = [IO.StreamWriter]::new($archive.CreateEntry($entry).Open())
            try { $writer.Write("test payload for $entry") } finally { $writer.Dispose() }
        }
    } finally {
        $archive.Dispose()
    }
}

$directory = Join-Path ([IO.Path]::GetTempPath()) ('SonioxCableTest-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($directory)
$installerName = 'VBCable_AB_PackSetup.exe'
$installer = Join-Path $directory $installerName
$fixture = Join-Path $directory 'vendor.zip'
$invalid = Join-Path $directory 'invalid.zip'
$duplicates = Join-Path $directory 'duplicate.zip'
try {
    Write-CableFixture $fixture @("Vendor/$installerName", 'Vendor/ignored.dll')
    $staged = Copy-BridgeCableInstaller -CablePack $fixture -Destination $directory
    Assert-CableTest ($staged -eq $installer -and [IO.File]::Exists($installer)) 'Installer staging used an unexpected path.'
    Assert-CableTest (-not [IO.File]::Exists((Join-Path $directory 'ignored.dll'))) 'Installer staging wrote an adjacent DLL.'
    Assert-CableFailure { Confirm-BridgeCablePublisher $installer } 'could not verify the installer signature'

    Write-CableFixture $invalid "../$installerName"
    Assert-CableFailure { Copy-BridgeCableInstaller -CablePack $invalid -Destination $directory } 'invalid installer entry'
    Write-CableFixture $duplicates @("one/$installerName", "two/$installerName")
    Assert-CableFailure { Copy-BridgeCableInstaller -CablePack $duplicates -Destination $directory } 'must contain one'

    function Get-BridgeAudioInventory { return $script:fixtureInventory }
    function Start-Process { throw 'The test must never start a process.' }
    $script:fixtureInventory = $duplexInventory
    $attempted = Install-BridgeCableDrivers -HostExecutable 'unused.exe' -CablePack 'missing.zip'
    Assert-CableTest ($attempted -eq $false) 'Setup tried to reinstall an available pair.'
    $script:fixtureInventory = $baseInventory
    $attempted = Install-BridgeCableDrivers -HostExecutable 'unused.exe'
    Assert-CableTest ($attempted -eq $false) 'Setup tried to install from an unspecified package.'
    Assert-CableFailure { Install-BridgeCableDrivers -HostExecutable 'unused.exe' -CablePack $fixture } 'could not verify the installer signature'
    $script:fixtureInventory = $partialInventory
    Assert-CableFailure { Install-BridgeCableDrivers -HostExecutable 'unused.exe' -CablePack $fixture } 'already lists part'
} finally {
    foreach ($file in @($installer, $fixture, $invalid, $duplicates)) { [IO.File]::Delete($file) }
    [IO.Directory]::Delete($directory, $false)
}

Write-Host 'Cable setup regression checks passed.'
