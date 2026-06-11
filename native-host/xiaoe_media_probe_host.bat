@echo off
setlocal
set "HOST_DIR=%~dp0"
set "PROJECT_ROOT=%HOST_DIR%.."
set "PYTHON=%PROJECT_ROOT%\local-service\.venv312\Scripts\python.exe"

if not exist "%PYTHON%" (
  set "PYTHON=%PROJECT_ROOT%\local-service\.venv\Scripts\python.exe"
)

if not exist "%PYTHON%" (
  echo Python environment not found. Run scripts\setup-local-service.ps1 first. 1>&2
  exit /b 1
)

"%PYTHON%" "%HOST_DIR%xiaoe_media_probe_host.py"
