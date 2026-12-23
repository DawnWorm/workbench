#!/usr/bin/env bash
# WorkBench 重装依赖 + 编译脚本（macOS / Linux）
# 用法：bash scripts/rebuild.sh [--restart]
#   --restart  编译完成后自动调用 restart.sh 重启服务（兼容 Windows 的 -Restart）
#
# 与 start.sh 的区别：
#   start.sh 是日常开发启动（dev 模式，tsx watch / vite 热更新），只在 node_modules
#   缺失时才做一次普通 pnpm install，不会执行 pnpm build。
#   本脚本用于环境修复 / 换 Node 版本 / 依赖或锁文件变更 / 需要产物编译时的一次性重建。

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

info() { printf '\033[36m[rebuild]\033[0m %s\n' "$*"; }
err()  { printf '\033[31m[rebuild]\033[0m %s\n' "$*" >&2; }
ok()   { printf '\033[32m[rebuild]\033[0m %s\n' "$*"; }

RESTART=0
for arg in "$@"; do
  case "$arg" in
    --restart|-Restart|-restart) RESTART=1 ;;
    -h|--help)
      echo "用法：bash scripts/rebuild.sh [--restart]"
      exit 0
      ;;
    *)
      err "未知参数：$arg"
      echo "用法：bash scripts/rebuild.sh [--restart]" >&2
      exit 1
      ;;
  esac
done

# ---- 前置检查：按 .nvmrc 锁定 Node（与 start/bootstrap 共用同一套逻辑）----
# shellcheck source=lib/node-env.sh
. "$ROOT/scripts/lib/node-env.sh"
workbench_use_node "$ROOT" || exit 1
NODE_VER="$("${WORKBENCH_NODE}" -v)"
info "Node ${NODE_VER} ✓（${WORKBENCH_NODE}）"

if ! command -v pnpm >/dev/null 2>&1; then
  COREPACK="$WORKBENCH_NODE_BIN/corepack"
  if [ ! -x "$COREPACK" ]; then
    err "未找到 pnpm，也未在锁定 Node 目录下找到 corepack；请先安装 Node.js 22+ 或 pnpm"
    exit 1
  fi
  info '未检测到 pnpm，尝试 corepack 启用'
  "$COREPACK" enable || { err 'corepack enable 失败'; exit 1; }
  "$COREPACK" prepare pnpm@12.23.0 --activate || { err 'corepack prepare 失败'; exit 1; }
fi
info "pnpm $(pnpm -v) ✓"

# ---- 端口检测：服务在跑时提醒先停，但不自动停，避免打断当前工作 ----
port_in_use() {
  local port="$1"
  if command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1 && return 0
    return 1
  fi
  if command -v nc >/dev/null 2>&1; then
    nc -z 127.0.0.1 "$port" >/dev/null 2>&1 && return 0
    return 1
  fi
  (exec 3<>"/dev/tcp/127.0.0.1/$port") >/dev/null 2>&1 && { exec 3>&-; return 0; }
  return 1
}

BUSY=0
for p in 8787 5173; do
  port_in_use "$p" && BUSY=1
done
if [ "$BUSY" = "1" ]; then
  info '检测到 8787/5173 端口被占用（服务可能正在运行），编译前建议先停止：bash scripts/stop.sh'
fi

# ---- 1/3 重装依赖 ----
# --force：忽略本地缓存，强制重新获取并链接所有依赖（node_modules 已存在也会重来）。
info '重装依赖（pnpm install --force）…'
pnpm install --force || { err '依赖重装失败'; exit 1; }
ok '依赖重装完成'

# ---- 2/3 编译 ----
# pnpm build = pnpm -r build：server 走 tsc，web 走 tsc -b && vite build。
info '编译（pnpm build）…'
pnpm build || { err '编译失败'; exit 1; }
ok '编译完成'

# ---- 3/3 原生模块 ABI 预检 ----
# 保证 better-sqlite3 等原生模块能被当前锁定的 Node 正常加载。
workbench_verify_native_modules "$ROOT" || exit 1

# ---- 可选：重启服务 ----
if [ "$RESTART" = "1" ]; then
  info '重启服务…'
  bash "$ROOT/scripts/restart.sh"
  exit $?
fi

echo ""
ok '重装依赖 + 编译完成。'
echo '  启动：bash scripts/start.sh   重启：bash scripts/restart.sh'
echo ""
