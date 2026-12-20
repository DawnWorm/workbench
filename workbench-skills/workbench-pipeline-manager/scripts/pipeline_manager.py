#!/usr/bin/env python3
"""工作台流水线管理：列表 / 查看 / 新建 / 修改 / 删除 / 执行 / 执行状态。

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
    errors: list[str] = []
    warnings: list[str] = []
    if not payload.get("name"):
        errors.append("name 不能为空")
    steps = payload.get("steps") or []
    if not steps:
        errors.append("steps 不能为空")
    tool_ids = {t.get("id") for t in (wb_api.list_tools() or [])}
    for index, step in enumerate(steps, 1):
        scripts = step.get("scripts") or []
        if not scripts:
            errors.append(f"步骤 {index}（{step.get('name') or '未命名'}）缺少 scripts")
        for script_index, script in enumerate(scripts, 1):
            source = script.get("source")
            label = script.get("label") or f"脚本 {script_index}"
            if source == "tool":
                tool_id = script.get("toolId")
                if not tool_id:
                    errors.append(f"步骤 {index} / {label}：source=tool 缺少 toolId")
                elif tool_id not in tool_ids:
                    errors.append(f"步骤 {index} / {label}：引用的工具不存在（{tool_id}）")
            elif source == "inline":
                inline = script.get("step") or {}
                if not inline.get("command"):
                    errors.append(f"步骤 {index} / {label}：内联脚本缺少 step.command")
                if inline.get("type") == "script-file" and not _exists(inline.get("command")):
                    errors.append(f"步骤 {index} / {label}：脚本路径不存在（{inline.get('command')}）")
                cwd = inline.get("cwd")
                if cwd and not _exists(cwd):
                    warnings.append(f"步骤 {index} / {label}：cwd 不存在（{cwd}）")
            else:
                errors.append(f"步骤 {index} / {label}：source 只能是 tool 或 inline")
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
            print(f"[已跳过] {item}（--allow-missing-tool）", file=sys.stderr)


def cmd_list(_args) -> None:
    pipelines = wb_api.list_pipelines()
    wb_api.dump(
        [
            {
                "id": p.get("id"),
                "name": p.get("name"),
                "risk": p.get("risk"),
                "category": p.get("category"),
                "steps": len(p.get("steps") or []),
            }
            for p in pipelines
        ]
    )


def cmd_get(args) -> None:
    wb_api.dump(wb_api.get_pipeline(args.id))


def cmd_create(args) -> None:
    payload = load_json_arg(args.json)
    report_precheck(payload, args.allow_missing_tool)
    wb_api.dump(wb_api.create_pipeline(payload))


def cmd_update(args) -> None:
    payload = load_json_arg(args.json)
    merged = {**wb_api.get_pipeline(args.id), **payload}
    report_precheck(merged, args.allow_missing_tool)
    wb_api.dump(wb_api.update_pipeline(args.id, payload))


def cmd_delete(args) -> None:
    wb_api.dump(wb_api.delete_pipeline(args.id))


def cmd_execute(args) -> None:
    values = json.loads(args.args) if args.args else {}
    wb_api.dump(wb_api.execute_pipeline(args.id, values))


def cmd_run(args) -> None:
    wb_api.dump(wb_api.get_pipeline_run(args.run_id))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="工作台流水线管理（写操作经确认闸门）")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("list", help="列出全部流水线").set_defaults(func=cmd_list)

    p_get = sub.add_parser("get", help="查看单条流水线")
    p_get.add_argument("id")
    p_get.set_defaults(func=cmd_get)

    p_create = sub.add_parser("create", help="新建流水线")
    p_create.add_argument("--json", required=True, help="PipelineInput JSON 文件，'-' 表示 stdin")
    p_create.add_argument("--allow-missing-tool", action="store_true", help="跳过引用工具缺失检查")
    p_create.add_argument("--yes", action="store_true", help="无头环境显式确认")
    p_create.set_defaults(func=cmd_create)

    p_update = sub.add_parser("update", help="修改流水线")
    p_update.add_argument("id")
    p_update.add_argument("--json", required=True, help="Partial<PipelineInput> JSON 文件")
    p_update.add_argument("--allow-missing-tool", action="store_true", help="跳过引用工具缺失检查")
    p_update.add_argument("--yes", action="store_true", help="无头环境显式确认")
    p_update.set_defaults(func=cmd_update)

    p_delete = sub.add_parser("delete", help="删除流水线（二次确认 + 自动备份）")
    p_delete.add_argument("id")
    p_delete.add_argument("--yes", action="store_true", help="无头环境显式确认")
    p_delete.set_defaults(func=cmd_delete)

    p_exec = sub.add_parser("execute", help="执行流水线")
    p_exec.add_argument("id")
    p_exec.add_argument("--args", help="参数值 JSON")
    p_exec.add_argument("--yes", action="store_true", help="无头环境显式确认")
    p_exec.set_defaults(func=cmd_execute)

    p_run = sub.add_parser("run", help="查询执行状态（只读）")
    p_run.add_argument("run_id")
    p_run.set_defaults(func=cmd_run)

    return parser


def main() -> None:
    args = build_parser().parse_args()
    wb_api.main_guard(lambda: args.func(args))


if __name__ == "__main__":
    main()
