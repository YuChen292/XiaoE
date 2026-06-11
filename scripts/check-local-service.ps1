$ErrorActionPreference = "Stop"

$ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$ServiceRoot = Join-Path $ProjectRoot "local-service"
$VenvPython = Join-Path $ServiceRoot ".venv\Scripts\python.exe"
$OutputRoot = Join-Path $ServiceRoot "output"
$Ffmpeg = Join-Path $ProjectRoot "tools\ffmpeg\ffmpeg-8.1.1-essentials_build\bin\ffmpeg.exe"
$Ffprobe = Join-Path $ProjectRoot "tools\ffmpeg\ffmpeg-8.1.1-essentials_build\bin\ffprobe.exe"

if (-not (Test-Path $VenvPython)) {
  throw "Virtual environment not found: $VenvPython"
}

& $VenvPython --version
& $VenvPython -c "import fastapi, uvicorn, faster_whisper; print('imports ok')"

if (-not (Test-Path $Ffmpeg)) {
  throw "Bundled ffmpeg not found: $Ffmpeg"
}
if (-not (Test-Path $Ffprobe)) {
  throw "Bundled ffprobe not found: $Ffprobe"
}

& $Ffmpeg -version | Select-Object -First 1
& $Ffprobe -version | Select-Object -First 1

New-Item -ItemType Directory -Force -Path $OutputRoot | Out-Null
$WriteProbe = Join-Path $OutputRoot ".write_test"
"ok" | Set-Content -Path $WriteProbe -Encoding UTF8
Remove-Item -Path $WriteProbe -Force
Write-Host "output directory writable"

try {
  $health = Invoke-RestMethod -Uri "http://127.0.0.1:8765/api/health" -Method Get -TimeoutSec 5
  $health | ConvertTo-Json -Depth 5
}
catch {
  Write-Warning "FastAPI health endpoint is not reachable. Start the service with scripts\start-local-service.ps1 and rerun this check."
}
