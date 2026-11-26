function Get-BridgeAudioInventory {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$HostExecutable)

    $hostPath = (Get-Item -LiteralPath $HostExecutable -ErrorAction Stop).FullName
    $encoding = [Console]::OutputEncoding
    try {
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        $json = & $hostPath --list-devices
        if ($LASTEXITCODE -ne 0) { throw 'The audio host could not list Windows devices.' }
        $inventory = ($json -join "`n") | ConvertFrom-Json -ErrorAction Stop
    } finally {
        [Console]::OutputEncoding = $encoding
    }
    if ($null -eq $inventory -or $null -eq $inventory.PSObject.Properties['inputs'] -or
        $null -eq $inventory.PSObject.Properties['outputs']) {
        throw 'The audio host returned an invalid device inventory.'
    }
    return $inventory
}

function Get-BridgeCablePairs {
    [CmdletBinding()]
    param([Parameter(Mandatory)][object]$Inventory)

    foreach ($id in @('CABLE', 'CABLE-A', 'CABLE-B', 'CABLE-C', 'CABLE-D')) {
        $escaped = [regex]::Escape($id)
        $playback = @($Inventory.outputs | Where-Object { $_.name -match "^$escaped\s+Input(?:\s+\(|$)" })
        $recording = @($Inventory.inputs | Where-Object { $_.name -match "^$escaped\s+Output(?:\s+\(|$)" })
        if ($playback.Count -eq 1 -and $recording.Count -eq 1) {
            [pscustomobject]@{ Id = $id; Playback = $playback[0]; Recording = $recording[0] }
        }
    }
}

function Copy-BridgeCableInstaller {
    param([string]$CablePack, [string]$Destination)

    $installerName = 'VBCable_AB_PackSetup.exe'
    $package = Get-Item -LiteralPath $CablePack -ErrorAction Stop
    if ($package.PSIsContainer -or $package.Length -le 0 -or $package.Length -gt 64MB) {
        throw 'Choose the original Windows VB-CABLE A+B download.'
    }
    $installer = Join-Path $Destination $installerName
    if ($package.Name -ieq $installerName) {
        [IO.File]::Copy($package.FullName, $installer, $false)
        return $installer
    }
    if ($package.Extension -ine '.zip') {
        throw "Choose the original Windows VB-CABLE A+B ZIP or $installerName."
    }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($package.FullName)
    try {
        $entries = @($archive.Entries | Where-Object { $_.Name -ieq $installerName })
        if ($entries.Count -ne 1) {
            throw "The Windows VB-CABLE A+B ZIP must contain one $installerName. For older nested archives, use the vendor's installation instructions."
        }
        $entry = $entries[0]
        $pathParts = ($entry.FullName -replace '\\', '/') -split '/'
        if ($entry.Length -le 0 -or $entry.Length -gt 64MB -or
            ($pathParts | Where-Object { $_ -in @('', '.', '..') -or $_ -match '[:\p{C}]' })) {
            throw 'The VB-CABLE A+B ZIP contains an invalid installer entry.'
        }
        # Stage the self-contained A+B executable in isolation.
        $contents = $entry.Open()
        try {
            $destinationFile = [IO.File]::Open($installer, 'CreateNew', 'Write', 'None')
            try {
                $buffer = [byte[]]::new(64KB)
                $bytesWritten = 0L
                while (($count = $contents.Read($buffer, 0, $buffer.Length)) -gt 0) {
                    $bytesWritten += $count
                    if ($bytesWritten -gt $entry.Length) { throw 'The VB-CABLE A+B ZIP has an invalid entry length.' }
                    $destinationFile.Write($buffer, 0, $count)
                }
                if ($bytesWritten -ne $entry.Length) { throw 'The VB-CABLE A+B ZIP entry is incomplete.' }
            } finally {
                $destinationFile.Dispose()
            }
        } finally {
            $contents.Dispose()
        }
        return $installer
    } finally {
        $archive.Dispose()
    }
}

function Confirm-BridgeCablePublisher {
    param([string]$Installer)

    $signature = Get-AuthenticodeSignature -LiteralPath $Installer -ErrorAction Stop
    if ($signature.Status -eq 'Valid' -and $null -ne $signature.SignerCertificate) {
        $publisher = $signature.SignerCertificate.GetNameInfo('SimpleName', $false)
        if ($publisher -in @('BUREL VINCENT', 'VINCENT BUREL', 'VB-AUDIO SOFTWARE')) { return }
    }
    throw 'Windows could not verify the installer signature as VB-Audio. Download a fresh copy from your VB-Audio account.'
}

function Install-BridgeCableDrivers {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$HostExecutable,
        [string]$CablePack
    )

    $inventory = Get-BridgeAudioInventory -HostExecutable $HostExecutable
    if (@(Get-BridgeCablePairs -Inventory $inventory).Count -ge 2) {
        Write-Host 'Two independent VB-CABLE pairs are already available.'
        return $false
    }
    if (-not $CablePack) { return $false }
    if (@($inventory.inputs + $inventory.outputs | Where-Object { $_.name -match '^CABLE-[AB]\s' }).Count) {
        throw 'Windows already lists part of VB-CABLE A+B. Restart Windows or repair the existing A+B installation before running setup again.'
    }

    $directory = Join-Path ([IO.Path]::GetTempPath()) ('SonioxCableSetup-' + [guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($directory)
    $installer = Join-Path $directory 'VBCable_AB_PackSetup.exe'
    try {
        $installer = Copy-BridgeCableInstaller -CablePack $CablePack -Destination $directory
        $locked = [IO.File]::Open($installer, 'Open', 'Read', 'Read')
        try {
            Confirm-BridgeCablePublisher $installer
            Write-Host 'Complete the VB-Audio A+B installer and approve the Windows administrator prompt.'
            $process = Start-Process -FilePath $installer -WorkingDirectory $directory -Verb RunAs -Wait -PassThru -ErrorAction Stop
            if ($process.ExitCode -notin @(0, 3010)) {
                throw "VB-Audio setup ended with exit code $($process.ExitCode)."
            }
        } finally {
            $locked.Dispose()
        }
        Write-Host 'Restart Windows before using the new VB-CABLE devices.'
        return $true
    } finally {
        [IO.File]::Delete($installer)
        try { [IO.Directory]::Delete($directory, $false) } catch [IO.IOException] { }
    }
}
