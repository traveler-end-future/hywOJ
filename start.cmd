@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"
if exist "%~dp0.node\node.exe" (
  set "PATH=%~dp0.node;%PATH%"
) else (
  where node >nul 2>&1
  if errorlevel 1 (
    echo [hywOJ] Node.js not found. Please run install.cmd first.
    exit /b 1
  )
  for /f "tokens=1 delims=v." %%a in ('node -v') do set "NODE_MAJOR=%%a"
  if not "!NODE_MAJOR!"=="22" (
    echo [hywOJ] Node.js 22 LTS is required. Current: !NODE_MAJOR!. Run install.cmd to install local Node 22.
    exit /b 1
  )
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
