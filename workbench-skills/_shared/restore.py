#!/usr/bin/env python3
"""最近删除 / 恢复命令。

用法：
  python workbench-skills/_shared/restore.py list
  python workbench-skills/_shared/restore.py restore <备份文件名或本地 JSON 路径> [--yes]

说明：
- 备份由服务端删除路由统一写入 data/backups，持久保存；
- restore 会按备份 JSON 调用 POST /api/backups/restore 重新创建实体（生成新 id）；
- 写操作经过 wb_api.py 确认闸门，危险环境需交互确认或显式 --yes / WB_CONFIRM=1。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import wb_api  # noqa: E402


def cmd_list(_args) -> None:
    wb_api.dump(wb_api.list_backups())


def cmd_restore(args) -> None:
    target = Path(args.target).expanduser()
    if target.is_file():
        try:
            record = json.loads(target.read_text(encoding="utf-8"))
        except ValueError as err:
            raise SystemExit(f"备份 JSON 解析失败：{err}")
        result = wb_api.restore_backup_record(record, argv=sys.argv[1:])
    else:
        result = wb_api.restore_backup_file(args.target, argv=sys.argv[1:])
    wb_api.dump(result)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="查看最近删除备份并恢复实体（写操作经确认闸门）")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("list", help="列出服务端持久化备份").set_defaults(func=cmd_list)

    p_restore = sub.add_parser(
        "restore", help="按备份文件名（服务端 data/backups）或本地备份 JSON 路径恢复实体"
    )
    p_restore.add_argument("target", help="备份文件名，或本地备份 JSON 文件路径")
    p_restore.add_argument("--yes", action="store_true", help="无头环境显式确认")
    p_restore.set_defaults(func=cmd_restore)

    return parser


def main() -> None:
    args = build_parser().parse_args()
    wb_api.main_guard(lambda: args.func(args))


if __name__ == "__main__":
    main()
