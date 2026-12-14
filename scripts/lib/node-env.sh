#!/usr/bin/env bash
# WorkBench 统一 Node 环境解析（供 start/stop/restart/bootstrap 复用）
#
# 目标：按项目 .nvmrc 锁定 Node 版本，并直接使用该版本的 **全路径**，
#       让 node / npm / npx / pnpm 全部落在同一版本上。
#
# 为什么必须锁定：better-sqlite3 等原生模块的 .node 产物绑定 Node ABI
#   - Node 22 -> NODE_MODULE_VERSION 127
#   - Node 24 -> NODE_MODULE_VERSION 137
# 启动时的 Node 与编译时的 Node 不一致，会直接 ERR_DLOPEN_FAILED。
# 锁定版本可以彻底消除这种环境漂移（不依赖 shell 里 PATH 碰巧指向谁）。
#
# 用法：
#   . "$ROOT/scripts/lib/node-env.sh"
#   workbench_use_node "$ROOT" || exit 1

workbench_node_log() { printf '\033[36m[node]\033[0m %s\n' "$*" >&2; }
workbench_node_err() { printf '\033[31m[node]\033[0m %s\n' "$*" >&2; }

# 在 $NVM_DIR/versions/node 下挑选匹配 .nvmrc 的最高版本，输出其 bin 目录全路径
_workbench_find_nvm_bin() {
  local root="$1"
  local nvm_dir="${NVM_DIR:-$HOME/.nvm}"
  local want=""

  if [ -s "$root/.nvmrc" ]; then
    want="$(tr -d ' \t\r\n' < "$root/.nvmrc")"
    want="${want#v}"
  fi

  # 无法精确锁定的写法（lts/*、node、stable 等）交给回退逻辑
  case "$want" in
    ''|lts/*|lts|node|stable|current) return 1 ;;
  esac

  [ -d "$nvm_dir/versions/node" ] || return 1

  local d base ver
  local cands=""
  for d in "$nvm_dir"/versions/node/v*/; do
    [ -x "${d}bin/node" ] || continue
    base="$(basename "$d")"
    ver="${base#v}"
    case "$ver" in
      "$want"|"$want".*) cands="$cands$ver"$'\n' ;;
    esac
  done

  [ -n "$cands" ] || return 1

  # 语义化取最高版本（避免依赖 GNU sort -V）
  local best
  best="$(printf '%s' "$cands" | grep -v '^$' | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)"
  [ -n "$best" ] || return 1

  printf '%s\n' "$nvm_dir/versions/node/v$best/bin"
}

# 主入口：解析并激活 Node 环境。成功返回 0，失败返回 1
workbench_use_node() {
  local root="${1:-$(pwd)}"
  local bin=""

  bin="$(_workbench_find_nvm_bin "$root" 2>/dev/null || true)"

  if [ -n "$bin" ] && [ -x "$bin/node" ]; then
    # 强制把该版本放到 PATH 最前面：先移除已有同名条目，再前置。
    # 仅判断"是否已存在"是不够的——它可能排在系统 node 之后，会被抢先命中。
    local cleaned
    cleaned="$(printf '%s' "$PATH" | tr ':' '\n' | grep -v -x -F -- "$bin" | paste -s -d ':' -)"
    if [ -n "$cleaned" ]; then
      PATH="$bin:$cleaned"
    else
      PATH="$bin"
    fi
    export PATH
    export WORKBENCH_NODE_BIN="$bin"
    export WORKBENCH_NODE="$bin/node"

    local v abi
    v="$("$bin/node" -p 'process.version' 2>/dev/null)"
    abi="$("$bin/node" -p 'process.versions.modules' 2>/dev/null)"
    workbench_node_log "按 .nvmrc 锁定 Node ${v}（ABI ${abi}）"
  else
    # 回退：使用 PATH 上的 node（仅当 .nvmrc 无法精确匹配时）
    if ! command -v node >/dev/null 2>&1; then
      workbench_node_err "未找到 node，请先安装 Node.js 22+（可执行 bash scripts/bootstrap.sh）"
      return 1
    fi
    export WORKBENCH_NODE="$(command -v node)"
    export WORKBENCH_NODE_BIN="$(dirname "${WORKBENCH_NODE}")"
    local cur
    cur="$("${WORKBENCH_NODE}" -v 2>/dev/null || echo '未知')"
    workbench_node_log "警告：未能按 .nvmrc 锁定版本，回退到 PATH 上的 node ${cur}"
  fi

  local major node_ver
  major="$("${WORKBENCH_NODE}" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if [ "${major:-0}" -lt 22 ]; then
    node_ver="$("${WORKBENCH_NODE}" -v 2>/dev/null || echo '未知')"
    workbench_node_err "Node.js 版本过低（当前 ${node_ver}），需要 >= 22"
    return 1
  fi

  return 0
}

# 预检原生模块与当前 Node 的 ABI 是否匹配（只检测并报告，不改动任何产物）
# 用法：workbench_verify_native_modules "$ROOT"
workbench_verify_native_modules() {
  local root="$1"
  local pkg_dir="$root/apps/server"

  [ -d "$pkg_dir" ] || return 0

  if ( cd "$pkg_dir" && "$WORKBENCH_NODE" -e "require('better-sqlite3')" ) >/dev/null 2>&1; then
    return 0
  fi

  local abi
  abi="$("$WORKBENCH_NODE" -p 'process.versions.modules' 2>/dev/null || echo '?')"
  workbench_node_err "原生模块 better-sqlite3 无法在当前 Node 下加载（当前 ABI ${abi}）。"
  workbench_node_err "请用同一版本 Node 重建一次："
  workbench_node_err "  \"${WORKBENCH_NODE_BIN}/pnpm\" rebuild better-sqlite3"
  return 1
}
