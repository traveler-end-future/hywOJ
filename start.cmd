@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"
if exist "%~dp0.node\node.exe" (
  where node >nul 2>&1
  if errorlevel 1 set "PATH=%~dp0.node;%PATH%"
)
set "NODE_ENV=production"
if not defined HYWOJ_PORT set "HYWOJ_PORT=8000"
set "HYWOJ_PAINT_VERIFY_TOKEN=hywoj-paint-local"
set "RUSTUP_HOME=%~dp0.rust\rustup"
set "CARGO_HOME=%~dp0.rust\cargo"
set "PATH=%CARGO_HOME%\bin;%PATH%"
rem The winter paintboard child process is managed by the Node server according
rem to the admin toggle (settings.paint_enabled), so it is not started here.
node server\src\index.js
pause
