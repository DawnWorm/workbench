#!/usr/bin/env python3
"""工作台执行编排：目标 → 计划（一致性 / 风险 / 是否新建）→ 确认 → 执行。"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "_shared"))
import wb_api  # noqa: E402


def tokenize(goal: str) -> list[str]:
    parts = [p for p in re.split(r"[\s,，。;；/、]+", goal) if p]
    # 整句也作为一个匹配项，提升「完整短语命中」的权重
    return list(dict.fromkeys([goal.strip(), *parts]))


def _blob(entity: dict) -> str:
    fields = [
        entity.get("name") or "",
        entity.get("description") or "",
        entity.get("category") or "",
        " ".join(entity.get("aliases") or []),
    ]
    return " ".join(fields).lower()


def build_matches(goal: str) -> list[dict]:
    tokens = [t.lower() for t in tokenize(goal)]
    matches: list[dict] = []

    def add(kind: str, entity: dict, executable: bool) -> None:
        blob = _blob(entity)
        hits = [t for t in tokens if t and t in blob]
        if not hits:
            return
        matches.append(
            {
                "kind": kind,
                "id": entity.get("id"),
                "name": entity.get("name"),
                "risk": entity.get("risk"),
                "score": len(hits),
                "hits": hits,
                "executable": executable,
                "consistency": f"命中关键词：{'、'.join(hits)}",
                "createNew": False,
            }
        )

    for tool in wb_api.list_tools() or []:
        add("tool", tool, True)
    for pipeline in wb_api.list_pipelines() or []:
        add("pipeline", pipeline, True)
    for note in wb_api.list_notes() or []:
        add("note", note, False)

    matches.sort(key=lambda m: (m["score"], m["executable"]), reverse=True)
    return matches


def make_plan(goal: str) -> dict:
    matches = build_matches(goal)
    top = [m for m in matches if m["executable"]][:5]
    notes = []
    if not top:
        notes.append("未找到匹配的可执行实体；建议用 workbench-pipeline-manager 新建流水线后再执行")
    else:
        notes.append("优先复用现成实体；如需调整步骤，请先用对应 manager 修改")
    return {
        "goal": goal,
        "decision": "use_existing" if top else "need_new_pipeline",
        "matches": top,
        "notes": notes,
        "createNew": not top,
    }


def cmd_plan(args) -> None:
    wb_api.dump(make_plan(args.goal))


def cmd_status(args) -> None:
    wb_api.dump(wb_api.get_pipeline_run(args.run))


def _run_tool(tool_id: str, values: dict) -> None:
    tool = wb_api.get_tool(tool_id)
    plan = {
        "goal": f"执行工具 {tool.get('name')}",
        "steps": [{"kind": "tool", "id": tool_id, "name": tool.get("name"), "risk": tool.get("risk")}],
        "consistency": "用户显式指定该工具",
        "createNew": False,
    }
    wb_api.confirm(plan, argv=sys.argv[1:])
    wb_api.dump(wb_api.execute_tool(tool_id, values))


def _run_pipeline(pipeline_id: str, values: dict) -> None:
    pipeline = wb_api.get_pipeline(pipeline_id)
    plan = {
        "goal": f"执行流水线 {pipeline.get('name')}",
        "steps": [
            {"kind": "pipeline", "id": pipeline_id, "name": pipeline.get("name"), "risk": pipeline.get("risk")}
        ],
        "consistency": "用户显式指定该流水线",
        "createNew": False,
    }
    wb_api.confirm(plan, argv=sys.argv[1:])
    wb_api.dump(wb_api.execute_pipeline(pipeline_id, values))


def cmd_run(args) -> None:
    values = json.loads(args.args) if args.args else {}
    if args.tool:
        _run_tool(args.tool, values)
        return
    if args.pipeline:
        _run_pipeline(args.pipeline, values)
        return
    if not args.goal:
        print("[参数错误] 需要 --goal 或 --tool / --pipeline", file=sys.stderr)
        raise SystemExit(1)
    plan = make_plan(args.goal)
    if plan["decision"] == "need_new_pipeline":
        wb_api.dump(plan)
        print("[未执行] 没有匹配的现成实体；请先新建流水线", file=sys.stderr)
        raise SystemExit(1)
    best = plan["matches"][0]
    plan["selected"] = best
    wb_api.confirm(plan, argv=sys.argv[1:])
    if best["kind"] == "tool":
        wb_api.dump(wb_api.execute_tool(best["id"], values))
    elif best["kind"] == "pipeline":
        wb_api.dump(wb_api.execute_pipeline(best["id"], values))
    else:
        print(f"[未执行] {best['kind']} 类型不可直接执行", file=sys.stderr)
        raise SystemExit(1)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="工作台执行编排（确认后执行）")
    sub = parser.add_subparsers(dest="command", required=True)

    p_plan = sub.add_parser("plan", help="生成执行计划（只读）")
    p_plan.add_argument("--goal", required=True)
    p_plan.set_defaults(func=cmd_plan)

    p_run = sub.add_parser("run", help="确认后执行")
    p_run.add_argument("--goal")
    p_run.add_argument("--tool")
    p_run.add_argument("--pipeline")
    p_run.add_argument("--args", help="参数值 JSON")
    p_run.add_argument("--yes", action="store_true", help="无头环境显式确认")
    p_run.set_defaults(func=cmd_run)

    p_status = sub.add_parser("status", help="查询流水线执行状态（只读）")
    p_status.add_argument("--run", required=True)
    p_status.set_defaults(func=cmd_status)

    return parser


def main() -> None:
    args = build_parser().parse_args()
    wb_api.main_guard(lambda: args.func(args))


if __name__ == "__main__":
    main()
