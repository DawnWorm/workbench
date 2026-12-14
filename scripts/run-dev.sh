#!/usr/bin/env bash
# 在 .nvmrc 锁定的 Node 版本下执行任意命令
#
# 用于 package.json 的 dev / dev:server / dev:web，
# 避免直接 `pnpm dev` 时落到 PATH 上其它版本的 Node，
# 导致 better-sqlite3 等原生模块 ABI 不匹配（ERR_DLOPEN_FAILED）。
#
# 用法：bash scripts/run-dev.sh <命令> [参数...]

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# shellcheck source=lib/node-env.sh
. "$ROOT/scripts/lib/node-env.sh"
workbench_use_node "$ROOT" || exit 1
workbench_verify_native_modules "$ROOT" || exit 1

exec "$@"
