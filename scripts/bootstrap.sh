#!/usr/bin/env bash
# 一键初始化：Node 版本 + pnpm 依赖 + Python(uv) 环境
# 用法：bash scripts/bootstrap.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "==> [1/3] 初始化 Node 版本（.nvmrc）"
# shellcheck source=lib/node-env.sh
. "$ROOT/scripts/lib/node-env.sh"
if ! workbench_use_node "$ROOT"; then
  echo "    未找到 .nvmrc 指定的 Node（$(cat .nvmrc 2>/dev/null || echo '未设置')）。"
  echo "    如已安装 nvm，请先执行：nvm install && nvm use"
  exit 1
fi

echo "==> [2/3] 安装 Node 依赖（pnpm）"
# 注：better-sqlite3 必须保持 >= 12：
#   1) v13 的 npm 包自带全平台 NAPI 预编译二进制（prebuilds/*.node），
#      安装时无需从 GitHub 下载，弱网/代理环境不会再出现 node-gyp 编译失败；
#   2) NAPI 二进制与 Node 版本解耦，Node 22（ABI 127）/ Node 24（ABI 137）通用，
#      不会再出现换 Node 版本后 ERR_DLOPEN_FAILED。
#   （v11.10.0 无 Node 24 预编译包，曾导致安装失败，勿回退。）
if command -v pnpm >/dev/null 2>&1; then
  pnpm install
else
  echo "    未检测到 pnpm，尝试 corepack 启用"
  corepack enable && corepack prepare pnpm@12.23.0 --activate && pnpm install
fi

echo "==> [3/3] 安装 Python 依赖（uv）"
if command -v uv >/dev/null 2>&1; then
  uv sync
else
  echo "    提示：未检测到 uv，跳过 Python 环境（如需 Python 工具链请先安装 uv）"
fi

echo ""
echo "✅ 初始化完成。启动开发："
echo "   后端 + 前端：pnpm dev"
echo "   仅后端：     pnpm dev:server"
echo "   仅前端：     pnpm dev:web"
