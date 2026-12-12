#!/usr/bin/env bash
# hywOJ one-click installer (Linux / macOS / Git Bash)
# Installs Node.js 22 LTS into the local .node directory (no sudo), then installs dependencies and builds the frontend.
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\033[1;36m[hywOJ]\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[hywOJ]\033[0m %s\n' "$*" >&2; exit 1; }

# ---------- 0. Mirror configuration ----------
# China mirrors are enabled by default for faster downloads.
# Pass --official or set HYWOJ_MIRROR=0 to use the official sources instead.
# Individual endpoints can be overridden with HYWOJ_NODE_DIST / HYWOJ_NPM_REGISTRY /
# HYWOJ_RUSTUP_BASE / HYWOJ_CARGO_INDEX.
MIRROR="${HYWOJ_MIRROR:-1}"
for arg in "$@"; do
  case "$arg" in
    --mirror|-m) MIRROR=1 ;;
    --official|-o) MIRROR=0 ;;
  esac
done
if [ "$MIRROR" = "1" ]; then
  NODE_DIST_BASE="${HYWOJ_NODE_DIST:-https://registry.npmmirror.com/-/binary/node}"
  NPM_REGISTRY="${HYWOJ_NPM_REGISTRY:-https://registry.npmmirror.com}"
  RUSTUP_BASE="${HYWOJ_RUSTUP_BASE:-https://rsproxy.cn/rustup/dist}"
  CARGO_MIRROR_INDEX="${HYWOJ_CARGO_INDEX:-sparse+https://rsproxy.cn/index/}"
  export RUSTUP_DIST_SERVER="${RUSTUP_DIST_SERVER:-https://rsproxy.cn}"
  export RUSTUP_UPDATE_ROOT="${RUSTUP_UPDATE_ROOT:-https://rsproxy.cn/rustup}"
  say "已启用国内镜像（Node/npm: npmmirror，Rust: rsproxy）"
else
  NODE_DIST_BASE="${HYWOJ_NODE_DIST:-https://nodejs.org/dist}"
  NPM_REGISTRY=""
  RUSTUP_BASE="${HYWOJ_RUSTUP_BASE:-https://static.rust-lang.org/rustup/dist}"
  CARGO_MIRROR_INDEX=""
fi

# ---------- 1. Ensure Node.js 22 LTS ----------
need_node=0
if command -v node >/dev/null 2>&1; then
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if [ "$major" = "22" ]; then say "检测到 Node.js $(node -v)；使用系统版本"; else need_node=1; fi
else
  need_node=1
fi

LOCAL_NODE="$PWD/.node"
if [ "$need_node" = "1" ]; then
  say "正在获取 Node.js 22 LTS 版本号…"
  ver="$(curl -fsSL --max-time 30 "$NODE_DIST_BASE/index.json" \
    | grep -o '"version":"v22\.[^"]*"' | head -n1 | cut -d'"' -f4 || true)"
  [ -n "${ver:-}" ] || ver="v22.16.0"
  say "安装 Node.js ${ver} 到 $LOCAL_NODE（无需管理员权限）"
  mkdir -p "$LOCAL_NODE"
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*) pkg="win-x64.zip";; 
    Darwin) pkg="darwin-arm64.tar.gz"; [ "$(uname -m)" = "x86_64" ] && pkg="darwin-x64.tar.gz";;
    *) pkg="linux-x64.tar.xz"; [ "$(uname -m)" = "aarch64" ] && pkg="linux-arm64.tar.xz";;
  esac
  archive="$LOCAL_NODE/$pkg"
  curl -fSL --retry 3 --max-time 600 "$NODE_DIST_BASE/${ver}/node-${ver}-${pkg}" -o "$archive"
  tar -xf "$archive" -C "$LOCAL_NODE" --strip-components=1
  rm -f "$archive"
  export PATH="$LOCAL_NODE/bin:$LOCAL_NODE:$PATH"
else
  export PATH="$(dirname "$(command -v node)"):$PATH"
fi

node -v | grep -q '^v22\.' || fail "Node.js 22 未就绪，请检查网络后重试"
say "Node.js $(node -v) / npm $(npm -v) 就绪"

# ---------- 2. Ensure Rust toolchain ----------
# The winter paintboard backend is written in Rust. Install it locally without sudo.
export RUSTUP_HOME="${RUSTUP_HOME:-$PWD/.rust/rustup}"
export CARGO_HOME="${CARGO_HOME:-$PWD/.rust/cargo}"
if ! "$CARGO_HOME/bin/cargo" --version >/dev/null 2>&1; then
  say "安装 Rust 工具链到 $PWD/.rust（无需 sudo）"
  mkdir -p "$PWD/.rust"
  host="$(uname -s)"
  case "$host" in
    MINGW*|MSYS*|CYGWIN*) rustup_bin="rustup-init.exe"; rustup_target="x86_64-pc-windows-gnu";;
    Darwin) rustup_bin="rustup-init"; rustup_target="x86_64-apple-darwin"; [ "$(uname -m)" = "arm64" ] && rustup_target="aarch64-apple-darwin";;
    *) rustup_bin="rustup-init"; rustup_target="x86_64-unknown-linux-gnu"; [ "$(uname -m)" = "aarch64" ] && rustup_target="aarch64-unknown-linux-gnu";;
  esac
  rustup_url="$RUSTUP_BASE/$rustup_target/$rustup_bin"
  curl -fSL --retry 5 --max-time 600 "$rustup_url" -o "$PWD/.rust/$rustup_bin"
  chmod +x "$PWD/.rust/$rustup_bin" 2>/dev/null || true
  MSYS2_ARG_CONV_EXCL='*' RUSTUP_HOME="$RUSTUP_HOME" CARGO_HOME="$CARGO_HOME" \
    RUSTUP_DIST_SERVER="${RUSTUP_DIST_SERVER:-https://static.rust-lang.org}" \
    "$PWD/.rust/$rustup_bin" -y --profile minimal --default-toolchain stable --no-modify-path
fi
# Configure crates.io mirror for Cargo (sparse index) when mirror mode is on.
export PATH="$CARGO_HOME/bin:$PATH"
if [ -n "${CARGO_MIRROR_INDEX:-}" ]; then
  mkdir -p "$CARGO_HOME"
  cat > "$CARGO_HOME/config.toml" <<EOF
[source.crates-io]
replace-with = "rsproxy-sparse"

[source.rsproxy-sparse]
registry = "$CARGO_MIRROR_INDEX"
EOF
  say "已配置 Cargo 镜像：$CARGO_MIRROR_INDEX"
fi
# Prefer a modern MinGW gcc (Dev-C++ 4.9.x is too old for Rust's linker flags).
if [ -d "$HOME/scoop/apps/gcc/current/bin" ]; then
  export PATH="$HOME/scoop/apps/gcc/current/bin:$PATH"
fi
# Rust's GNU target needs a modern linker; point it at the newest available gcc.
if command -v cygpath >/dev/null 2>&1 && command -v gcc >/dev/null 2>&1; then
  GCC_PATH="$(command -v gcc)"
  case "$GCC_PATH" in
    /*)
      export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER="$(cygpath -w "$GCC_PATH")"
      # Rust ships its own libgcc_eh for the GNU target; add it to the search path.
      RUST_SELF_CONTAINED="$RUSTUP_HOME/toolchains/stable-x86_64-pc-windows-gnu/lib/rustlib/x86_64-pc-windows-gnu/lib/self-contained"
      [ -d "$RUST_SELF_CONTAINED" ] && export RUSTFLAGS="${RUSTFLAGS:-} -L native=$(cygpath -w "$RUST_SELF_CONTAINED")"
      ;;
  esac
fi
say "Rust $(rustc --version 2>/dev/null || echo ready) 就绪"

# ---------- 3. Install dependencies ----------
NPM_ARGS=(--no-audit --no-fund)
[ -n "${NPM_REGISTRY:-}" ] && NPM_ARGS+=(--registry "$NPM_REGISTRY")
say "安装后端依赖…"
(cd server && npm install "${NPM_ARGS[@]}")
say "安装前端依赖…"
(cd web && npm install "${NPM_ARGS[@]}")

# ---------- 4. Build frontend and paintboard ----------
say "构建前端 SPA…"
(cd web && npm run build)

say "编译冬日绘版后端（Rust，首次较慢）…"
(cd paintboard && cargo build --release)

say "安装完成！"
say "启动： bash start.sh   （或 cd server && npm start）"
say "首次打开 http://127.0.0.1:8000/ 注册的账号即为超级管理员。"
