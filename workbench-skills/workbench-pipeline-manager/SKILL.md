---
name: workbench-pipeline-manager
description: 工作台流水线管理：新建/创建/新增/编排/修改/删除/查看/列出/执行流水线，把多个工具或脚本按步骤串起来、批量执行、串行或并行、查看执行状态。触发说法包括「做一个流水线」「把几个工具编排起来」「批量跑一遍」「按顺序执行这些工具」。写操作必须经 _shared/wb_api.py 的脚本层确认闸门。
version: 1.1.0
---

# 工作台流水线管理

通过工作台本地 API（默认 `http://127.0.0.1:8787`）管理流水线实体。数据只落本机 SQLite，不进 git。

## 何时使用（命中本技能的说法）

出现以下任意说法就直接用本技能，**不要先去 grep 源码确认数据结构**：

- 「做一个流水线 / 新建流水线 / 编排一下 / 批量跑一遍」
- 「把工具 A、B、C 串起来 / 先编译再打包最后部署」
- 「这几步并行执行 / 步骤内多个脚本 / 失败了继续还是中断」
- 「执行流水线 / 看执行状态 / 看运行结果」
- 「改一下流水线的步骤 / 删除流水线」

## 实体定义（完整结构，无需再查代码）

`PipelineInput`（create/update 的 JSON）：

```json
{
  "name": "必填",
  "description": "可选",
  "risk": "high | medium | low（可选）",
  "category": "可选，分类名",
  "pinned": false,
  "favorite": false,
  "steps": []
}
```

### 流水线 = 步骤（PipelineStep）的有序列表

```json
{
  "id": "uuid，流水线内唯一",
  "name": "步骤名",
  "kind": "script",
  "mode": "serial | parallel",
  "scripts": []
}
```

- `mode=serial`：步骤内脚本按顺序执行；`parallel`：步骤内脚本并发执行；
- `kind` 当前只有 `script`。

### 步骤内的脚本（PipelineScript）

```json
{
  "id": "uuid，流水线内唯一",
  "source": "tool | inline",
  "toolId": "source=tool 时必填，引用已有工具 id",
  "label": "展示名",
  "step": { "source=inline 时必填，结构同工具命令步骤" },
  "params": [],
  "args": { "参数名": "参数值" }
}
```

- `source=tool`：执行期解析工具**最新**脚本，不复制内容；`toolId` 必须存在于工具列表；
- `source=inline`：`step` 结构见下方，`step.command` 非空，`type=script-file` 时脚本路径必须存在；
- `args`：步骤级参数值（key = 参数名），未设置值的必填参数执行时会询问。

### 内联脚本的 step（与工具命令步骤同构）

```json
{
  "name": "脚本名",
  "type": "script-file | inline",
  "command": "脚本路径或命令行",
  "shell": "bash | zsh | sh | cmd | powershell",
  "runtime": { "kind": "shell | python | node | java", "interpreter": "可选，绝对路径" },
  "cwd": "工作目录（可选）",
  "timeout": 60,
  "display": "background | foreground",
  "onFail": "abort | continue",
  "lifecycle": "daemon | once",
  "variants": { "win": {}, "posix": {} }
}
```

`timeout` 单位是秒；`lifecycle=once` 等待退出并按退出码判定，`daemon` 拉起即返回。

## 安全与幂等（写脚本/命令时必须遵守）

1. **路径用 `${WB_HOME}`**：`cwd`、`command` 里指向用户目录的路径一律写 `${WB_HOME}`（或 `{{WB_HOME}}`），执行期替换为「设置 → 运行环境」里的本机 Home；**禁止硬编码** `C:\Users\xxx`、`/Users/xxx`、`~`。
2. **脚本幂等**：重复执行结果一致（`mkdir -p`、覆盖写前判断、启动前检查端口/进程），不要无条件追加。
3. **脚本安全**：不做全盘删除、不写系统目录、不硬编码密钥；失败步骤用 `onFail=abort` 中断，避免带着半成品继续。
4. **步骤可观测**：每步给清晰 `name`，脚本输出关键日志与明确退出码。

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

## 完整示例：先编译（工具）再打标签（内联），串行

```json
{
  "name": "构建并打标签",
  "description": "编译后写入版本标签",
  "risk": "medium",
  "steps": [
    {
      "id": "11111111-1111-4111-8111-111111111111",
      "name": "构建",
      "kind": "script",
      "mode": "serial",
      "scripts": [
        { "id": "22222222-2222-4222-8222-222222222222", "source": "tool", "toolId": "<已有工具 id>", "label": "编译" },
        {
          "id": "33333333-3333-4333-8333-333333333333",
          "source": "inline",
          "label": "打标签",
          "step": {
            "name": "打标签",
            "type": "inline",
            "command": "echo v1",
            "shell": "bash",
            "timeout": 60,
            "display": "background",
            "onFail": "abort"
          }
        }
      ]
    }
  ]
}
```

## 输出约定

统一输出 JSON；确认取消退出码 2，接口错误退出码 1。执行后把 `runId` 与后续状态原样反馈给用户。
