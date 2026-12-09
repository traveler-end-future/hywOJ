#!/bin/sh
# 构建 ++C 编译器（Linux 版 ++g）。
#   用法：sh toolchain/build_cqq.sh
#   产物：toolchain/++g（ojcore/judge.py 的 CQQ_COMPILER 默认就指向它）
# 需要 g++（支持 -std=c++14）与 gcc；可用 CXX 环境变量指定别的 C++ 编译器。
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
