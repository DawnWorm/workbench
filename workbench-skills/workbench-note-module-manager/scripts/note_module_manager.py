#!/usr/bin/env python3
"""工作台笔记 / 笔记本 / 模块管理。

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


def precheck_note(payload: dict) -> list[str]:
    errors: list[str] = []
    if not payload.get("name"):
        errors.append("name 不能为空")
    notebook_id = payload.get("notebookId")
    if notebook_id:
        ids = {n.get("id") for n in (wb_api.list_notebooks() or [])}
        if notebook_id not in ids:
            errors.append(f"notebookId 不存在：{notebook_id}")
    return errors


def precheck_module(payload: dict) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    if not payload.get("name"):
        errors.append("name 不能为空")
    for pipeline_name in ("start", "stop"):
        pipeline = payload.get(pipeline_name) or {}
        for index, step in enumerate(pipeline.get("steps") or [], 1):
            if step.get("type") == "script-file" and not _exists(step.get("command")):
                errors.append(f"{pipeline_name} 步骤 {index} 脚本路径不存在：{step.get('command')}")
            cwd = step.get("cwd")
            if cwd and not _exists(cwd):
                warnings.append(f"{pipeline_name} 步骤 {index} cwd 不存在：{cwd}")
    return errors, warnings


def _guard_precheck(errors: list[str], allow_missing: bool) -> None:
    if errors and not allow_missing:
        for item in errors:
            print(f"[前置检查失败] {item}", file=sys.stderr)
        raise SystemExit(1)
    if errors:
        for item in errors:
            print(f"[已跳过] {item}（--allow-missing-path）", file=sys.stderr)


# ---------------- 笔记 ----------------

def notes_list(_args) -> None:
    wb_api.dump([{"id": n.get("id"), "name": n.get("name"), "notebookId": n.get("notebookId")} for n in wb_api.list_notes()])


def notes_get(args) -> None:
    wb_api.dump(wb_api.get_note(args.id))


def notes_create(args) -> None:
    payload = load_json_arg(args.json)
    _guard_precheck(precheck_note(payload), args.allow_missing_path)
    wb_api.dump(wb_api.create_note(payload))


def notes_update(args) -> None:
    payload = load_json_arg(args.json)
    _guard_precheck(precheck_note({**wb_api.get_note(args.id), **payload}), args.allow_missing_path)
    wb_api.dump(wb_api.update_note(args.id, payload))


def notes_delete(args) -> None:
    wb_api.dump(wb_api.delete_note(args.id))


# ---------------- 笔记本 ----------------

def notebooks_list(_args) -> None:
    wb_api.dump(wb_api.list_notebooks())


def notebooks_create(args) -> None:
    payload = load_json_arg(args.json)
    if not payload.get("name"):
        print("[前置检查失败] name 不能为空", file=sys.stderr)
        raise SystemExit(1)
    wb_api.dump(wb_api.create_notebook(payload))


def notebooks_update(args) -> None:
    payload = load_json_arg(args.json)
    wb_api.dump(wb_api.update_notebook(args.id, payload))


def notebooks_delete(args) -> None:
    wb_api.dump(wb_api.delete_notebook(args.id))


# ---------------- 模块 ----------------

def modules_list(_args) -> None:
    wb_api.dump(
        [
            {"id": m.get("id"), "name": m.get("name"), "category": m.get("category"), "openUrl": m.get("openUrl")}
            for m in wb_api.list_modules()
        ]
    )


def modules_get(args) -> None:
    wb_api.dump(wb_api.get_module(args.id))


def modules_create(args) -> None:
    payload = load_json_arg(args.json)
    errors, warnings = precheck_module(payload)
    for item in warnings:
        print(f"[警告] {item}", file=sys.stderr)
    _guard_precheck(errors, args.allow_missing_path)
    wb_api.dump(wb_api.create_module(payload))


def modules_update(args) -> None:
    payload = load_json_arg(args.json)
    errors, warnings = precheck_module({**wb_api.get_module(args.id), **payload})
    for item in warnings:
        print(f"[警告] {item}", file=sys.stderr)
    _guard_precheck(errors, args.allow_missing_path)
    wb_api.dump(wb_api.update_module(args.id, payload))


def modules_delete(args) -> None:
    wb_api.dump(wb_api.delete_module(args.id))


def modules_start(args) -> None:
    wb_api.dump(wb_api.start_module(args.id))


def modules_stop(args) -> None:
    wb_api.dump(wb_api.stop_module(args.id))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="工作台笔记 / 笔记本 / 模块管理（写操作经确认闸门）")
    groups = parser.add_subparsers(dest="group", required=True)

    notes = groups.add_parser("notes", help="笔记").add_subparsers(dest="command", required=True)
    notes.add_parser("list").set_defaults(func=notes_list)
    p = notes.add_parser("get"); p.add_argument("id"); p.set_defaults(func=notes_get)
    p = notes.add_parser("create"); p.add_argument("--json", required=True); p.add_argument("--allow-missing-path", action="store_true"); p.add_argument("--yes", action="store_true"); p.set_defaults(func=notes_create)
    p = notes.add_parser("update"); p.add_argument("id"); p.add_argument("--json", required=True); p.add_argument("--allow-missing-path", action="store_true"); p.add_argument("--yes", action="store_true"); p.set_defaults(func=notes_update)
    p = notes.add_parser("delete"); p.add_argument("id"); p.add_argument("--yes", action="store_true"); p.set_defaults(func=notes_delete)

    notebooks = groups.add_parser("notebooks", help="笔记本").add_subparsers(dest="command", required=True)
    notebooks.add_parser("list").set_defaults(func=notebooks_list)
    p = notebooks.add_parser("create"); p.add_argument("--json", required=True); p.add_argument("--yes", action="store_true"); p.set_defaults(func=notebooks_create)
    p = notebooks.add_parser("update"); p.add_argument("id"); p.add_argument("--json", required=True); p.add_argument("--yes", action="store_true"); p.set_defaults(func=notebooks_update)
    p = notebooks.add_parser("delete"); p.add_argument("id"); p.add_argument("--yes", action="store_true"); p.set_defaults(func=notebooks_delete)

    modules = groups.add_parser("modules", help="模块").add_subparsers(dest="command", required=True)
    modules.add_parser("list").set_defaults(func=modules_list)
    p = modules.add_parser("get"); p.add_argument("id"); p.set_defaults(func=modules_get)
    p = modules.add_parser("create"); p.add_argument("--json", required=True); p.add_argument("--allow-missing-path", action="store_true"); p.add_argument("--yes", action="store_true"); p.set_defaults(func=modules_create)
    p = modules.add_parser("update"); p.add_argument("id"); p.add_argument("--json", required=True); p.add_argument("--allow-missing-path", action="store_true"); p.add_argument("--yes", action="store_true"); p.set_defaults(func=modules_update)
    p = modules.add_parser("delete"); p.add_argument("id"); p.add_argument("--yes", action="store_true"); p.set_defaults(func=modules_delete)
    p = modules.add_parser("start"); p.add_argument("id"); p.add_argument("--yes", action="store_true"); p.set_defaults(func=modules_start)
    p = modules.add_parser("stop"); p.add_argument("id"); p.add_argument("--yes", action="store_true"); p.set_defaults(func=modules_stop)

    return parser


def main() -> None:
    args = build_parser().parse_args()
    wb_api.main_guard(lambda: args.func(args))


if __name__ == "__main__":
    main()
