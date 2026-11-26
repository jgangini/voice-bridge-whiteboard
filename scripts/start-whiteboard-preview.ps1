[CmdletBinding()]
param([switch]$NoBrowser)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$ui = Join-Path $root 'desktop/ui'
$origin = 'http://127.0.0.1:5183'
$output = Join-Path $root 'target/whiteboard-preview'
New-Item -Path $output -ItemType Directory -Force | Out-Null

try {
    $client = [Net.Sockets.TcpClient]::new()
    try {
        $client.Connect('127.0.0.1', 5183)
    } catch [Net.Sockets.SocketException] {
        $npm = (Get-Command npm.cmd -ErrorAction Stop).Source
        Start-Process -FilePath $npm -ArgumentList @('run', 'dev:ui') -WorkingDirectory $ui -WindowStyle Hidden `
            -RedirectStandardOutput (Join-Path $output 'vite.out.log') `
            -RedirectStandardError (Join-Path $output 'vite.err.log')
    } finally {
        $client.Dispose()
    }

    $ready = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        try {
            $runtime = Invoke-WebRequest -Uri "$origin/src/runtime.ts" -UseBasicParsing -TimeoutSec 2
            if ($runtime.Content -match 'bridge\.demo\.ts' -and $runtime.Content -match 'arko-ui') {
                $ready = $true
                break
            }
        } catch {
            # Vite may still be starting.
        }
        Start-Sleep -Seconds 1
    }
    if (!$ready) { throw "Whiteboard did not respond on $origin." }
    if (!$NoBrowser) { Start-Process "$origin/#whiteboard" }
} catch {
    $_.Exception.Message | Set-Content -LiteralPath (Join-Path $output 'startup-error.log')
    throw
}
