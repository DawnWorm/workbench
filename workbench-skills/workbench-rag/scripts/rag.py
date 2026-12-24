#!/usr/bin/env python3
"""工作台 RAG 检索（只读）：status / retrieve。

只调用 GET /api/rag/status 与 POST /api/rag/retrieve，
不调用 wb_api.write()，因此不触发脚本层确认闸门。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "_shared"))
import wb_api  # noqa: E402

MAX_QUERY_CHARS = 500
MAX_KEYWORDS = 10
DEFAULT_TIMEOUT_S = 5.0
MIN_TIMEOUT_S = 1.0
MAX_TIMEOUT_S = 30.0


def split_csv(value: str | None) -> list[str]:
    if not value:
        return []
    return [item.strip() for item in value.split(",") if item.strip()]


def emit(value) -> None:
    print(json.dumps(value, ensure_ascii=False, indent=2))


def cmd_status(_args: argparse.Namespace) -> int:
    emit(wb_api.rag_status())
    return 0


def cmd_retrieve(args: argparse.Namespace) -> int:
    query = (args.query or "").strip()
    if not query:
        print("参数错误：--query 不能为空", file=sys.stderr)
        return 2
    if len(query) > MAX_QUERY_CHARS:
        print(f"参数错误：--query 不能超过 {MAX_QUERY_CHARS} 字符", file=sys.stderr)
        return 2
    keywords = split_csv(args.keywords)
    if len(keywords) > MAX_KEYWORDS:
        print(f"参数错误：--keywords 最多 {MAX_KEYWORDS} 项", file=sys.stderr)
        return 2
    if not 1 <= args.top <= 50:
        print("参数错误：--top 需在 1–50 之间", file=sys.stderr)
        return 2
    if not 1000 <= args.budget <= 32000:
        print("参数错误：--budget 需在 1000–32000 之间", file=sys.stderr)
        return 2
    timeout_s = float(args.timeout)
    if not MIN_TIMEOUT_S <= timeout_s <= MAX_TIMEOUT_S:
        print(
            f"参数错误：--timeout 需在 {MIN_TIMEOUT_S:g}–{MAX_TIMEOUT_S:g} 秒之间",
            file=sys.stderr,
        )
        return 2

    timeout_ms = int(round(timeout_s * 1000))
    payload: dict = {
        "query": query,
        "topK": args.top,
        "budgetChars": args.budget,
        "timeBudgetMs": timeout_ms,
    }
    if keywords:
        payload["keywords"] = keywords
    types = split_csv(args.types)
    if types:
        payload["types"] = types
    dirs = split_csv(args.dirs)
    if dirs:
        payload["dirs"] = dirs

    result = wb_api.rag_retrieve(payload)
    attempts = [timeout_ms]
    # 超时降级：放宽一倍时间再找一次（上限 30s），避免冷索引/大目录直接给出不完整结果
    if (
        isinstance(result, dict)
        and (result.get("degraded") or {}).get("code") == "timed_out"
        and timeout_ms < int(MAX_TIMEOUT_S * 1000)
    ):
        retry_ms = min(int(MAX_TIMEOUT_S * 1000), timeout_ms * 2)
        payload["timeBudgetMs"] = retry_ms
        attempts.append(retry_ms)
        result = wb_api.rag_retrieve(payload)
    if isinstance(result, dict):
        result["timeoutsMs"] = attempts
    emit(result)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="工作台 RAG 检索（只读）")
    sub = parser.add_subparsers(dest="command", required=True)

    status = sub.add_parser("status", help="查看索引 / OCR / 缓存状态")
    status.set_defaults(func=cmd_status)

    retrieve = sub.add_parser("retrieve", help="分块检索并输出 JSON")
    retrieve.add_argument("--query", required=True, help="查询串（1–500 字符）")
    retrieve.add_argument("--keywords", help="关键词，逗号分隔（优先于 query 解析，≤10 项）")
    retrieve.add_argument("--top", type=int, default=8, help="返回分块数（1–50，默认 8）")
    retrieve.add_argument("--budget", type=int, default=8000, help="字符预算（1000–32000，默认 8000）")
    retrieve.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT_S,
        help=f"检索时间预算（秒，{MIN_TIMEOUT_S:g}–{MAX_TIMEOUT_S:g}，默认 {DEFAULT_TIMEOUT_S:g}；超时会自动放宽一倍重试一次）",
    )
    retrieve.add_argument("--types", help="文件类型，逗号分隔（text,code,pdf,office,image）")
    retrieve.add_argument("--dirs", help="绝对目录，逗号分隔（默认目录子集）")
    retrieve.add_argument("--json", action="store_true", help="兼容开关：输出始终为 JSON")
    retrieve.set_defaults(func=cmd_retrieve)
    return parser


def main() -> int:
    args = build_parser().parse_args()
    try:
        return args.func(args)
    except wb_api.WbError as err:
        print(str(err), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
