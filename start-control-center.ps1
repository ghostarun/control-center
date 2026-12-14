<#
.SYNOPSIS
    1-Click Launcher for the Local Control Center (http://127.0.0.1:4000).
.DESCRIPTION
    Starts the zero-dependency Node.js Control Center v3 (hardened loopback CSRF,
    opt-in LAN/QR toggle, coalesced presets, graceful WAL shutdown & resilient telemetry)
    for all 8 local projects and opens http://127.0.0.1:4000 automatically once ready.
.PARAMETER Port
    TCP port for the Control Center server. Default: 4000.
.PARAMETER NoBrowser
    Start the Control Center without automatically opening the browser.
.EXAMPLE
    .\start-control-center.ps1
    .\start-control-center.ps1 -NoBrowser
#>
[CmdletBinding()]
param(
    [int]$Port = 4000,
    [switch]$NoBrowser
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ControlDir = $PSScriptRoot
$ServerScript = Join-Path $ControlDir 'server.mjs'
$Url = "http://127.0.0.1:$Port"
$HealthUrl = "$Url/api/apps"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error 'Node.js was not found on PATH. Install Node.js 20+ and retry.'
    exit 1
}

if (-not (Test-Path -LiteralPath $ServerScript)) {
    Write-Error "Control Center server script not found at: $ServerScript"
    exit 1
}

Write-Host ''
Write-Host '==============================================================' -ForegroundColor DarkCyan
Write-Host '  LOCAL CONTROL CENTER v3  //  Hardened · 8 Projects · Presets' -ForegroundColor Cyan
Write-Host "  URL: $Url" -ForegroundColor Green
Write-Host '==============================================================' -ForegroundColor DarkCyan
Write-Host ''

# If already running, just open the browser cleanly
$alreadyRunning = $false
try {
    $existing = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 1 -ErrorAction Stop
    if ($existing.StatusCode -eq 200) {
        $alreadyRunning = $true
    }
}
catch {
    $alreadyRunning = $false
}

if ($alreadyRunning) {
    Write-Host "[OK] Control Center is already running at $Url" -ForegroundColor Green
    if (-not $NoBrowser) {
        Start-Process $Url
    }
    exit 0
}

$env:HOST = '127.0.0.1'
$env:PORT = [string]$Port

$browserJob = $null
if (-not $NoBrowser) {
    $browserJob = Start-Job -ArgumentList $HealthUrl, $Url -ScriptBlock {
        param($CheckUrl, $OpenUrl)
        for ($i = 0; $i -lt 30; $i++) {
            Start-Sleep -Milliseconds 200
            try {
                $resp = Invoke-WebRequest -Uri $CheckUrl -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
                if ($resp.StatusCode -eq 200) {
                    Start-Process $OpenUrl
                    break
                }
            }
            catch {
                # Server still starting
            }
        }
    }
}

Push-Location $ControlDir
try {
    & node $ServerScript
    $exitCode = $LASTEXITCODE
}
finally {
    Pop-Location
    if ($browserJob) {
        Stop-Job -Job $browserJob -ErrorAction SilentlyContinue | Out-Null
        Remove-Job -Job $browserJob -Force -ErrorAction SilentlyContinue | Out-Null
    }
}

exit $exitCode
