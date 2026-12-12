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
if not defined HYWOJ_PORT set "HYWOJ_PORT=8000"
set "HYWOJ_PAINT_VERIFY_TOKEN=hywoj-paint-local"
set "RUSTUP_HOME=%~dp0.rust\rustup"
set "CARGO_HOME=%~dp0.rust\cargo"
set "PATH=%CARGO_HOME%\bin;%PATH%"
REM Keep deps and build outputs in sync with the current checkout, so install.cmd is only needed once.
set "MIRROR=%HYWOJ_MIRROR%"
if "%MIRROR%"=="" set "MIRROR=1"
for %%a in (%*) do (
  if /i "%%a"=="--mirror" set "MIRROR=1"
  if /i "%%a"=="-m" set "MIRROR=1"
  if /i "%%a"=="--official" set "MIRROR=0"
  if /i "%%a"=="-o" set "MIRROR=0"
)
if "%MIRROR%"=="1" (
  set "NPM_REGISTRY_FLAG=--registry=https://registry.npmmirror.com"
) else (
  set "NPM_REGISTRY_FLAG="
)
echo [hywOJ] 检查依赖与构建产物（更新后自动重建）…
pushd "%~dp0server"
call npm install --no-audit --no-fund --include=dev !NPM_REGISTRY_FLAG!
if errorlevel 1 ( popd & echo [hywOJ] 后端依赖更新失败 & pause & exit /b 1 )
popd
pushd "%~dp0web"
call npm install --no-audit --no-fund --include=dev !NPM_REGISTRY_FLAG!
if errorlevel 1 ( popd & echo [hywOJ] 前端依赖更新失败 & pause & exit /b 1 )
call npm run build
if errorlevel 1 ( popd & echo [hywOJ] 前端构建失败 & pause & exit /b 1 )
popd
REM Prefer a modern MinGW GCC; old Dev-Cpp GCC does not support --high-entropy-va.
set "GCC_BIN=%USERPROFILE%\scoop\apps\gcc\current\bin\gcc.exe"
if exist "%GCC_BIN%" (
  set "PATH=%USERPROFILE%\scoop\apps\gcc\current\bin;%PATH%"
  set "CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER=%GCC_BIN%"
  set "SELF_CONTAINED=%RUSTUP_HOME%\toolchains\stable-x86_64-pc-windows-gnu\lib\rustlib\x86_64-pc-windows-gnu\lib\self-contained"
  if exist "!SELF_CONTAINED!" set "RUSTFLAGS=!RUSTFLAGS! -L native=!SELF_CONTAINED!"
)
where cargo >nul 2>&1
if errorlevel 1 (
  echo [hywOJ] Rust 工具链未就绪，请先运行一次 install.cmd
  pause
  exit /b 1
)
pushd "%~dp0paintboard"
call cargo build --release
if errorlevel 1 ( popd & echo [hywOJ] 画板后端构建失败 & pause & exit /b 1 )
popd
rem The winter paintboard child process is managed by the Node server according
rem to the admin toggle (settings.paint_enabled), so it is not started here.
set "NODE_ENV=production"
node server\src\index.js
pause
