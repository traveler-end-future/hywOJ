#!/usr/bin/env bash
# hywOJ one-click installer (Linux / macOS / Git Bash)
# Installs Node.js 22 LTS into the local .node directory (no sudo), then installs dependencies and builds the frontend.
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\033[1;36m[hywOJ]\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[hywOJ]\033[0m %s\n' "$*" >&2; exit 1; }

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
  ver="$(curl -fsSL --max-time 30 https://nodejs.org/dist/index.json \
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
  curl -fSL --retry 3 --max-time 600 "https://nodejs.org/dist/${ver}/node-${ver}-${pkg}" -o "$archive"
  tar -xf "$archive" -C "$LOCAL_NODE" --strip-components=1
  rm -f "$archive"
  export PATH="$LOCAL_NODE/bin:$LOCAL_NODE:$PATH"
else
  export PATH="$(dirname "$(command -v node)"):$PATH"
fi

node -v | grep -q '^v22\.' || fail "Node.js 22 未就绪，请检查网络后重试"
say "Node.js $(node -v) / npm $(npm -v) 就绪"

# ---------- 2. Install dependencies ----------
say "安装后端依赖…"
(cd server && npm install --no-audit --no-fund)
say "安装前端依赖…"
(cd web && npm install --no-audit --no-fund)

# ---------- 3. Build frontend ----------
say "构建前端 SPA…"
(cd web && npm run build)

say "安装完成！"
say "启动： bash start.sh   （或 cd server && npm start）"
say "首次打开 http://127.0.0.1:8000/ 注册的账号即为超级管理员。"
