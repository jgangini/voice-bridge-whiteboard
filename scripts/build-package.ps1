[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$ui = Join-Path $root 'desktop/ui'
$target = 'x86_64-pc-windows-msvc'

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

$dist = Join-Path $root 'target/distribution'
$notices = Join-Path $dist ('notices-' + [guid]::NewGuid().ToString('N'))
$manifest = Join-Path $ui 'src-tauri/Cargo.toml'
[void][IO.Directory]::CreateDirectory($notices)
try {
    $compiler = & rustc -vV
    if ($LASTEXITCODE -or "host: $target" -notin $compiler) {
        throw 'Build this package with an x86_64-pc-windows-msvc Rust toolchain.'
    }
    & cargo fetch --locked --manifest-path $manifest --target $target
    if ($LASTEXITCODE) { throw 'Could not fetch the locked Rust dependencies.' }
    Copy-DependencyNotices @($manifest) $notices
    Copy-UiNotices $ui $notices
    Copy-Item -LiteralPath (Join-Path $root 'LICENSE') -Destination (Join-Path $notices 'Whiteboard-LICENSE')
    $resourceMap = @{}
    $resourceMap[$notices] = 'licenses'
    $configPath = Join-Path $dist ('whiteboard-bundle-' + [guid]::NewGuid().ToString('N') + '.json')
    $config = @{ bundle = @{ resources = $resourceMap } } | ConvertTo-Json -Depth 4
    [IO.File]::WriteAllText($configPath, $config, [Text.UTF8Encoding]::new($false))
    Push-Location $ui
    try {
        & npm.cmd run tauri -- build --bundles nsis --config $configPath -- --locked
        if ($LASTEXITCODE) { throw 'Whiteboard installer build failed.' }
    } finally { Pop-Location }
    $targetDir = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $ui 'src-tauri/target' }
    $version = (Get-Content -LiteralPath (Join-Path $ui 'src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json).version
    $installer = Join-Path $targetDir "release/bundle/nsis/Voice Bridge Whiteboard_$($version)_x64-setup.exe"
    Copy-Item -LiteralPath $installer -Destination $dist -Force
    Get-Item -LiteralPath (Join-Path $dist (Split-Path $installer -Leaf))
} finally {
    if ($configPath) { [IO.File]::Delete($configPath) }
    $resolved = (Resolve-Path -LiteralPath $notices).Path
    if ((Split-Path $resolved -Parent) -eq (Resolve-Path -LiteralPath $dist).Path) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
