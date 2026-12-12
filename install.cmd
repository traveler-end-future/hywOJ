@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"

echo [hywOJ] 一键安装 - Node.js 22 LTS

REM ---------- 0. Mirror configuration ----------
REM China mirrors are enabled by default for faster downloads.
REM Pass --official or set HYWOJ_MIRROR=0 to use the official sources instead.
set "MIRROR=%HYWOJ_MIRROR%"
if "%MIRROR%"=="" set "MIRROR=1"
for %%a in (%*) do (
  if /i "%%a"=="--mirror" set "MIRROR=1"
  if /i "%%a"=="-m" set "MIRROR=1"
  if /i "%%a"=="--official" set "MIRROR=0"
  if /i "%%a"=="-o" set "MIRROR=0"
)
if "%MIRROR%"=="1" (
  set "NODE_DIST_BASE=https://registry.npmmirror.com/-/binary/node"
  set "NPM_REGISTRY_FLAG=--registry=https://registry.npmmirror.com"
  set "RUSTUP_BASE=https://rsproxy.cn/rustup/dist"
  set "RUSTUP_DIST_SERVER=https://rsproxy.cn"
  set "RUSTUP_UPDATE_ROOT=https://rsproxy.cn/rustup"
  echo [hywOJ] 已启用国内镜像（Node/npm: npmmirror，Rust: rsproxy）
) else (
  set "NODE_DIST_BASE=https://nodejs.org/dist"
  set "NPM_REGISTRY_FLAG="
  set "RUSTUP_BASE=https://static.rust-lang.org/rustup/dist"
)

REM ---------- 1. Ensure Node.js 22 LTS ----------
set "NEED_NODE=1"
where node >nul 2>&1
if %errorlevel%==0 (
  for /f "tokens=1 delims=v." %%a in ('node -v') do set "NODE_MAJOR=%%a"
  if "!NODE_MAJOR!"=="22" (
    for /f "delims=" %%v in ('node -v') do set "NODE_VER_NOW=%%v"
    echo [hywOJ] 检测到 Node.js !NODE_VER_NOW!；使用系统版本
    set "NEED_NODE=0"
  )
)

set "LOCAL_NODE=%~dp0.node"
if "%NEED_NODE%"=="1" (
  echo [hywOJ] 正在获取 Node.js 22 LTS 版本号…
  set "NODE_VER="
  for /f "usebackq delims=" %%v in (`powershell -NoProfile -Command "try { $r = Invoke-RestMethod -TimeoutSec 30 '!NODE_DIST_BASE!/index.json'; ($r ^| Where-Object { $_.version -like 'v22.*' } ^| Select-Object -First 1).version } catch { 'v22.16.0' }"`) do set "NODE_VER=%%v"
  if not "!NODE_VER:~0,3!"=="v22" set "NODE_VER=v22.16.0"
  echo [hywOJ] 安装 Node.js !NODE_VER! 到 .node 目录（无需管理员权限）
  echo [hywOJ] 清理旧的本地 Node 目录…
  if exist "!LOCAL_NODE!" rmdir /s /q "!LOCAL_NODE!"
  if errorlevel 1 (
    echo [hywOJ] 无法清理旧的 .node 目录，请先停止正在运行的 hywOJ 后重试
    exit /b 1
  )
  mkdir "!LOCAL_NODE!"
  if not exist "%~dp0run" mkdir "%~dp0run"
  set "ARCHIVE=%~dp0run\node-download.zip"
  echo [hywOJ] 正在下载 Node.js 压缩包…
  powershell -NoProfile -Command "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; Invoke-WebRequest -UseBasicParsing -TimeoutSec 600 -Uri '!NODE_DIST_BASE!/!NODE_VER!/node-!NODE_VER!-win-x64.zip' -OutFile '!ARCHIVE!'"
  if errorlevel 1 (
    echo [hywOJ] 下载失败，请检查网络后重试
    exit /b 1
  )
  if not exist "!ARCHIVE!" (
    echo [hywOJ] 下载失败：未生成压缩包
    exit /b 1
  )
  echo [hywOJ] 正在解压…
  powershell -NoProfile -Command "$ErrorActionPreference='Stop'; Expand-Archive -Force -Path '!ARCHIVE!' -DestinationPath '!LOCAL_NODE!'"
  if errorlevel 1 (
    echo [hywOJ] 解压失败，请检查系统是否自带 Expand-Archive
    exit /b 1
  )
  REM Node archives wrap binaries in a versioned folder; flatten it into .node.
  powershell -NoProfile -Command "$ErrorActionPreference='Stop'; $root='!LOCAL_NODE!'; $dirs=@(Get-ChildItem -LiteralPath $root -Directory -Force); $files=@(Get-ChildItem -LiteralPath $root -File -Force); if ($dirs.Count -eq 1 -and $files.Count -eq 0) { $inner=Join-Path $root $dirs[0].Name; Get-ChildItem -LiteralPath $inner -Force | Move-Item -Destination $root -Force; Remove-Item -LiteralPath $inner -Recurse -Force }"
  if errorlevel 1 (
    echo [hywOJ] 解压整理失败
    exit /b 1
  )
  del /f /q "!ARCHIVE!" >nul 2>&1
  if not exist "!LOCAL_NODE!\node.exe" (
    echo [hywOJ] 解压后未找到 node.exe
    exit /b 1
  )
  set "PATH=!LOCAL_NODE!;%PATH%"
)

node -v >nul 2>&1
if errorlevel 1 (
  echo [hywOJ] Node.js 22 未就绪，请检查网络后重试
  exit /b 1
)
for /f "delims=" %%v in ('node -v') do set "NODE_VER_NOW=%%v"
for /f "delims=" %%v in ('npm -v') do set "NPM_VER_NOW=%%v"
echo [hywOJ] Node.js !NODE_VER_NOW! / npm !NPM_VER_NOW! 就绪

REM ---------- 2. Install dependencies ----------
echo [hywOJ] 安装后端依赖…
pushd "%~dp0server"
call npm install --no-audit --no-fund !NPM_REGISTRY_FLAG!
if errorlevel 1 ( popd & echo [hywOJ] 后端依赖安装失败 & exit /b 1 )
popd

echo [hywOJ] 安装前端依赖…
pushd "%~dp0web"
call npm install --no-audit --no-fund !NPM_REGISTRY_FLAG!
if errorlevel 1 ( popd & echo [hywOJ] 前端依赖安装失败 & exit /b 1 )

REM ---------- 3. Ensure Rust toolchain ----------
echo [hywOJ] 安装 Rust 工具链到 .rust 目录（无需管理员权限）…
set "RUSTUP_HOME=%~dp0.rust\rustup"
set "CARGO_HOME=%~dp0.rust\cargo"
if not exist "%CARGO_HOME%\bin\cargo.exe" (
  if not exist "%~dp0.rust" mkdir "%~dp0.rust"
  curl -fSL --retry 5 --max-time 600 !RUSTUP_BASE!/x86_64-pc-windows-gnu/rustup-init.exe -o "%~dp0.rust\rustup-init.exe"
  if errorlevel 1 ( echo [hywOJ] Rust 下载失败 & exit /b 1 )
  "%~dp0.rust\rustup-init.exe" -y --profile minimal --default-toolchain stable --default-host x86_64-pc-windows-gnu --no-modify-path
  if errorlevel 1 ( echo [hywOJ] Rust 安装失败 & exit /b 1 )
)
set "PATH=%CARGO_HOME%\bin;%PATH%"
REM Prefer a modern MinGW GCC; old Dev-Cpp GCC does not support --high-entropy-va.
set "GCC_BIN=%USERPROFILE%\scoop\apps\gcc\current\bin\gcc.exe"
if exist "%GCC_BIN%" (
  set "PATH=%USERPROFILE%\scoop\apps\gcc\current\bin;%PATH%"
  set "CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER=%GCC_BIN%"
  set "SELF_CONTAINED=%RUSTUP_HOME%\toolchains\stable-x86_64-pc-windows-gnu\lib\rustlib\x86_64-pc-windows-gnu\lib\self-contained"
  if exist "!SELF_CONTAINED!" set "RUSTFLAGS=!RUSTFLAGS! -L native=!SELF_CONTAINED!"
)
REM Configure crates.io mirror (sparse index) when mirror mode is on.
if "%MIRROR%"=="1" (
  if not exist "%CARGO_HOME%" mkdir "%CARGO_HOME%"
  > "%CARGO_HOME%\config.toml" echo [source.crates-io]
  >> "%CARGO_HOME%\config.toml" echo replace-with = "rsproxy-sparse"
  >> "%CARGO_HOME%\config.toml" echo.
  >> "%CARGO_HOME%\config.toml" echo [source.rsproxy-sparse]
  >> "%CARGO_HOME%\config.toml" echo registry = "sparse+https://rsproxy.cn/index/"
  echo [hywOJ] 已配置 Cargo 镜像
)
echo [hywOJ] Rust 就绪
REM ---------- 3. Build frontend ----------
echo [hywOJ] 构建前端 SPA…
call npm run build
if errorlevel 1 ( popd & echo [hywOJ] 前端构建失败 & exit /b 1 )
popd

echo [hywOJ] 编译冬日绘版后端（Rust，首次较慢）…
pushd "%~dp0paintboard"
call cargo build --release
if errorlevel 1 ( popd & echo [hywOJ] 画板后端编译失败 & exit /b 1 )
popd
echo [hywOJ] 安装完成！
echo [hywOJ] 启动：双击 start.cmd 或运行 bash start.sh
echo [hywOJ] 首次打开 http://127.0.0.1:8000/ 注册的账号即为超级管理员。
pause
