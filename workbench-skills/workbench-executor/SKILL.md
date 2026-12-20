---
name: workbench-executor
description: 按用户目标读取现有工具 / 流水线 / 笔记，生成执行计划并逐条说明一致性、风险与是否新建实体，人工确认后执行。新建实体仅落本机库。
version: 1.0.0
---

# 工作台执行编排

把「目标」翻译成工作台里可执行的实体调用：优先复用现成工具 / 流水线，必要时才新建流水线。

## 强制前置检查

1. 先 `plan`（只读）读取现有工具 / 流水线 / 笔记并打分，确认服务在线。
2. 计划必须逐条说明：
   - **一致性**：命中了目标里的哪些关键词、与目标如何对应；
   - **风险**：实体的 `risk` 等级（高 / 中 / 低）；
   - **是否新建**：复用现成 = 否；无匹配 = 是（需先用 `workbench-pipeline-manager` 创建）。
3. 没有匹配时不要臆造执行，输出建议后停下等用户决定。

## 确认闸门（脚本层强制）

`run` 会经 `_shared/wb_api.py` 打印执行计划并确认：交互输入 `y`；无头环境仅 `--yes` 或 `WB_CONFIRM=1` 放行。**确认前不得执行任何实体。**

## 用法

```bash
# 只生成计划（只读）
python scripts/executor.py plan --goal "拉取最新代码并重启服务"

# 执行指定实体（确认后）
python scripts/executor.py run --tool <toolId> --args '{"branch":"main"}'
python scripts/executor.py run --pipeline <pipelineId>

# 按目标自动选择最佳匹配并执行（确认后）
python scripts/executor.py run --goal "拉取最新代码并重启服务"

# 查询流水线执行状态（只读）
python scripts/executor.py status --run <runId>
```

## 输出约定

计划以 JSON 输出（`matches[]` + `decision` + `notes`）。执行结果含 `runId`，请原样反馈并说明后续如何查看状态。
