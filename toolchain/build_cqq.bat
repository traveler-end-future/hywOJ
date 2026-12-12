@echo off
chcp 936 >nul
rem 构建 ++C 编译器（Windows 版 ++g.exe）。
rem   用法：双击运行，或在命令行执行 toolchain\build_cqq.bat
rem   产物：toolchain\++g.exe（server/src/core/judge.js 的 ++g default 默认就指向它）
rem 需要 g++ 与 gcc 在 PATH 里（MinGW-w64 / MSYS2 / Dev-Cpp 都行）。
cd /d "%~dp0"

where g++ >nul 2>nul
if errorlevel 1 (
  echo 找不到 g++，请先把 MinGW-w64 的 bin 目录加入 PATH
  pause
  exit /b 1
)

echo ==> g++ -std=c++14 -posix -O2 -static ++g.cpp -o ++g.exe
g++ -std=c++14 -posix -O2 -static ++g.cpp -o ++g.exe
if errorlevel 1 (
  echo 静态链接失败，改用动态链接重试...
  g++ -std=c++14 -posix -O2 ++g.cpp -o ++g.exe
  if errorlevel 1 (
    echo 编译失败，请检查上面的错误信息
    pause
    exit /b 1
  )
)

echo ==> 完成：%~dp0++g.exe
pause
