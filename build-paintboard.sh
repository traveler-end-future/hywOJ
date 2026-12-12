#!/usr/bin/env bash
# Build the Rust winter paintboard backend with clear stage-by-stage progress.
set -uo pipefail
cd "$(dirname "$0")"

# Local toolchain, installed without admin rights by install.* scripts.
export RUSTUP_HOME="${RUSTUP_HOME:-$PWD/.rust/rustup}"
export CARGO_HOME="${CARGO_HOME:-$PWD/.rust/cargo}"
export PATH="$CARGO_HOME/bin:$HOME/scoop/apps/gcc/current/bin:$PATH"

# Rust's GNU target needs a modern MinGW linker plus its bundled libgcc_eh.
if command -v cygpath >/dev/null 2>&1 && command -v gcc >/dev/null 2>&1; then
  export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER="$(cygpath -w "$(command -v gcc)")"
  SELF_CONTAINED="$RUSTUP_HOME/toolchains/stable-x86_64-pc-windows-gnu/lib/rustlib/x86_64-pc-windows-gnu/lib/self-contained"
  [ -d "$SELF_CONTAINED" ] && export RUSTFLAGS="${RUSTFLAGS:-} -L native=$(cygpath -w "$SELF_CONTAINED")"
fi

echo "==> [1/3] 工具链"
rustc --version || { echo "Rust 未就绪，请先运行 install.sh"; exit 1; }
gcc --version | head -1

echo "==> [2/3] 编译冬日绘版后端（cargo 逐条打印 Compiling ... 即为实时进度）"
cd paintboard || exit 1
start_ts=$(date +%s)
cargo build --release
rc=$?
end_ts=$(date +%s)

echo "==> [3/3] 结果"
if [ $rc -eq 0 ] && [ -x target/release/paintboard ]; then
  echo "编译成功，耗时 $((end_ts - start_ts)) 秒"
  ls -lh target/release/paintboard.exe 2>/dev/null || ls -lh target/release/paintboard
else
  echo "编译失败，退出码 $rc"
fi
exit $rc
