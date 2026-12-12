#!/usr/bin/env bash
# hywOJ launcher (Linux / macOS / Git Bash)
set -euo pipefail
cd "$(dirname "$0")"
if [ -x "$PWD/.node/bin/node" ]; then
  export PATH="$PWD/.node/bin:$PWD/.node:$PATH"
elif ! node -v 2>/dev/null | grep -q '^v22\.'; then
  echo "[hywOJ] Node.js 22 LTS is required. Run install.sh to install the local Node 22." >&2
  exit 1
fi
export NODE_ENV="${NODE_ENV:-production}"
export HYWOJ_PORT="${HYWOJ_PORT:-8000}"
export HYWOJ_PAINT_VERIFY_TOKEN="${HYWOJ_PAINT_VERIFY_TOKEN:-hywoj-paint-local}"

export RUSTUP_HOME="${RUSTUP_HOME:-$PWD/.rust/rustup}"
export CARGO_HOME="${CARGO_HOME:-$PWD/.rust/cargo}"
export PATH="$CARGO_HOME/bin:$PATH"
if [ -d "$HOME/scoop/apps/gcc/current/bin" ]; then
  export PATH="$HOME/scoop/apps/gcc/current/bin:$PATH"
fi
# The winter paintboard child process is managed by the Node server according
# to the admin toggle (settings.paint_enabled), so it is not started here.
exec node server/src/index.js
