param(
  [string]$PythonVersion = "3.12"
)

$ErrorActionPreference = "Stop"

$ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$ServiceRoot = Join-Path $ProjectRoot "local-service"
$VenvPython = Join-Path $ServiceRoot ".venv\Scripts\python.exe"

Push-Location $ServiceRoot
try {
  if (-not (Test-Path $VenvPython)) {
    py "-$PythonVersion" -m venv .venv
  }

  & $VenvPython -m pip install --upgrade pip setuptools wheel
  & $VenvPython -m pip install -r requirements.txt
  & $VenvPython -c "import fastapi, uvicorn, faster_whisper; print('local-service dependencies ok')"
}
finally {
  Pop-Location
}
