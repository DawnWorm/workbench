#!/usr/bin/env python3
"""工作台工具管理：列表 / 查看 / 新建 / 修改 / 删除 / 执行。

写操作全部经 _shared/wb_api.py 的确认闸门；本脚本只做参数装配与前置检查。
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "_shared"))
import wb_api  # noqa: E402


def load_json_arg(value: str):
    if value == "-":
        return json.load(sys.stdin)
    return json.loads(Path(value).read_text(encoding="utf-8"))


def _exists(path: str | None) -> bool:
    return bool(path) and Path(os.path.expanduser(path)).exists()


def precheck(payload: dict) -> tuple[list[str], list[str]]:
    """返回 (错误, 警告)。错误会阻止写入，警告仅提示。"""
    errors: list[str] = []
    warnings: list[str] = []
    tool_type = payload.get("type")
    if not payload.get("name"):
        errors.append("name 不能为空")
    if tool_type == "file":
        path = (payload.get("file") or {}).get("path")
        if not path:
            errors.append("file.path 不能为空")
        elif not _exists(path):
            errors.append(f"文件 / 目录不存在：{path}")
    elif tool_type == "bookmark":
        url = (payload.get("bookmark") or {}).get("url")
        if not url or not str(url).startswith(("http://", "https://")):
            errors.append("bookmark.url 必须是 http(s) 地址")
    elif tool_type == "app":
        if not (payload.get("app") or {}).get("appId"):
            errors.append("app.appId 不能为空")
    elif tool_type == "command":
        start = (payload.get("command") or {}).get("start") or {}
        steps = start.get("steps") or []
        if not steps:
            errors.append("command.start.steps 不能为空")
        for index, step in enumerate(steps, 1):
            if step.get("type") == "script-file":
                path = step.get("command")
                if not _exists(path):
                    errors.append(f"步骤 {index} 脚本路径不存在：{path}")
            cwd = step.get("cwd")
            if cwd and not _exists(cwd):
                warnings.append(f"步骤 {index} cwd 不存在：{cwd}")
            runtime = step.get("runtime") or {}
            if runtime.get("kind") in ("python", "node", "java") and not runtime.get("interpreter"):
                warnings.append(f"步骤 {index} 使用 {runtime.get('kind')} 但未指定解释器，将走系统探测")
    else:
        errors.append(f"未知工具类型：{tool_type}")
    return errors, warnings


def report_precheck(payload: dict, allow_missing: bool) -> None:
    errors, warnings = precheck(payload)
    for item in warnings:
        print(f"[警告] {item}", file=sys.stderr)
    if errors and not allow_missing:
        for item in errors:
            print(f"[前置检查失败] {item}", file=sys.stderr)
        raise SystemExit(1)
    if errors and allow_missing:
        for item in errors:
            print(f"[已跳过] {item}（--allow-missing-path）", file=sys.stderr)


def cmd_list(_args) -> None:
    tools = wb_api.list_tools()
    wb_api.dump(
        [
            {
                "id": t.get("id"),
                "name": t.get("name"),
                "type": t.get("type"),
                "category": t.get("category"),
                "risk": t.get("risk"),
            }
            for t in tools
        ]
    )


def cmd_get(args) -> None:
    wb_api.dump(wb_api.get_tool(args.id))


def cmd_create(args) -> None:
    payload = load_json_arg(args.json)
    report_precheck(payload, args.allow_missing_path)
    wb_api.dump(wb_api.create_tool(payload))


def cmd_update(args) -> None:
    payload = load_json_arg(args.json)
    current = wb_api.get_tool(args.id)
    merged = {**current, **payload}
    report_precheck(merged, args.allow_missing_path)
    wb_api.dump(wb_api.update_tool(args.id, payload))


def cmd_delete(args) -> None:
    wb_api.dump(wb_api.delete_tool(args.id))


def cmd_execute(args) -> None:
    values = json.loads(args.args) if args.args else {}
    wb_api.dump(wb_api.execute_tool(args.id, values))


def cmd_runs(args) -> None:
    wb_api.dump(wb_api.request("GET", f"/api/tools/{args.id}/runs?limit={args.limit}"))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="工作台工具管理（写操作经确认闸门）")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("list", help="列出全部工具").set_defaults(func=cmd_list)

    p_get = sub.add_parser("get", help="查看单个工具")
    p_get.add_argument("id")
    p_get.set_defaults(func=cmd_get)

    p_create = sub.add_parser("create", help="新建工具")
    p_create.add_argument("--json", required=True, help="ToolInput JSON 文件，'-' 表示 stdin")
    p_create.add_argument("--allow-missing-path", action="store_true", help="跳过路径缺失检查")
    p_create.add_argument("--yes", action="store_true", help="无头环境显式确认")
    p_create.set_defaults(func=cmd_create)

    p_update = sub.add_parser("update", help="修改工具")
    p_update.add_argument("id")
    p_update.add_argument("--json", required=True, help="Partial<ToolInput> JSON 文件，'-' 表示 stdin")
    p_update.add_argument("--allow-missing-path", action="store_true", help="跳过路径缺失检查")
    p_update.add_argument("--yes", action="store_true", help="无头环境显式确认")
    p_update.set_defaults(func=cmd_update)

    p_delete = sub.add_parser("delete", help="删除工具（二次确认 + 自动备份）")
    p_delete.add_argument("id")
    p_delete.add_argument("--yes", action="store_true", help="无头环境显式确认")
    p_delete.set_defaults(func=cmd_delete)

    p_exec = sub.add_parser("execute", help="执行工具")
    p_exec.add_argument("id")
    p_exec.add_argument("--args", help="参数值 JSON，如 '{\"port\":\"8080\"}'")
    p_exec.add_argument("--yes", action="store_true", help="无头环境显式确认")
    p_exec.set_defaults(func=cmd_execute)

    p_runs = sub.add_parser("runs", help="最近执行记录（只读）")
    p_runs.add_argument("id")
    p_runs.add_argument("--limit", type=int, default=20)
    p_runs.set_defaults(func=cmd_runs)

    return parser


def main() -> None:
    args = build_parser().parse_args()
    wb_api.main_guard(lambda: args.func(args))


if __name__ == "__main__":
    main()
