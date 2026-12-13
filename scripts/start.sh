#!/usr/bin/env bash
# WorkBeach 启动脚本（macOS / Linux）
# 用法：bash scripts/start.sh [--foreground]
#   --foreground  前台运行（日志直接输出到终端，Ctrl+C 退出）
#   默认：后台运行，日志写入 .run/*.log，PID 写入 .run/*.pid

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

RUN_DIR="$ROOT/.run"
mkdir -p "$RUN_DIR"

SERVER_PID_FILE="$RUN_DIR/server.pid"
WEB_PID_FILE="$RUN_DIR/web.pid"
SERVER_LOG="$RUN_DIR/server.log"
WEB_LOG="$RUN_DIR/web.log"

FOREGROUND=0
for arg in "$@"; do
  [ "$arg" = "--foreground" ] && FOREGROUND=1
done

info() { printf '\033[36m[start]\033[0m %s\n' "$*"; }
err()  { printf '\033[31m[start]\033[0m %s\n' "$*" >&2; }

# ---- Node 环境：按 .nvmrc 锁定版本，使用其全路径 ----
# shellcheck source=lib/node-env.sh
. "$ROOT/scripts/lib/node-env.sh"
workbeach_use_node "$ROOT" || exit 1

if ! command -v pnpm >/dev/null 2>&1; then
  err "未找到 pnpm，请先执行：npm i -g pnpm"
  exit 1
fi

if [ ! -d "$ROOT/node_modules" ]; then
  info "首次运行，安装依赖…"
  pnpm install
fi

# ---- 原生模块 ABI 预检（与当前 Node 是否匹配）----
workbeach_verify_native_modules "$ROOT" || exit 1

# ---- 端口预检（避免重复启动）----
port_in_use() {
  local port="$1"
  # 优先 lsof（macOS/Linux 常见），否则用 nc，再否则用 bash /dev/tcp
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

ALREADY=0
for p in 8787 5173; do
  if port_in_use "$p"; then
    info "端口 $p 已被占用（可能已在运行）"
    ALREADY=1
  fi
done
if [ "$ALREADY" = "1" ]; then
  info "如确认是遗留进程，请先执行：bash scripts/stop.sh"
fi

# ---- 启动 ----
if [ "$FOREGROUND" = "1" ]; then
  info "前台启动（Ctrl+C 退出）"
  info "后端 http://127.0.0.1:8787  ·  前端 http://127.0.0.1:5173"
  exec pnpm dev
fi

# 后台启动：优先 setsid 让进程脱离当前会话（关终端不退出），否则用 nohup
spawn_bg() {
  local log="$1" pidfile="$2" script="$3"
  if command -v setsid >/dev/null 2>&1; then
    setsid nohup bash -c "$script" >"$log" 2>&1 &
  else
    nohup bash -c "$script" >"$log" 2>&1 &
  fi
  echo $! >"$pidfile"
}

info "后台启动后端…"
spawn_bg "$SERVER_LOG" "$SERVER_PID_FILE" "pnpm dev:server"

info "后台启动前端…"
spawn_bg "$WEB_LOG" "$WEB_PID_FILE" "pnpm dev:web"

# ---- 等待就绪 ----
wait_http() {
  local url="$1" name="$2" tries="${3:-60}"
  local i=0
  while [ "$i" -lt "$tries" ]; do
    if curl -fsS --max-time 2 "$url" >/dev/null 2>&1; then
      return 0
    fi
    i=$((i + 1))
    sleep 0.5
  done
  return 1
}

info "等待后端就绪…"
if wait_http "http://127.0.0.1:8787/health" "后端" 120; then
  info "后端已就绪"
else
  err "后端启动超时，请查看日志：$SERVER_LOG"
  exit 1
fi

info "等待前端就绪…"
if wait_http "http://127.0.0.1:5173/" "前端" 120; then
  info "前端已就绪"
else
  err "前端启动超时，请查看日志：$WEB_LOG"
  exit 1
fi

cat <<EOF

  工作台已启动 ✓

  前端    http://127.0.0.1:5173
  后端    http://127.0.0.1:8787
  日志    $RUN_DIR/*.log
  停止    bash scripts/stop.sh

EOF
