#!/usr/bin/env bash
# hywOJ launcher (Linux / macOS / Git Bash)
set -euo pipefail
cd "$(dirname "$0")"
if [ -x "$PWD/.node/bin/node" ] && ! node -v 2>/dev/null | grep -q '^v22\.'; then
  export PATH="$PWD/.node/bin:$PWD/.node:$PATH"
fi
export NODE_ENV="${NODE_ENV:-production}"
export HYWOJ_PAINT_VERIFY_TOKEN="${HYWOJ_PAINT_VERIFY_TOKEN:-hywoj-paint-local}"

export RUSTUP_HOME="${RUSTUP_HOME:-$PWD/.rust/rustup}"
export CARGO_HOME="${CARGO_HOME:-$PWD/.rust/cargo}"
export PATH="$CARGO_HOME/bin:$PATH"
if [ -d "$HOME/scoop/apps/gcc/current/bin" ]; then
  export PATH="$HOME/scoop/apps/gcc/current/bin:$PATH"
fi
PAINT_BIN="$PWD/paintboard/target/release/paintboard"
if [ -x "$PAINT_BIN" ] && [ "${HYWOJ_PAINT_DISABLE:-0}" != "1" ]; then
  # Run from the project root so config/data/default-image paths resolve correctly.
  ("$PAINT_BIN") &
  echo "[hywOJ] 冬日绘版后端已启动（端口 ${HYWOJ_PAINT_PORT:-8775}）"
fi

exec node server/src/index.js
