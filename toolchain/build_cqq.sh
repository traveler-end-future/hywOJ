#!/bin/sh
# Build the ++C compiler (++g for Linux).
#   Usage: sh toolchain/build_cqq.sh
#   Output: toolchain/++g (the default ++g path in server/src/core/judge.js)
# Requires g++ (with -std=c++14) and gcc; set CXX to use a different C++ compiler.
set -e
cd "$(dirname "$0")"

CXX="${CXX:-g++}"
if ! command -v "$CXX" >/dev/null 2>&1; then
    echo "找不到 $CXX，请先安装 g++（apt install g++ / dnf install gcc-c++）" >&2
    exit 1
fi
if ! command -v gcc >/dev/null 2>&1; then
    echo "找不到 gcc：++g 翻译出来的 C 代码要用 gcc 编译" >&2
    exit 1
fi

BASE="-std=c++14 -O2"
echo "==> $CXX $BASE -static -o ++g ++g_linux.cpp"
if "$CXX" $BASE -static -o ++g ++g_linux.cpp; then
    :
else
    echo "==> 静态链接不可用（发行版可能没带静态库），改用动态链接"
    "$CXX" $BASE -o ++g ++g_linux.cpp
fi
chmod +x ++g

echo "==> 完成：$(pwd)/++g"
