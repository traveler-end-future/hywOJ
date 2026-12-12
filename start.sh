#!/usr/bin/env bash
# hywOJ 启动脚本（Linux / macOS / Git Bash）
set -euo pipefail
cd "$(dirname "$0")"
if [ -x "$PWD/.node/bin/node" ] && ! node -v 2>/dev/null | grep -q '^v22\.'; then
  export PATH="$PWD/.node/bin:$PWD/.node:$PATH"
fi
export NODE_ENV="${NODE_ENV:-production}"
exec node server/src/index.js
