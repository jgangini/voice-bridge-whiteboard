$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'setup-obs.ps1')

function Assert-ObsTest($Condition, [string]$Message) {
    if (!$Condition) { throw $Message }
}

& {
    $script:obsMissingView = ''
    $script:obsTestDll = $PSCommandPath
    function Get-ObsRegistryValue($View, $Subkey, $Name) {
        if ($Name -eq 'FriendlyName') { return 'OBS Virtual Camera' }
        if ($View -ne $script:obsMissingView) { return $script:obsTestDll }
    }
    Assert-ObsTest (Test-BridgeObsCamera) 'Both registry views should count as registered.'
    foreach ($view in 'Registry64', 'Registry32') {
        $script:obsMissingView = $view
        Assert-ObsTest (!(Test-BridgeObsCamera)) "A missing DLL in $view should fail the camera check."
    }
}

foreach ($case in 'already registered', 'installs and registers', 'registration missing', 'installer failed') {
    & {
        $script:obsTestRegistered = $case -eq 'already registered'
        $script:obsTestCalls = 0
        function Test-BridgeObsCamera { return $script:obsTestRegistered }
        function Install-ObsStudioPackage {
            $script:obsTestCalls++
            if ($case -eq 'installer failed') { throw 'WinGet fixture failed' }
            $script:obsTestRegistered = $case -eq 'installs and registers'
        }

        $failure = ''
        try { Initialize-BridgeObsCamera }
        catch { $failure = $_.Exception.Message }

        $expectedCalls = if ($case -eq 'already registered') { 0 } else { 1 }
        Assert-ObsTest ($script:obsTestCalls -eq $expectedCalls) "Unexpected installer call count: $case."
        switch ($case) {
            'registration missing' { Assert-ObsTest ($failure -match 'Windows did not register') 'Missing registration was not reported.' }
            'installer failed' { Assert-ObsTest ($failure -eq 'WinGet fixture failed') 'Installer failure was not preserved.' }
            default { Assert-ObsTest (!$failure -and $script:obsTestRegistered) "Camera setup failed: $case." }
        }
    }
}
Write-Host 'OBS virtual camera setup regression checks passed.'
