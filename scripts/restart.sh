#!/usr/bin/env bash
# WorkBeach 重启脚本（macOS / Linux）
# 用法：bash scripts/restart.sh [--foreground]
#   等价于 stop.sh 后再 start.sh；会等待端口释放再启动

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

info() { printf '\033[36m[restart]\033[0m %s\n' "$*"; }
err()  { printf '\033[31m[restart]\033[0m %s\n' "$*" >&2; }

# Node 环境与 start 保持一致（解析失败不阻断重启流程）
if [ -f "$ROOT/scripts/lib/node-env.sh" ]; then
  # shellcheck source=lib/node-env.sh
  . "$ROOT/scripts/lib/node-env.sh"
  workbeach_use_node "$ROOT" || true
fi

# ---- 1. 停止 ----
info "停止现有服务…"
if ! bash "$ROOT/scripts/stop.sh"; then
  err "停止过程报错，仍尝试继续启动"
fi

# ---- 2. 等待端口释放（最多 10 秒）----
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

info "等待端口释放…"
i=0
while [ "$i" -lt 20 ]; do
  BUSY=0
  for p in 8787 5173; do
    port_in_use "$p" && BUSY=1
  done
  [ "$BUSY" = "0" ] && break
  sleep 0.5
  i=$((i + 1))
done

if [ "$i" -ge 20 ]; then
  err "端口仍被占用（8787/5173），可能有其他程序占用，请手动检查"
  exit 1
fi

# ---- 3. 启动 ----
info "重新启动…"
exec bash "$ROOT/scripts/start.sh" "$@"
