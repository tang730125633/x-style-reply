$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

# Optional: auto-start LM Studio local server if `lms` CLI is installed
if (Get-Command lms -ErrorAction SilentlyContinue) {
    $portListening = Get-NetTCPConnection -LocalPort 1234 -State Listen -ErrorAction SilentlyContinue
    if (-not $portListening) {
        Write-Host "Starting LM Studio local server on port 1234..."
        lms server start --port 1234
    }
}

Write-Host "Starting x-style-reply server..."
node (Join-Path $scriptDir "server\server.mjs")
