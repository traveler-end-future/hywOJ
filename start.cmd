@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"
if exist "%~dp0.node\node.exe" (
  where node >nul 2>&1
  if errorlevel 1 set "PATH=%~dp0.node;%PATH%"
)
set "NODE_ENV=production"
set "HYWOJ_PAINT_VERIFY_TOKEN=hywoj-paint-local"
set "RUSTUP_HOME=%~dp0.rust\rustup"
set "CARGO_HOME=%~dp0.rust\cargo"
set "PATH=%CARGO_HOME%\bin;%PATH%"
if exist "%~dp0paintboard\target\release\paintboard.exe" (
  rem Run from the project root so config/data/default-image paths resolve correctly.
  start "hywOJ Paintboard" /D "%~dp0" "%~dp0paintboard\target\release\paintboard.exe"
  echo [hywOJ] 冬日绘版后端已启动
)
node server\src\index.js
pause
