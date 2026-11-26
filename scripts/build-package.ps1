[CmdletBinding()]
param([string]$AudioHostProject = (Join-Path $PSScriptRoot '../../codex-zoom/apps/host-bridge'))

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$target = 'x86_64-pc-windows-msvc'
$build = Join-Path $root 'target/package-build'
$dist = Join-Path $root 'target/distribution'
$stage = Join-Path $dist ('stage-' + [guid]::NewGuid().ToString('N'))
$archive = Join-Path $dist 'SonioxVoiceBridge-Windows-x64.zip'

function Build-BridgeComponent([string]$Manifest, [string]$BuildDirectory, [string]$Binary, [string]$Features) {
    $buildArgs = @('build', '--manifest-path', $Manifest, '--locked', '--release', '--target-dir', $BuildDirectory)
    if ($Features) { $buildArgs += @('--features', $Features) }
    & cargo @buildArgs | Out-Host
    if ($LASTEXITCODE) { throw "Failed to build $Binary." }
    return (Join-Path $BuildDirectory "release/$Binary.exe")
}

function Copy-DependencyNotices([string[]]$Manifests, [string]$Destination) {
    [void][IO.Directory]::CreateDirectory($Destination)
    $notices = [ordered]@{}
    foreach ($manifest in $Manifests) {
        $raw = & cargo metadata --locked --offline --format-version 1 --filter-platform $target --manifest-path $manifest
        if ($LASTEXITCODE) { throw 'Failed to inventory bundled dependencies.' }
        $metadata = ($raw -join "`n") | ConvertFrom-Json
        foreach ($package in $metadata.packages | Where-Object { $_.source }) {
            $id = "$($package.name)-$($package.version)"
            if ($notices.Contains($id)) { continue }
            $packageRoot = Split-Path $package.manifest_path -Parent
            $files = @(Get-ChildItem -LiteralPath $packageRoot -File |
                Where-Object { $_.Name -match '^(licen[cs]e|copying|notice)([._-]|$)' })
            if ($package.license_file) {
                $file = Get-Item -LiteralPath (Join-Path $packageRoot $package.license_file)
                if ($file.FullName -notin $files.FullName) { $files += $file }
            }
            if ($files.Count) {
                $folder = Join-Path $Destination $id
                [void][IO.Directory]::CreateDirectory($folder)
                foreach ($file in $files) { Copy-Item -LiteralPath $file.FullName -Destination $folder }
            }
            $notices[$id] = if ($package.license) { $package.license } else { $package.license_file }
        }
    }
    $notices.Keys | Sort-Object | ForEach-Object { "$_ $($notices[$_])" } |
        Set-Content -LiteralPath (Join-Path $Destination 'dependencies.txt') -Encoding UTF8
    Copy-Item -LiteralPath (Join-Path $root 'desktop/assets/licenses/lucide-LICENSE.txt') -Destination $Destination
    Copy-Item -LiteralPath (Join-Path $root 'desktop/assets/licenses/transitions-dev-LICENSE.txt') -Destination $Destination
}

function Copy-UiNotices([string]$Ui, [string]$Destination) {
    Push-Location $Ui
    try {
        $dependencies = & npm.cmd ls --omit=dev --all --parseable
        if ($LASTEXITCODE) { throw 'Failed to inventory bundled UI dependencies. Run npm ci in desktop/ui.' }
    } finally { Pop-Location }

    foreach ($dependency in ($dependencies | Select-Object -Skip 1)) {
        $files = @(Get-ChildItem -LiteralPath $dependency -File |
            Where-Object { $_.Name -match '^(licen[cs]e|copying|notice)([._-]|$)' })
        if (!$files.Count) { continue }
        $metadata = Get-Content -LiteralPath (Join-Path $dependency 'package.json') -Raw | ConvertFrom-Json
        $name = "$($metadata.name)-$($metadata.version)" -replace '[^a-zA-Z0-9._-]', '_'
        $folder = Join-Path $Destination "npm/$name"
        [void][IO.Directory]::CreateDirectory($folder)
        $files | Copy-Item -Destination $folder
    }
    Copy-Item -LiteralPath (Join-Path $Ui 'public/hands/hand-license.txt') -Destination $Destination
    Copy-Item -LiteralPath (Join-Path $Ui 'public/board-icons/catalog/licenses') -Destination (Join-Path $Destination 'board-icons') -Recurse
}

$ui = Join-Path $root 'desktop/ui'
$uiManifest = Join-Path $ui 'src-tauri/Cargo.toml'
$manifests = @((Join-Path $root 'Cargo.toml'), (Join-Path $root 'desktop/Cargo.toml'), (Join-Path $AudioHostProject 'Cargo.toml'))
$compiler = & rustc -vV
if ($LASTEXITCODE -or "host: $target" -notin $compiler) {
    throw 'Build this package with an x86_64-pc-windows-msvc Rust toolchain.'
}
foreach ($manifest in ($manifests + $uiManifest)) {
    if (!(Test-Path -LiteralPath $manifest -PathType Leaf)) { throw "Cargo manifest not found: $manifest" }
}

try {
    $bin = Join-Path $stage 'bin'
    $scripts = Join-Path $stage 'scripts'
    [void][IO.Directory]::CreateDirectory($bin)
    [void][IO.Directory]::CreateDirectory($scripts)
    $components = @('soniox-bridge', 'soniox-desktop', 'zoom-host-bridge')
    $directories = @((Join-Path $root 'target'), (Join-Path $build 'soniox-desktop'), (Join-Path $root 'target/package-host'))
    for ($i = 0; $i -lt $components.Count; $i++) {
        $binary = Build-BridgeComponent $manifests[$i] $directories[$i] $components[$i]
        Copy-Item -LiteralPath $binary -Destination $bin
    }
    Push-Location $ui
    try {
        & npm.cmd run build | Out-Host
        if ($LASTEXITCODE) { throw 'Failed to build Whiteboard. Run npm ci in desktop/ui.' }
    } finally { Pop-Location }
    $whiteboard = Build-BridgeComponent $uiManifest (Join-Path $build 'whiteboard') 'soniox-voice-bridge-ui' 'tauri/custom-protocol'
    Copy-Item -LiteralPath $whiteboard -Destination $bin
    foreach ($file in @('setup.cmd', 'setup.ps1', 'README.md', 'LICENSE', 'docs')) {
        Copy-Item -LiteralPath (Join-Path $root $file) -Destination $stage -Recurse
    }
    foreach ($file in @('setup-cables.ps1', 'setup-obs.ps1', 'native-settings.ps1', 'set-key.ps1', 'start-audio.ps1')) {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $scripts
    }
    $licenses = Join-Path $stage 'licenses'
    Copy-DependencyNotices ($manifests + $uiManifest) $licenses
    Copy-UiNotices $ui $licenses
    $pending = Join-Path $dist ('bridge-' + [guid]::NewGuid().ToString('N') + '.zip')
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::CreateFromDirectory($stage, $pending)
    Move-Item -LiteralPath $pending -Destination $archive -Force
    Get-Item -LiteralPath $archive
} finally {
    if ([IO.Directory]::Exists($stage)) {
        $resolved = (Get-Item -LiteralPath $stage).FullName
        if ((Split-Path $resolved -Parent) -eq (Get-Item -LiteralPath $dist).FullName) {
            [IO.Directory]::Delete($resolved, $true)
        }
    }
    if ($pending) { [IO.File]::Delete($pending) }
}
