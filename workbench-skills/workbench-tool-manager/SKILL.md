---
name: workbench-tool-manager
description: 管理工作台工具（命令 / 文件 / 系统应用 / 书签）：列表、查看、新建、修改、删除、执行。写操作必须经 _shared/wb_api.py 的脚本层确认闸门。
version: 1.0.0
---

# 工作台工具管理

通过工作台本地 API（默认 `http://127.0.0.1:8787`）管理工具实体。数据只落本机 SQLite，不进 git。

## 强制前置检查（每次写操作前）

1. 先跑 `python scripts/tool_manager.py list` 确认工作台服务在线、实体不重名。
2. 写入前脚本会校验：
   - `type=file`：`file.path` 必填且文件/目录存在；
   - `type=bookmark`：`bookmark.url` 必须是 http(s) 地址；
   - `type=app`：`app.appId` 必填；
   - `type=command`：`command.start.steps` 非空，`type=script-file` 的脚本路径必须存在，`cwd` 必须存在。
3. 路径/解释器缺失属于配置问题：先修配置或改用 `workbench-doctor`，不要跳过检查硬写（确需写入时显式 `--allow-missing-path` 并在回复中说明）。

## 确认闸门（脚本层强制）

所有写操作（新建 / 修改 / 删除 / 执行）都经由 `_shared/wb_api.py`：

- 先打印变更计划 JSON；
- 交互环境必须输入 `y` 确认；
- 删除属于危险操作，需要第二次输入 `yes`；
- 无头环境只有显式 `--yes` 或 `WB_CONFIRM=1` 才放行，否则中止；
- 删除由服务端在删除前自动把完整实体快照持久化到 `data/backups/`，可通过 `python workbench-skills/_shared/restore.py list|restore <file>` 或设置页「最近删除」恢复（恢复会创建新 id）。

**不要绕过 `wb_api.py` 直接 curl 写接口。**

## 用法

```bash
python scripts/tool_manager.py list
python scripts/tool_manager.py get <toolId>
python scripts/tool_manager.py create --json tool.json      # '-' 表示从 stdin 读取
python scripts/tool_manager.py update <toolId> --json patch.json
python scripts/tool_manager.py delete <toolId>
python scripts/tool_manager.py execute <toolId> --args '{"port":"8080"}'
python scripts/tool_manager.py runs <toolId>                # 最近执行记录（只读）
```

`create/update` 的 JSON 即 `ToolInput`：`name`、`description`、`type`、`aliases`、`category`、`risk`、`command|file|app|bookmark`。

## 输出约定

脚本统一输出 JSON；确认取消退出码 2，接口错误退出码 1。把关键结果（实体 id、执行 runId）原样反馈给用户。

删除后如需恢复：`python workbench-skills/_shared/restore.py list` 查看备份，`restore <file>` 按备份重新创建（写操作仍走确认闸门）。
