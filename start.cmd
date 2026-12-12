@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"
if exist "%~dp0.node\node.exe" (
  where node >nul 2>&1
  if errorlevel 1 set "PATH=%~dp0.node;%PATH%"
)
set "NODE_ENV=production"
node server\src\index.js
pause
