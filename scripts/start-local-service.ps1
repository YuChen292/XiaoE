$ErrorActionPreference = "Stop"

$ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$ServiceRoot = Join-Path $ProjectRoot "local-service"
$VenvPython = Join-Path $ServiceRoot ".venv312\Scripts\python.exe"

if (-not (Test-Path $VenvPython)) {
  $VenvPython = Join-Path $ServiceRoot ".venv\Scripts\python.exe"
}

if (-not (Test-Path $VenvPython)) {
  throw "Virtual environment not found. Run scripts\setup-local-service.ps1 first."
}

try {
  $health = Invoke-RestMethod -Uri "http://127.0.0.1:8765/api/health" -Method Get -TimeoutSec 2
  if ($health.status -eq "ok") {
    Write-Host "Local service is already running at http://127.0.0.1:8765"
    return
  }
}
catch {
  # Service is not reachable; start it below.
}

Push-Location $ServiceRoot
try {
  & $VenvPython -m uvicorn app.main:app --host 127.0.0.1 --port 8765
}
finally {
  Pop-Location
}
