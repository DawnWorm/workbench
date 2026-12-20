---
name: workbench-pipeline-manager
description: 管理工作台流水线：列表、查看、新建、修改、删除、执行与执行状态查询。写操作必须经 _shared/wb_api.py 的脚本层确认闸门。
version: 1.0.0
---

# 工作台流水线管理

通过工作台本地 API（默认 `http://127.0.0.1:8787`）管理流水线实体。数据只落本机 SQLite，不进 git。

## 强制前置检查（每次写操作前）

1. 先 `list` 确认服务在线、流水线不重名。
2. 写入前脚本会校验：
   - `name` 非空、`steps` 非空；
   - 每个步骤 `scripts` 非空，`source` 只能是 `tool | inline`；
   - `source=tool` 的 `toolId` 必须存在于当前工具列表；
   - `source=inline` 必须给出 `step`，且 `step.command` 非空；`type=script-file` 时脚本路径必须存在。
3. 引用工具缺失时先修工具或改用内联脚本，不要硬写（确需写入时显式 `--allow-missing-tool`）。

## 确认闸门（脚本层强制）

新建 / 修改 / 删除 / 执行全部经 `_shared/wb_api.py`：先打印变更计划 JSON，交互输入 `y`；删除需二次输入 `yes`；无头环境仅 `--yes` 或 `WB_CONFIRM=1` 放行；删除前服务端自动持久化备份（可经 restore.py 恢复）。**不要绕过 `wb_api.py` 直接 curl 写接口。**

## 用法

```bash
python scripts/pipeline_manager.py list
python scripts/pipeline_manager.py get <pipelineId>
python scripts/pipeline_manager.py create --json pipeline.json
python scripts/pipeline_manager.py update <pipelineId> --json patch.json
python scripts/pipeline_manager.py delete <pipelineId>
python scripts/pipeline_manager.py execute <pipelineId> --args '{"env":"dev"}'
python scripts/pipeline_manager.py run <runId>        # 执行状态（只读）
```

`create/update` 的 JSON 即 `PipelineInput`：`name`、`description`、`risk`、`category`、`steps[]`。步骤结构：

```json
{
  "name": "构建",
  "kind": "script",
  "mode": "serial",
  "scripts": [
    { "id": "<uuid>", "source": "tool", "toolId": "<toolId>", "label": "编译" },
    { "id": "<uuid>", "source": "inline", "label": "打标签",
      "step": { "name": "打标签", "type": "inline", "command": "echo v1", "shell": "bash",
                "timeout": 60, "display": "background", "onFail": "abort" } }
  ]
}
```

## 输出约定

统一输出 JSON；确认取消退出码 2，接口错误退出码 1。执行后把 `runId` 与后续状态原样反馈给用户。
