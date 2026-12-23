#!/usr/bin/env python3
"""工作台 API 封装 + 脚本层确认闸门。

所有技能脚本的写操作都必须经由本模块：
- 变更计划以 JSON 打印；
- 交互确认（input），危险操作（删除 / 覆盖 / 安装）二次确认；
- 无头环境仅在显式 `--yes` 或 `WB_CONFIRM=1` 时跳过确认，否则中止；
- 删除实体由服务端在删除前自动持久化备份到 data/backups，可通过 restore 命令恢复。

服务地址默认 http://127.0.0.1:8787，可用 WB_API_BASE 覆盖。
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import quote

# Windows 中文版默认 ANSI 代码页是 GBK：脚本被管道 / 工具捕获执行时，stdout 编码跟随 locale，
# 含中文的 JSON 会被写成 GBK 字节，消费端按 UTF-8 解码即乱码（交互式终端反而正常，容易漏测）。
# 这里在导入时统一强制 UTF-8，所有引用本模块的技能脚本自动生效（Python >= 3.7）。
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
    except (AttributeError, ValueError):
        pass

BASE_URL = os.environ.get("WB_API_BASE", "http://127.0.0.1:8787").rstrip("/")


class WbError(RuntimeError):
    """接口调用失败（HTTP / 连接错误）。"""


class ConfirmAborted(RuntimeError):
    """确认闸门未通过（用户取消 / 非交互环境未显式确认）。"""


# ---------------- HTTP ----------------

def request(method: str, path: str, body=None, timeout: int = 120):
    url = BASE_URL + path
    data = None
    headers = {"Accept": "application/json"}
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")
        try:
            payload = json.loads(detail)
            msg = payload.get("message") or detail
        except ValueError:
            msg = detail
        raise WbError(f"{method} {path} -> HTTP {e.code}: {msg}") from e
    except urllib.error.URLError as e:
        raise WbError(
            f"无法连接工作台服务 {BASE_URL}（{e.reason}）；请先启动工作台（pnpm dev）"
        ) from e


# ---------------- 确认闸门 ----------------

def headless_confirmed(argv=None) -> bool:
    """无头环境显式确认：--yes 或 WB_CONFIRM=1。"""
    args = sys.argv[1:] if argv is None else argv
    return "--yes" in args or os.environ.get("WB_CONFIRM") == "1"


def confirm(plan: dict, danger: bool = False, argv=None) -> None:
    """打印变更计划并确认；未确认即抛 ConfirmAborted，绝不发请求。"""
    print(json.dumps(plan, ensure_ascii=False, indent=2))
    if headless_confirmed(argv):
        print("[确认闸门] 已通过 headless 显式确认（--yes / WB_CONFIRM=1）")
        return
    if not sys.stdin.isatty():
        raise ConfirmAborted(
            "当前环境不可交互；如需无头执行请显式传 --yes 或设置 WB_CONFIRM=1"
        )
    answer = input("确认执行以上变更？输入 y 继续：").strip().lower()
    if answer not in ("y", "yes"):
        raise ConfirmAborted("用户取消")
    if danger:
        again = input("危险操作（删除 / 覆盖 / 安装），请再次输入 yes 确认：").strip().lower()
        if again != "yes":
            raise ConfirmAborted("用户取消（二次确认未通过）")


def write(action: str, method: str, path: str, body=None, danger: bool = False, argv=None):
    """确认后执行写请求（所有写操作的唯一出口）。"""
    plan = {"action": action, "method": method, "path": path}
    if body is not None:
        plan["body"] = body
    confirm(plan, danger=danger, argv=argv)
    return request(method, path, body)


# ---------------- 删除备份 / 最近删除 ----------------

def list_backups():
    """列出持久化备份（data/backups），按删除时间倒序。"""
    return request("GET", "/api/backups")


def restore_backup_file(file: str, argv=None):
    """按服务端备份文件名恢复（POST 重新创建，生成新 id）。"""
    return write(
        "restore_backup", "POST", f"/api/backups/{quote(file, safe='')}/restore", None, argv=argv
    )


def restore_backup_record(record: dict, argv=None):
    """按备份 JSON 内容恢复（POST 重新创建，生成新 id）。"""
    return write("restore_backup", "POST", "/api/backups/restore", record, argv=argv)


# ---------------- 工具 ----------------

def list_tools():
    return request("GET", "/api/tools")


def get_tool(tool_id: str):
    return request("GET", f"/api/tools/{tool_id}")


def create_tool(payload: dict, argv=None):
    return write("create_tool", "POST", "/api/tools", payload, argv=argv)


def update_tool(tool_id: str, payload: dict, argv=None):
    return write("update_tool", "PUT", f"/api/tools/{tool_id}", payload, argv=argv)


def delete_tool(tool_id: str, argv=None):
    return write("delete_tool", "DELETE", f"/api/tools/{tool_id}", None, danger=True, argv=argv)


def execute_tool(tool_id: str, args: dict | None = None, argv=None):
    return write(
        "execute_tool", "POST", f"/api/tools/{tool_id}/execute", {"args": args or {}}, argv=argv
    )


def get_tool_run(run_id: str):
    return request("GET", f"/api/tools/runs/{run_id}")


# ---------------- 流水线 ----------------

def list_pipelines():
    return request("GET", "/api/pipelines")


def get_pipeline(pipeline_id: str):
    return request("GET", f"/api/pipelines/{pipeline_id}")


def create_pipeline(payload: dict, argv=None):
    return write("create_pipeline", "POST", "/api/pipelines", payload, argv=argv)


def update_pipeline(pipeline_id: str, payload: dict, argv=None):
    return write("update_pipeline", "PUT", f"/api/pipelines/{pipeline_id}", payload, argv=argv)


def delete_pipeline(pipeline_id: str, argv=None):
    return write("delete_pipeline", "DELETE", f"/api/pipelines/{pipeline_id}", None, danger=True, argv=argv)


def execute_pipeline(pipeline_id: str, args: dict | None = None, argv=None):
    return write(
        "execute_pipeline", "POST", f"/api/pipelines/{pipeline_id}/execute", {"args": args or {}}, argv=argv
    )


def get_pipeline_run(run_id: str):
    return request("GET", f"/api/pipelines/runs/{run_id}")


# ---------------- 笔记 / 笔记本 ----------------

def list_notes():
    return request("GET", "/api/notes")


def get_note(note_id: str):
    return request("GET", f"/api/notes/{note_id}")


def create_note(payload: dict, argv=None):
    return write("create_note", "POST", "/api/notes", payload, argv=argv)


def update_note(note_id: str, payload: dict, argv=None):
    return write("update_note", "PUT", f"/api/notes/{note_id}", payload, argv=argv)


def delete_note(note_id: str, argv=None):
    return write("delete_note", "DELETE", f"/api/notes/{note_id}", None, danger=True, argv=argv)


def list_notebooks():
    return request("GET", "/api/notebooks")


def create_notebook(payload: dict, argv=None):
    return write("create_notebook", "POST", "/api/notebooks", payload, argv=argv)


def update_notebook(notebook_id: str, payload: dict, argv=None):
    return write("update_notebook", "PUT", f"/api/notebooks/{notebook_id}", payload, argv=argv)


def delete_notebook(notebook_id: str, argv=None):
    return write("delete_notebook", "DELETE", f"/api/notebooks/{notebook_id}", None, danger=True, argv=argv)


# ---------------- 模块 ----------------

def list_modules():
    return request("GET", "/api/modules")


def get_module(module_id: str):
    return request("GET", f"/api/modules/{module_id}")


def create_module(payload: dict, argv=None):
    return write("create_module", "POST", "/api/modules", payload, argv=argv)


def update_module(module_id: str, payload: dict, argv=None):
    return write("update_module", "PUT", f"/api/modules/{module_id}", payload, argv=argv)


def delete_module(module_id: str, argv=None):
    return write("delete_module", "DELETE", f"/api/modules/{module_id}", None, danger=True, argv=argv)


def start_module(module_id: str, argv=None):
    return write("start_module", "POST", f"/api/modules/{module_id}/start", None, argv=argv)


def stop_module(module_id: str, argv=None):
    return write("stop_module", "POST", f"/api/modules/{module_id}/stop", None, argv=argv)


# ---------------- 设置 / 运行时 ----------------

def get_settings():
    return request("GET", "/api/settings")


def save_settings(patch: dict, argv=None):
    return write("save_settings", "PUT", "/api/settings", patch, argv=argv)


def runtime_candidates(kind: str):
    return request("POST", "/api/runtime/candidates", {"kind": kind})


def list_apps(refresh: bool = False):
    suffix = "?refresh=1" if refresh else ""
    return request("GET", f"/api/apps{suffix}")


# ---------------- RAG 检索（只读，不走确认闸门） ----------------

def rag_status():
    """索引 / OCR / 缓存状态（GET /api/rag/status）。"""
    return request("GET", "/api/rag/status")


def rag_retrieve(payload: dict):
    """分块检索（POST /api/rag/retrieve）；只读，不触发 write() 确认闸门。"""
    return request("POST", "/api/rag/retrieve", payload)


# ---------------- 输出辅助 ----------------

def dump(value) -> None:
    print(json.dumps(value, ensure_ascii=False, indent=2))


def main_guard(fn):
    """统一异常出口：确认取消返回 2，接口失败返回 1。"""
    try:
        fn()
    except ConfirmAborted as e:
        print(f"[已中止] {e}", file=sys.stderr)
        raise SystemExit(2)
    except WbError as e:
        print(f"[接口错误] {e}", file=sys.stderr)
        raise SystemExit(1)
