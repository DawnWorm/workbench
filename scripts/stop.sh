#!/usr/bin/env bash
# WorkBench 停止脚本（macOS / Linux）
# 用法：bash scripts/stop.sh

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

RUN_DIR="$ROOT/.run"
SERVER_PID_FILE="$RUN_DIR/server.pid"
WEB_PID_FILE="$RUN_DIR/web.pid"

# Node 环境与 start 保持一致（stop 本身不依赖 node，解析失败不阻断停止）
if [ -f "$ROOT/scripts/lib/node-env.sh" ]; then
  # shellcheck source=lib/node-env.sh
  . "$ROOT/scripts/lib/node-env.sh"
  workbench_use_node "$ROOT" || true
fi

info() { printf '\033[36m[stop]\033[0m %s\n' "$*"; }

# 结束一个 PID 及其子进程树
kill_tree() {
  local pid="$1" label="$2"
  if ! kill -0 "$pid" >/dev/null 2>&1; then
    return 1
  fi
  info "停止 $label (pid $pid)…"
  # 先尝试优雅终止整个进程组
  kill -TERM -"$pid" >/dev/null 2>&1 || kill -TERM "$pid" >/dev/null 2>&1 || true

  # 最多等 5 秒
  local i=0
  while kill -0 "$pid" >/dev/null 2>&1 && [ "$i" -lt 10 ]; do
    sleep 0.5
    i=$((i + 1))
  done

  if kill -0 "$pid" >/dev/null 2>&1; then
    info "强制结束 $label"
    kill -KILL -"$pid" >/dev/null 2>&1 || kill -KILL "$pid" >/dev/null 2>&1 || true
  fi
  return 0
}

STOPPED=0

for pair in "server:$SERVER_PID_FILE:后端" "web:$WEB_PID_FILE:前端"; do
  key="${pair%%:*}"
  rest="${pair#*:}"
  pidfile="${rest%%:*}"
  label="${rest#*:}"
  if [ -f "$pidfile" ]; then
    pid="$(cat "$pidfile" 2>/dev/null || true)"
    if [ -n "${pid:-}" ]; then
      if kill_tree "$pid" "$label"; then
        STOPPED=1
      fi
    fi
    rm -f "$pidfile"
  fi
done

# 兜底：按端口清理遗留进程
cleanup_port() {
  local port="$1" label="$2"
  if command -v lsof >/dev/null 2>&1; then
    local pids
    pids="$(lsof -nP -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
    if [ -n "$pids" ]; then
      info "清理端口 $port 上的遗留进程：$pids"
      # shellcheck disable=SC2086
      kill -TERM $pids >/dev/null 2>&1 || true
      sleep 1
      # shellcheck disable=SC2086
      kill -KILL $pids >/dev/null 2>&1 || true
      STOPPED=1
    fi
  fi
}

cleanup_port 8787 "后端"
cleanup_port 5173 "前端"

if [ "$STOPPED" = "1" ]; then
  info "已停止"
else
  info "没有发现正在运行的服务"
fi
