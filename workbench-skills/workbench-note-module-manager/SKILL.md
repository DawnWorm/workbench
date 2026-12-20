---
name: workbench-note-module-manager
description: 管理工作台笔记、笔记本与模块：列表、查看、新建、修改、删除，模块可启动/停止。写操作必须经 _shared/wb_api.py 的脚本层确认闸门。
version: 1.0.0
---

# 工作台笔记 / 笔记本 / 模块管理

通过工作台本地 API（默认 `http://127.0.0.1:8787`）管理三类实体。数据只落本机 SQLite，不进 git。

## 强制前置检查（每次写操作前）

1. 先 `list` 确认服务在线、名称不重复。
2. 写入前脚本会校验：
   - 笔记 / 笔记本：`name` 非空；`notebookId` 若填写必须存在于笔记本列表；
   - 模块：`name` 非空；`start/stop` 步骤里 `type=script-file` 的脚本路径必须存在，`cwd` 必须存在。
3. 路径缺失先修配置（可用 `workbench-doctor`），不要硬写（确需写入时显式 `--allow-missing-path`）。

## 确认闸门（脚本层强制）

新建 / 修改 / 删除 / 启动 / 停止全部经 `_shared/wb_api.py`：先打印变更计划 JSON，交互输入 `y`；删除需二次输入 `yes`；无头环境仅 `--yes` 或 `WB_CONFIRM=1` 放行；删除前由服务端自动把完整实体快照持久化到 `data/backups/`。**不要绕过 `wb_api.py` 直接 curl 写接口。**

## 用法

```bash
# 笔记
python scripts/note_module_manager.py notes list
python scripts/note_module_manager.py notes get <noteId>
python scripts/note_module_manager.py notes create --json note.json
python scripts/note_module_manager.py notes update <noteId> --json patch.json
python scripts/note_module_manager.py notes delete <noteId>

# 笔记本
python scripts/note_module_manager.py notebooks list
python scripts/note_module_manager.py notebooks create --json notebook.json
python scripts/note_module_manager.py notebooks update <notebookId> --json patch.json
python scripts/note_module_manager.py notebooks delete <notebookId>

# 模块
python scripts/note_module_manager.py modules list
python scripts/note_module_manager.py modules get <moduleId>
python scripts/note_module_manager.py modules create --json module.json
python scripts/note_module_manager.py modules update <moduleId> --json patch.json
python scripts/note_module_manager.py modules delete <moduleId>
python scripts/note_module_manager.py modules start <moduleId>
python scripts/note_module_manager.py modules stop <moduleId>
```

JSON 结构：笔记 `NoteInput`（`name/description/body/color/favorite/pinned/notebookId/executable`）、笔记本 `NotebookInput`（`name/color`）、模块 `ModuleInput`（`name/description/aliases/start/stop/healthChecks/openUrl/category`）。

## 输出约定

统一输出 JSON；确认取消退出码 2，接口错误退出码 1。删除前服务端会自动持久化备份，可通过 `python workbench-skills/_shared/restore.py list|restore <file>` 或设置页「最近删除」恢复。
