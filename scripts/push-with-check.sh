#!/usr/bin/env bash
# WorkBench 安全推送脚本
# 用法：bash scripts/push-with-check.sh
#
# 行为：
#   1. 进入项目根目录
#   2. 检查是否存在未 commit 的改动（含 staged / unstaged / untracked）
#   3. 若有改动，弹出 macOS 对话框展示文件清单，必须点「确认推送」才继续
#   4. 无改动或用户确认后，git push origin <当前分支>
#
# 说明：非 macOS / 无图形界面时无法弹窗，直接中止，避免未经确认推送。

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

info() { printf '\033[36m[push]\033[0m %s\n' "$*"; }
err()  { printf '\033[31m[push]\033[0m %s\n' "$*" >&2; }

command -v git >/dev/null 2>&1 || { err "未找到 git"; exit 1; }
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || { err "当前目录不是 git 仓库: $ROOT"; exit 1; }

branch="$(git branch --show-current)"
if [ -z "$branch" ]; then
  err "当前处于 detached HEAD，无法确定推送分支"
  exit 1
fi

if ! git remote get-url origin >/dev/null 2>&1; then
  err "未配置 origin 远程仓库"
  exit 1
fi

status="$(git status --porcelain=v1)"
if [ -z "$status" ]; then
  info "工作区干净，直接推送 origin/$branch"
  exec git push origin "$branch"
fi

count="$(printf '%s\n' "$status" | wc -l | tr -d ' ')"
preview="$(printf '%s\n' "$status" | head -n 40)"
if [ "$count" -gt 40 ]; then
  preview="$preview
… 另有 $((count - 40)) 项未显示"
fi

if ! command -v osascript >/dev/null 2>&1; then
  err "检测到未提交改动，但当前环境无法弹出确认窗口（需要 macOS 图形界面）"
  printf '%s\n' "$status" >&2
  err "请先在终端提交或暂存改动，再重试推送"
  exit 1
fi

msg_file="$(mktemp "${TMPDIR:-/tmp}/workbench-push-XXXXXX")"
trap 'rm -f "$msg_file"' EXIT

{
  printf '检测到 %s 项未 commit 的改动：\n\n' "$count"
  printf '%s\n' "$preview"
  printf '\n继续推送会把当前分支 %s 推到 origin/%s。\n' "$branch" "$branch"
  printf '确认要继续吗？\n'
} >"$msg_file"

info "发现 $count 项未提交改动，等待二次确认…"

answer="$(osascript - "$msg_file" <<'APPLESCRIPT' 2>/dev/null || true
on run argv
  set msgFile to POSIX file (item 1 of argv) as alias
  set msg to do shell script "cat " & quoted form of (item 1 of argv)
  set r to display dialog msg buttons {"取消", "确认推送"} default button "取消" cancel button "取消" with title "WorkBench 推送确认" with icon caution
  return button returned of r
end run
APPLESCRIPT
)"

if [ "$answer" != "确认推送" ]; then
  info "已取消推送"
  exit 1
fi

info "已确认，推送 origin/$branch"
exec git push origin "$branch"
