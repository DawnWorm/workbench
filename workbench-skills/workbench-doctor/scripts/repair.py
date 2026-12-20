#!/usr/bin/env python3
"""工作台体检与修复：路径 / cwd / 解释器 / 应用标识扫描，检索候选修复，版本切换与下载安装。"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

SHARED = Path(__file__).resolve().parents[2] / "_shared"
sys.path.insert(0, str(SHARED))
import downloader  # noqa: E402
import wb_api  # noqa: E402

MAX_SEARCH_DEPTH = 4
SEARCH_ROOTS = [
    Path.home() / "Documents",
    Path.home() / "Downloads",
    Path.home() / "Desktop",
    Path.home() / "Projects",
    Path.cwd(),
]
SKIP_DIRS = {"node_modules", ".git", "Library", ".Trash", "dist", "build", ".cache"}


def _exists(path: str | None) -> bool:
    return bool(path) and Path(os.path.expanduser(path)).exists()


def _issue(level: str, kind: str, entity: dict, field: str, message: str) -> dict:
    return {
        "level": level,
        "kind": kind,
        "id": entity.get("id"),
        "name": entity.get("name"),
        "field": field,
        "message": message,
    }


def _scan_steps(issues: list[dict], kind: str, entity: dict, pipeline_name: str, pipeline: dict) -> None:
    for index, step in enumerate(pipeline.get("steps") or []):
        prefix = f"{pipeline_name}.steps[{index}]" if pipeline_name else f"steps[{index}]"
        label = step.get("name") or f"步骤 {index + 1}"
        if step.get("type") == "script-file" and not _exists(step.get("command")):
            issues.append(_issue("error", kind, entity, f"{prefix}.command", f"{label}：脚本路径不存在 {step.get('command')}"))
        cwd = step.get("cwd")
        if cwd and not _exists(cwd):
            issues.append(_issue("warn", kind, entity, f"{prefix}.cwd", f"{label}：cwd 不存在 {cwd}"))
        runtime = step.get("runtime") or {}
        interpreter = runtime.get("interpreter")
        if interpreter and not _exists(interpreter):
            issues.append(
                _issue("error", kind, entity, f"{prefix}.runtime.interpreter", f"{label}：解释器不存在 {interpreter}")
            )
        if runtime.get("kind") in ("python", "node", "java") and not interpreter:
            issues.append(
                _issue("warn", kind, entity, f"{prefix}.runtime", f"{label}：未指定解释器，将走系统探测")
            )


def scan(check_apps: bool = False) -> dict:
    issues: list[dict] = []
    tools = wb_api.list_tools() or []
    for tool in tools:
        if tool.get("type") == "file":
            path = (tool.get("file") or {}).get("path")
            if not path:
                issues.append(_issue("error", "tool", tool, "file.path", "文件工具缺少路径"))
            elif not _exists(path):
                issues.append(_issue("error", "tool", tool, "file.path", f"文件 / 目录不存在 {path}"))
        elif tool.get("type") == "app":
            if not (tool.get("app") or {}).get("appId"):
                issues.append(_issue("error", "tool", tool, "app.appId", "应用工具缺少 appId"))
        elif tool.get("type") == "bookmark":
            if not (tool.get("bookmark") or {}).get("url"):
                issues.append(_issue("error", "tool", tool, "bookmark.url", "书签工具缺少 url"))
        elif tool.get("type") == "command":
            command = tool.get("command") or {}
            _scan_steps(issues, "tool", tool, "start", command.get("start") or {})
            _scan_steps(issues, "tool", tool, "stop", command.get("stop") or {})

    modules = wb_api.list_modules() or []
    for module in modules:
        _scan_steps(issues, "module", module, "start", module.get("start") or {})
        _scan_steps(issues, "module", module, "stop", module.get("stop") or {})

    pipelines = wb_api.list_pipelines() or []
    tool_ids = {t.get("id") for t in tools}
    for pipeline in pipelines:
        for step_index, step in enumerate(pipeline.get("steps") or []):
            for script_index, script in enumerate(step.get("scripts") or []):
                prefix = f"steps[{step_index}].scripts[{script_index}]"
                if script.get("source") == "tool":
                    if script.get("toolId") not in tool_ids:
                        issues.append(
                            _issue("error", "pipeline", pipeline, f"{prefix}.toolId", "引用的工具不存在")
                        )
                elif script.get("source") == "inline":
                    inline = script.get("step") or {}
                    if inline.get("type") == "script-file" and not _exists(inline.get("command")):
                        issues.append(
                            _issue("error", "pipeline", pipeline, f"{prefix}.step.command", "内联脚本路径不存在")
                        )

    if check_apps:
        installed = {a.get("appId") for a in ((wb_api.list_apps() or {}).get("apps") or [])}
        for tool in tools:
            app_id = (tool.get("app") or {}).get("appId")
            if app_id and app_id not in installed:
                issues.append(_issue("warn", "tool", tool, "app.appId", f"本机未找到应用 {app_id}"))

    summary = {
        "error": sum(1 for i in issues if i["level"] == "error"),
        "warn": sum(1 for i in issues if i["level"] == "warn"),
    }
    return {"summary": summary, "issues": issues}


def find_candidates(name: str, limit: int = 20) -> list[str]:
    found: list[str] = []
    lowered = name.lower()

    def walk(root: Path, depth: int) -> None:
        if len(found) >= limit or depth > MAX_SEARCH_DEPTH or not root.exists():
            return
        try:
            entries = list(root.iterdir())
        except (PermissionError, OSError):
            return
        for entry in entries:
            if len(found) >= limit:
                return
            if entry.name in SKIP_DIRS:
                continue
            if entry.is_file() and lowered in entry.name.lower():
                found.append(str(entry))
            elif entry.is_dir():
                walk(entry, depth + 1)

    for root in SEARCH_ROOTS:
        walk(root, 0)
    return found


def _patch_path(kind: str, entity_id: str, path: str, step_index: int | None, pipeline_name: str) -> tuple[dict, dict]:
    """返回 (patch, diff)。patch 只含被修改的字段。"""
    if kind == "tool":
        tool = wb_api.get_tool(entity_id)
        if step_index is None:
            before = (tool.get("file") or {}).get("path")
            return {"file": {**(tool.get("file") or {}), "path": path}}, {"before": before, "after": path}
        command = tool.get("command") or {}
        target = (command.get(pipeline_name) or {}).get("steps") or []
        if step_index >= len(target):
            raise wb_api.WbError(f"步骤序号越界：{step_index}")
        before = target[step_index].get("command")
        steps = [dict(step) for step in target]
        steps[step_index]["command"] = path
        return { "command": {**command, pipeline_name: {**(command.get(pipeline_name) or {}), "steps": steps}} }, {
            "before": before,
            "after": path,
        }
    if kind == "module":
        module = wb_api.get_module(entity_id)
        pipeline = module.get(pipeline_name) or {}
        steps = [dict(step) for step in (pipeline.get("steps") or [])]
        if step_index is None or step_index >= len(steps):
            raise wb_api.WbError(f"步骤序号无效：{step_index}")
        before = steps[step_index].get("command")
        steps[step_index]["command"] = path
        return {pipeline_name: {**pipeline, "steps": steps}}, {"before": before, "after": path}
    raise wb_api.WbError(f"fix-path 暂不支持 kind={kind}")


def cmd_scan(args) -> None:
    wb_api.dump(scan(args.check_apps))


def cmd_find(args) -> None:
    wb_api.dump({"query": args.name, "candidates": find_candidates(args.name, args.limit)})


def cmd_fix_path(args) -> None:
    patch, diff = _patch_path(args.kind, args.id, args.path, args.step_index, args.pipeline)
    print(json.dumps({"diff": diff}, ensure_ascii=False, indent=2))
    if args.kind == "tool":
        wb_api.dump(wb_api.update_tool(args.id, patch))
    elif args.kind == "module":
        wb_api.dump(wb_api.update_module(args.id, patch))


def cmd_switch_runtime(args) -> None:
    candidates = (wb_api.runtime_candidates(args.kind) or {}).get("candidates") or []
    print(json.dumps({"kind": args.kind, "candidates": candidates}, ensure_ascii=False, indent=2))
    if not args.interpreter:
        print("[只读] 未指定 --interpreter，仅列出候选；确认后再切换", file=sys.stderr)
        return
    if not _exists(args.interpreter):
        print(f"[前置检查失败] 解释器不存在：{args.interpreter}", file=sys.stderr)
        raise SystemExit(1)
    settings = wb_api.get_settings() or {}
    runtime = settings.get("runtime") or {}
    patch = {"runtime": {"interpreters": {**(runtime.get("interpreters") or {}), args.kind: args.interpreter}}}
    wb_api.dump(wb_api.save_settings(patch))


def cmd_install(args) -> None:
    manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    try:
        result = downloader.install(manifest, Path(args.scope), argv=sys.argv[1:])
        wb_api.dump(result)
    except downloader.InstallError as e:
        print(f"[安装失败] {e}", file=sys.stderr)
        raise SystemExit(1)


def cmd_delete(args) -> None:
    print(json.dumps({"suggestion": "体检无其他修复手段时删除该实体（删除前自动备份）"}, ensure_ascii=False))
    if args.kind == "tool":
        wb_api.dump(wb_api.delete_tool(args.id))
    elif args.kind == "module":
        wb_api.dump(wb_api.delete_module(args.id))
    elif args.kind == "pipeline":
        wb_api.dump(wb_api.delete_pipeline(args.id))
    else:
        raise wb_api.WbError(f"不支持的 kind：{args.kind}")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="工作台体检与修复（写操作经确认闸门）")
    sub = parser.add_subparsers(dest="command", required=True)

    p_scan = sub.add_parser("scan", help="只读体检")
    p_scan.add_argument("--check-apps", action="store_true", help="额外校验应用标识是否在本机存在")
    p_scan.set_defaults(func=cmd_scan)

    p_find = sub.add_parser("find", help="按文件名检索候选路径（只读）")
    p_find.add_argument("--name", required=True)
    p_find.add_argument("--limit", type=int, default=20)
    p_find.set_defaults(func=cmd_find)

    p_fix = sub.add_parser("fix-path", help="修复脚本 / 文件路径")
    p_fix.add_argument("--kind", choices=["tool", "module"], required=True)
    p_fix.add_argument("--id", required=True)
    p_fix.add_argument("--path", required=True)
    p_fix.add_argument("--step-index", type=int)
    p_fix.add_argument("--pipeline", choices=["start", "stop"], default="start")
    p_fix.add_argument("--yes", action="store_true", help="无头环境显式确认")
    p_fix.set_defaults(func=cmd_fix_path)

    p_runtime = sub.add_parser("switch-runtime", help="切换运行时版本")
    p_runtime.add_argument("--kind", choices=["python", "node", "java"], required=True)
    p_runtime.add_argument("--interpreter", help="选定解释器绝对路径；缺省仅列候选")
    p_runtime.add_argument("--yes", action="store_true", help="无头环境显式确认")
    p_runtime.set_defaults(func=cmd_switch_runtime)

    p_install = sub.add_parser("install", help="白名单下载安装")
    p_install.add_argument("--manifest", required=True)
    p_install.add_argument("--scope", default=os.getcwd(), help="允许安装的项目根")
    p_install.add_argument("--yes", action="store_true", help="无头环境显式确认")
    p_install.set_defaults(func=cmd_install)

    p_delete = sub.add_parser("delete", help="建议删除（二次确认 + 自动备份）")
    p_delete.add_argument("--kind", choices=["tool", "module", "pipeline"], required=True)
    p_delete.add_argument("--id", required=True)
    p_delete.add_argument("--yes", action="store_true", help="无头环境显式确认")
    p_delete.set_defaults(func=cmd_delete)

    return parser


def main() -> None:
    args = build_parser().parse_args()
    wb_api.main_guard(lambda: args.func(args))


if __name__ == "__main__":
    main()
