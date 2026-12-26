# 笔记内引用派生（fork）设计

> 状态：P0 与 P1 已实施（2026-12-26，见 §12 实施记录）；§10.1–10.4 待评审回填 ｜ 更新日期：2026-12-26 ｜ 范围：笔记嵌入卡片（`wb-tool` / `wb-pipeline` 围栏）、可执行笔记执行链路、笔记依赖与转移、导出与检索
>
> 一句话结论：把现有的「引用 + 展示覆盖」升级为**「引用 / 派生（fork）」双态** —— 只要在笔记内调整命令或步骤，围栏即写入 `mode=fork` 与结构化快照，**执行改走笔记内的本地快照**（工具直接复用 `ToolExecutor`，流水线新增 `startWithDef`），不再依赖原实体；同时保留「还原为引用」「从实体重新同步」「另存为实体」三个出口。

---

## 0. 决策记录（建议）

| # | 决策点 | 建议结论 |
|---|---|---|
| 1 | 语义 | 引用（ref）与派生（fork）双态。**动了命令或步骤即派生，不再是引用**；只改说明文字仍走现有本地 Markdown 覆盖 |
| 2 | 存储位置 | 快照**内联在围栏 `---` 之后**（笔记自包含），不落库、不创建隐藏实体 |
| 3 | 快照类型 | 复用转移包已有的 `ToolSnapshot` / `PipelineSnapshot`（`packages/shared/src/index.ts`） |
| 4 | 序列化 | JSON 多行缩进（`JSON.stringify(snapshot, null, 2)`）；围栏反引号长度沿用 `serializeEmbedFence` 的自动加长 |
| 5 | 向后兼容 | `---` 之后的内容：能解析为快照 → fork；否则按现有本地 Markdown 覆盖解释。老笔记零改动 |
| 6 | 单元 id | fork 围栏必须写 `unit=<uuid>`。**同一笔记内两个围栏指向同一实体时，现有 `parseNoteExecUnits` 会按 id 合并成一个单元**，fork 必须避免踩这个坑 |
| 7 | 流水线内引用脚本 | fork 时 `source: 'tool'` 脚本**默认内联展开**（真正自包含）；允许用户在编辑器里改回引用，此时运行时解析实体、依赖收集需穿透快照 |
| 8 | 执行记录 | fork 的流水线运行记录 `pipeline_id` 用 `fork:<noteId>:<unitId>`，**不混入原实体的运行历史**（`pipeline_runs.pipeline_id` 无外键，可安全写入） |
| 9 | 依赖与转移 | fork 的 `origin` **不参与**依赖收集与引用改写；快照内残留的 `toolId` 仍按引用收集与映射 |
| 10 | 检索与 RAG | fork 围栏内容**排除**出笔记检索片段与 RAG 分块（避免命令、路径污染检索） |
| 11 | 规模闸 | 步骤数 / 快照字节数超阈值时提示「建议另存为实体」，**仍允许 fork**（不硬拦） |
| 12 | 风险确认 | 沿用《执行前风险确认》交互层统一守卫，风险等级取快照 `risk`；fork 不得绕过确认（现状笔记执行链路需核对，见 §9） |
| 13 | 适用对象 | 一期仅 `tool.type === 'command'` 与流水线开放「在笔记中调整」；`file` / `app` / `bookmark` 类工具无命令可改，保持引用 |
| 14 | 平台变体 | 一期 fork 为 `condition=any` 单快照；按平台分别 fork 列入 P2 |
| 15 | secret 参数 | **已确认**：写入快照时 `type='secret'` 参数转 `mode='user'` 且不落值（带回源标记）；执行期从来源工具回填密钥，取不到则**降级为执行前收集**（详见 §3.2 / §5.2） |
| 16 | P0 范围（RV-02） | **已确认（选 A）**：工具 fork 与流水线 fork **同时进 P0**；抽 `ToolDefEditor`（改造 `ToolForm`）与 `PipelineDefEditor`（拆 `PipelineEditorPage`）两个受控草稿组件，编辑页与 fork 弹窗共用（详见 §8） |
| 17 | 验收底线（RV-03） | **已确认**：§11 验收清单中 **A1 / A3 / A4 / B1 / C1 / D1** 为 P0 必过项，任一不过不得上线 |
| 18 | 同步提醒（§10.1） | **已确认**：永不自动同步；**常驻提醒**——头部常驻「本地副本 · 源自 X」徽标，来源 `updatedAt > forkedAt` 时追加常驻「来源已更新」徽标，旁边常驻「重新同步」按钮；重新同步先弹只读差异预览（新增 / 删除 / 修改，secret 不回显），确认后才覆盖 |
| 19 | 规模闸（§10.2） | **已确认（按推荐）**：8 KB / 20 步，先到先触发；阈值入 `AppConfig.noteExec`；保存前 confirm 提示，只提示不拦截 |
| 20 | 另存为实体（§10.3） | **已确认（按推荐）**：默认改回引用新实体；重名沿用 `名称 (2)`；参数一并带走（去 `secretRef`，secret 保持 user 口径） |
| 21 | 风险确认（§10.4） | **已确认（按推荐 B）**：所有笔记执行入口统一守卫（预览弹框按单元聚合、查找面板笔记执行同口径，列表页重复确认移除）；整篇 / 多选按所选单元聚合最高风险确认一次；未设置风险按 low 仍须确认 |

---

## 1. 现状与根因

### 1.1 已经具备的能力

| 位置 | 能力 |
|---|---|
| `packages/shared/src/note-embed.ts` | `EmbedSpec` 已有 `content`（`---` 之后的本地内容）；`parseEmbedFence` / `serializeEmbedFence` / `replaceEmbedFence` / `scanEmbedFences` 齐备；序列化自动选择足够长的反引号围栏 |
| `apps/web/src/components/markdown/EmbeddedEntityCard.tsx` | 卡片渲染、`materializeEntityContent` 物化、`customContent` 展示、`editable` + `onSaveContent` 本地编辑入口 |
| `apps/web/src/components/notes/MarkdownBodyEditor.tsx` | `editableEmbeds` + `replaceEmbedFence` 写回围栏 |
| `packages/shared/src/note-exec.ts` | `<!-- wb-exec -->` 注释单元 + 裸 `wb-tool` / `wb-pipeline` 围栏兼容解析；`parseNoteExecUnits` 按平台选变体 |
| `apps/server/src/services/note.exec.service.ts` | 会话编排、逐单元执行、参数收集、输出推送、日志入库 |
| `apps/server/src/services/note.dependency.service.ts` | `toToolSnapshot` / `toPipelineSnapshot` / `toolInputOf` / `pipelineStepsOf` / `rewriteNoteRefs` |

### 1.2 三个断点

1. **展示与执行分离**：`content` 只影响展示。`EmbeddedEntityCard` 执行仍调 `/api/tools/{id}/execute`、`/api/pipelines/{id}/execute`；服务端 `runToolUnit` / `runPipelineUnit` 一律按 `entityId` 取实体。**改了内容也不会按改后的执行。**
2. **编辑不是结构化的**：`embed-edit-modal` 是自由 Markdown 文本框，改不了命令、步骤、参数、cwd、超时、生命周期；`ExecUnitEditor` 对实体单元只读。
3. **执行链路只认实体 id**：`parseNoteExecVariants` 只从注释 `entity=` 或围栏 `id` / `name` 取实体，没有"本地定义"这条路径。

**结论：可行。** 缺的不是能力，而是"本地定义"这一层：数据格式、执行入口、编辑入口、依赖口径。

---

## 2. 目标与非目标

**目标**

- 在笔记内以结构化方式调整命令与步骤（复用现有工具 / 流水线编辑器能力）。
- 一旦调整，笔记自包含：执行走笔记内容，不依赖原实体是否存在或后续是否变更。
- 明确的状态与出口：徽标标识、还原为引用、从实体重新同步、另存为实体。
- 老笔记与外部 `.md` 就地读写不受影响。

**非目标**

- 不做"引用 + 局部覆盖"（如只覆盖某个脚本）的叠加语义 —— 复杂度高、语义模糊，一期不做。
- 不把 fork 自动写回工具 / 流水线库（避免污染实体库；仅提供显式「另存为实体」）。
- 不做 fork 的版本历史与三方合并（P2 之后视需求）。

---

## 3. 数据格式

### 3.1 引用态（不变）

````
```wb-tool
id=tool_abc
name=构建并发布
executable=true
```
````

### 3.2 派生态

````
```wb-tool
id=tool_abc
name=构建并发布
mode=fork
unit=8f3c1d2e-...
origin=tool_abc
originName=构建并发布
forkedAt=1795680000000
executable=true
---
{
  "v": 1,
  "kind": "tool",
  "tool": { "sourceId": "tool_abc", "name": "构建并发布", "type": "command", "command": { "start": { "steps": [] }, "stop": { "steps": [] }, "healthChecks": [], "params": [] } }
}
```
````

| 键 | 含义 |
|---|---|
| `mode=fork` | 派生态标记；缺省视为引用 |
| `unit` | 笔记内单元唯一 id（uuid）。**fork 必填**，也是 `parseNoteExecUnits` 的分组键 |
| `origin` / `originName` | 来源实体 id / 名称，仅用于溯源、重新同步、还原，**不参与执行与依赖解析** |
| `forkedAt` | 派生时间戳（毫秒），用于卡片提示"实体此后可能已变更" |
| `---` 之后 | 快照 JSON：`{ v, kind: 'tool' | 'pipeline', tool? | pipeline? }`，`v` 为格式版本 |

快照字段口径：

- 工具：`ToolSnapshot`（`sourceId` / `name` / `description` / `type` / `command{start,stop,healthChecks,params}` / `risk` 等），由 `NoteDependencyService.toToolSnapshot` 同款逻辑生成。
- 流水线：`PipelineSnapshot`（`sourceId` / `name` / `description` / `risk` / `steps[]`），保留 `step.id` 与 `script.id`（`requiredParams` 的 key 依赖 `script.id`）。
- **secret 参数脱敏（已确认）**：写入快照时遍历参数，`type === 'secret'` 的参数一律改写为 `mode: 'user'`、**删除 `value`**、保留 `required` / `inject` / `label`，并打回源标记 `secretRef: true`。流水线内联脚本的 `script.params` 同规则处理。
  - 依据：`validateParamValues` 对 `mode: 'fixed'` 直接取 `p.value`、不看用户输入；`validateParamSchema` 要求 `fixed` 必须有 `value`（否则报 `sys:paramFixedMissing`）。因此"保留 `fixed` 但置空 `value`"会制造非法定义并导致执行缺值。
  - 效果：笔记正文、`data/backups`、转移包、外部 `.md` 中都不出现密钥值。工具库本身仍明文存 `value`，本规则只保证**不扩大**暴露面，不是端到端加密。
  - 覆盖不到的口子：密钥硬编码在命令文本里（如 `curl -H "Authorization: Bearer sk-xxx"`），由 P1 的"疑似密钥"保存提示兜底。

### 3.3 解析与兼容规则（判定顺序）

1. 解析元数据键值行（现有逻辑）。
2. `---` 之后非空时：尝试 `JSON.parse` 且同时含 `v` 与 `kind` → **fork 快照**；否则 → **现有本地 Markdown 覆盖**（`content`，行为不变）。
3. `mode=fork` 但快照解析失败 → **损坏态**：卡片显示「本地副本损坏」，提供「还原为引用」与「丢弃快照」，执行时该单元跳过并提示。
4. 无 `mode` 但快照解析成功 → 宽松视为 fork；序列化时始终补写 `mode=fork`。

### 3.4 序列化约束

- 快照 JSON 强制多行缩进（一行一字段），避免超长单行破坏 diff 可读性。
- 围栏长度沿用 `serializeEmbedFence` 的 `max(3, 最长反引号 + 1)`，快照内含代码块不会提前闭合。
- 快照内 `script.available` 等运行时只读字段一律剔除（与 `toPipelineSnapshot` 一致）。

---

## 4. 前端：编辑体验

### 4.1 入口与状态

- 卡片头部新增「在笔记中调整」按钮（与现有「编辑本地内容」文本框并列，语义不同：前者改命令/步骤，后者改说明文字）。
- 派生态徽标：`本地副本 · 源自「构建并发布」`；`forkedAt` 早于实体 `updatedAt` 时追加提示「实体已更新，可重新同步」。
- 仅 `tool.type === 'command'` 与流水线显示该按钮（决策 13）。

### 4.2 结构化编辑器（草稿模式）

**这是 P0 的主要工作量。** 需要把两处页面级表单抽成受控组件，页面与 fork 弹窗共用：

| 现状 | 目标 |
|---|---|
| `apps/web/src/pages/ToolsPage.tsx` 内的工具表单（`PipelineEditor` + `ParamEditor` + 名称/描述/风险等 state） | 抽 `ToolDefEditor({ initial, onSubmit, mode })`，不直接调 API |
| `apps/web/src/pages/PipelineEditorPage.tsx`（步骤 / 脚本 / 串并行 / 添加步骤菜单 / 资源面板 / 预执行） | 抽 `PipelineDefEditor({ initial, onSubmit, mode })`，`mode='draft'` 时不落库、不产生执行记录 |

fork 弹窗行为：

- 初始值：引用态取 `loadEmbedEntity` 的实体定义；派生态取快照。
- 保存：写回围栏（`mode=fork` + `unit` + 快照），**不调用任何实体保存 API**。
- 预执行：复用现有 `/api/pipelines/preview`（草稿执行，不落库）。
- 流水线内 `source: 'tool'` 脚本：打开编辑器时**默认内联展开**为 inline 脚本（保留 `label` 便于识别），用户可在资源面板重新选工具改回引用。

### 4.3 三个出口

| 动作 | 行为 |
|---|---|
| 还原为引用 | 删除 `mode` / `unit` / `origin*` / 快照，回到纯引用围栏（需二次确认，丢弃本地修改） |
| 从实体重新同步 | 先展示只读差异预览（`diffForkSnapshots`：新增 / 删除 / 修改，secret 不回显值；无变化则提示无需同步），确认后覆盖快照（保留 `unit`，更新 `forkedAt`） |
| 另存为实体 | `POST /api/tools` 或 `POST /api/pipelines` 创建新实体，并把围栏改回引用新实体（或保留 fork，二选一，默认改回引用） |

### 4.4 与现有自由 Markdown 覆盖的关系

- 同一围栏内 `---` 之后**只有一段内容**：要么快照，要么自由文本，不共存。
- 引用态 → fork 时若已存在自由文本覆盖：P0 提示「本地说明文字将被丢弃」并需确认；P1 提供「保留为描述」勾选（写入快照 `description`）。

### 4.5 规模闸与损坏兜底

- 规模闸（决策 11）：`steps` 数 > 20 或快照 > 16KB 时，保存按钮旁提示「内容较大，建议另存为实体」，仍可保存。建议阈值放 `AppConfig`。
- 损坏兜底：见 §3.3 第 3 条；卡片不得因快照损坏而整篇渲染失败。

---

## 5. 服务端：执行链路

### 5.1 解析层（`packages/shared/src/note-exec.ts`）

- `NoteExecVariant` / `NoteExecUnit` 增：`unitKey?`（来自 `unit=`）、`local?: { v: number; tool?: ToolSnapshot; pipeline?: PipelineSnapshot }`、`origin?`、`broken?: boolean`。
- 裸围栏分支：unit id 取值顺序 `unit` → `id` → `name`（现状只取 `id || name`）。**顺带修掉"同笔记两个围栏指向同一实体被合并成一个单元"的既有限制**（对引用态同样有益）。
- `parseNoteExecUnits` 透传 `local`；快照损坏的单元进 `skipped`（reason 新增 `invalid`）。

### 5.2 工具 fork

`NoteExecService.runToolUnit` 拆为：

- 引用态：保持 `tools.get(entityId)`。
- 派生态 `runLocalToolUnit`：把 `ToolSnapshot` 归一化为内存 `Tool`（`id` 用 `origin` 或 `fork:<unitKey>`，`createdAt/updatedAt` 用当前时间，`sortOrder` 缺省），随后**走同一条路径**：`executor.execute(tool, { args })` → `toolRuns` 轮询 → `toolWaitsForExit(tool)` 判定常驻 / 一次性。

`ToolExecutor.execute(tool, input)` 本就接受对象，参数注入、openWith、并发闸门（`ToolExecutionGate`）全部自动继承，**零改造**。

**密钥回源与降级（已确认）**

构造内存 `Tool` 之前，用 `origin` 取来源工具（`tools.get(origin)`）：

| 来源工具状态 | 处理 |
|---|---|
| 取到且同名参数有值 | 内存中把该参数改回 `{ mode: 'fixed', value }` 后再执行：**不弹窗**，行为与引用态一致 |
| 取不到 / 参数已被删 / 值为空 | **降级为执行前收集**：该参数按 `user` 处理并计入 `requiredParams`，由 `NoteExecParamModal` 收集（secret 渲染为密码框） |

- 回填必须改回 `mode: 'fixed'`：否则 `validateParamValues` 会走 `user` 分支读入参，缺失时抛 `sys:paramRequired`。
- 回填**只在执行期内存中进行，绝不写回笔记正文**（否则等于又明文落盘）。
- **禁止静默注入空值**：降级路径必须让用户显式补填，而不是用空串继续执行。
- 语义代价：fork 的"自包含"需加一句例外 —— **除 secret 值外**；实体删除后这些参数降级为执行期收集。

### 5.3 流水线 fork

`PipelineRunService.start(pipelineId, args)` 内部是 `pipelines.get(pipelineId)`，抽出：

```ts
async startWithDef(def: PipelineDef, args?, opts?: { runKey?: string }): Promise<{ runId: string }>
```

- `start(pipelineId, args)` 改为 `startWithDef(pipelines.get(pipelineId), args)`。
- 预检、参数合并校验、`kinds` 解析、编排、进度事件、取消逻辑完全复用；`source: 'tool'` 脚本仍 `tools.get(script.toolId)`（缺失照旧报 `sys:pipelineToolMissing`）。
- 运行记录 `pipelineId` 写 `fork:<noteId>:<unitKey>`（决策 8），`pipelineName` 写快照名称，避免污染原实体历史。
- `PipelineService.requiredParams(id)` 同理抽 `requiredParamsOfDef(def)`。

### 5.4 参数

- `NoteExecService.requiredParams(noteId, unitIds)`：派生态改为从快照计算（工具 `command.params` 中 `mode='user'`；流水线按 `script.id` 展开），key 规则不变（工具=参数名，流水线=`${scriptId}.${paramName}`）。
- secret 参数是否必填**随回源结果变化**（见 §5.2）：回源成功时不计入（不弹窗）；降级时计入并由执行前弹窗收集。
- `argsForUnit` / `pipelineScriptIds` 对派生态改用快照内的 script id 列表。
- 参数弹窗（`NoteExecParamModal`）与统一参数 / 分表参数机制不变。

### 5.5 卡片侧执行入口

`EmbeddedEntityCard` 现状直接调实体执行 API，**fork 后必须改道**，否则执行的仍是实体：

- 派生态卡片：渲染直接用 `spec` 内的快照（不再 `loadEmbedEntity`，实体缺失也能显示）；执行按钮改为调用笔记执行会话 `POST /api/notes/:noteId/exec { unitId }`（需要从 `NoteEditorView` / `ExecUnitBlock` 透传 `noteId` 与 `unitKey`）。
- 引用态卡片行为不变。
- 笔记执行栏与 `ExecUnitBlock` 的单单元执行路径**执行逻辑无需改动**，但需把 `unit.local` / `unit.unitKey` 透传给卡片用于渲染与执行入口。

### 5.6 风险确认

fork 单元执行前接入 `useRiskConfirm().ask({ name, risk: snapshot.risk, detail })`，与《执行前风险确认 · 跨页面改动点清单》口径一致（未设置风险按 low 处理但仍需确认）。**现状 `useNoteExec.start` 未接入该守卫，需核对并统一**（见 §9）。

---

## 6. 依赖、转移、导出、检索

### 6.1 依赖收集与改写

`NoteDependencyService.collect`（扫 exec 变体 + embed 围栏）：

- fork 围栏的 `origin` / `id` / `name` **不再产生 `NoteDependencyRef`**（派生后不依赖原实体）。
- 快照内残留的 `script.toolId`（用户改回引用的脚本）**仍按引用收集**，避免转移后悬空。
- `rewriteNoteRefs`：跳过 fork 围栏的 `id` / `name` 改写；可仅更新 `originName` 以保持提示准确。

### 6.2 转移包

- 导入后 fork 单元仍可执行（自包含），这是 fork 的核心收益。
- 若快照内含 `toolId`，沿用现有 `entityMap` 映射（`pipelineStepsOf` 的 toolId 替换逻辑需扩展到 fork 快照内的脚本）。

### 6.3 导出

`noteExport.ts` / `noteExportBlocks.ts` 的 `embedBlocks(spec)`：

- fork 单元不请求实体，直接由快照生成可读块（复用 `materializeEntityContent` 的物化逻辑），标题标注「本地副本」。
- 损坏态导出为提示段落，不抛错。

### 6.4 检索与 RAG

- `note.search.service.ts` 的 `buildSnippet` 是对 body 的子串匹配：匹配前用 `scanEmbedFences` 剥离 fork 围栏内容（按 `startLine` / `endLine`），避免命令与路径污染结果。
- 本地知识库（RAG）分块同理排除 fork 围栏。

### 6.5 外部 `.md` 就地读写

围栏是纯文本，外部编辑器读写不受影响；风险是快照被手改破坏 → 由 §3.3 损坏态兜底。

---

## 7. 改动清单（文件级）

| 文件 | 改动 |
|---|---|
| `packages/shared/src/index.ts` | `ToolParam` 增 `secretRef?: boolean`（快照专用回源标记，不落工具库） |
| `packages/shared/src/note-embed.ts` | `EmbedSpec` 增 `mode` / `unit` / `origin` / `originName` / `forkedAt` / `snapshot` / `broken`；解析与序列化扩展；保留旧 `content` 语义 |
| `packages/shared/src/note-exec.ts` | 变体 / 单元增 `unitKey` / `local` / `broken`；裸围栏 unit id 取值顺序改为 `unit → id → name` |
| `apps/server/src/services/note.exec.service.ts` | 拆 `runLocalToolUnit` / `runLocalPipelineUnit`；`requiredParams` / `argsForUnit` / `pipelineScriptIds` 支持快照；secret 参数回源与降级为执行前收集（§5.2） |
| `apps/server/src/services/pipeline.run.service.ts` | 抽 `startWithDef(def, args, opts)`；`start` 改为其包装 |
| `apps/server/src/services/pipeline.service.ts` | 抽 `requiredParamsOfDef(def)` |
| `apps/server/src/services/note.dependency.service.ts` | fork 围栏不产依赖；穿透快照内 `toolId`；`rewriteNoteRefs` 跳过 fork |
| `apps/server/src/services/note.search.service.ts` | 检索片段剥离 fork 围栏 |
| `apps/web/src/components/markdown/EmbeddedEntityCard.tsx` | 快照直渲（跳过实体加载）、派生态徽标、「在笔记中调整」入口、三个出口、执行改走笔记会话、损坏态 |
| `apps/web/src/components/markdown/embedLoader.ts` | 派生态短路（不请求实体） |
| `apps/web/src/components/notes/MarkdownBodyEditor.tsx` | fork 围栏写回（`replaceEmbedFence` 传结构化内容） |
| `apps/web/src/pages/ToolsPage.tsx` → `components/**/ToolDefEditor.tsx` | 抽受控工具表单 |
| `apps/web/src/pages/PipelineEditorPage.tsx` → `components/**/PipelineDefEditor.tsx` | 抽受控流水线表单（草稿模式） |
| `apps/web/src/components/notes/noteExport*.ts` | fork 导出物化 |
| `apps/web/src/i18n/{zh,en}.ts` | 新增文案（本地副本、重新同步、还原、另存为、损坏、规模提示等） |

**无需新增 HTTP 端点**：执行仍走 `/api/notes/:id/exec` 系列；「另存为实体」复用现有 `POST /api/tools`、`POST /api/pipelines`。

---

## 8. 分期实施

> P0 范围已确认（决策 16）：**工具与流水线 fork 同时实施**，不做"只做工具、流水线延后"的降级。代价：两个编辑器抽取同批进 P0，页面级回归必须覆盖两个编辑页。

**P0（本版目标：工具 + 流水线 fork 同时可用）**

1. **shared**：`EmbedSpec` / `ToolParam.secretRef` 与执行单元扩展（`unit` / `local` / `broken`）；解析兼容（§3.3）与序列化（多行缩进、围栏自动加长）；`note-embed` / `note-exec` 单测。
2. **服务端**：
   - 工具 fork：`runLocalToolUnit` + secret 回源与降级（§5.2）；
   - 流水线 fork：`startWithDef` / `requiredParamsOfDef` + 运行记录 `fork:<noteId>:<unitKey>`（§5.3）；
   - 参数：`requiredParams` / `argsForUnit` / `pipelineScriptIds` 按快照计算（§5.4）；
   - 卡片执行入口改走笔记会话（§5.5）。
3. **前端**：
   - 抽 `ToolDefEditor`：由 `ToolsPage` 的 `ToolForm` 改造成受控（`initial` + `onSubmit`，草稿模式不调保存 API），`ToolsPage` 与 fork 弹窗共用；
   - 抽 `PipelineDefEditor`：由 `PipelineEditorPage` 拆出受控组件（草稿模式不落库、不产生运行记录；保留添加步骤菜单、资源面板、预执行、打开类步骤、串并行）；
   - 卡片：「在笔记中调整」+ 草稿保存写回 + 徽标与实体更新提示 + 损坏态兜底 + 还原为引用（§4.1–§4.5）；
   - 规模闸 P0 先落配置项与按钮旁提示（默认 8 KB / 20 步，不拦截）。
4. **校验**：`pnpm typecheck` / `build`；`note-exec`、`note-embed`、`note.exec.service`、`note.dependency.service`、导出相关单测；**两个编辑页的页面级回归**（保存、预执行、另存为工具、添加步骤菜单、资源面板）；§11 **P0 必过项逐条验证**。

**P1**

- 快照内 `toolId` 的依赖穿透与转移映射；`rewriteNoteRefs` 跳过 fork。
- 导出物化、检索与 RAG 剥离、规模闸提示完善。
- 风险确认统一接入（含现状核对，按 §10.4 结论执行）；命令文本"疑似密钥"保存提示。

**P2**

- 从实体重新同步（只读 diff 视图已实现，见 §12.4）、另存为实体（已实现）、按平台分别 fork、fork 内的部分引用覆盖（若确有需求）。

---

## 9. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| 派生后不再同步实体更新 | 用户以为"改了还会跟着变" | 徽标 + `forkedAt` 对比 `updatedAt` 提示 + 显式「重新同步」 |
| 快照被手改 / 外部编辑器破坏 | 单元不可执行 | 损坏态兜底 + 还原为引用；执行时跳过并提示 |
| 同一笔记多围栏同实体被合并 | 少执行单元（既有限制） | fork 强制 `unit`；解析取值顺序改为 `unit → id → name` |
| fork 执行绕过风险确认 | 高风险命令无二次确认 | §5.6 接入 `RiskConfirmHost`；同时核对笔记整篇执行现状 |
| 正文体积与可读性 | 编辑态难读、备份与转移包变大 | 多行缩进 + 规模闸 + 「另存为实体」出口 |
| 快照含敏感信息（参数密钥） | 密钥明文进正文 / 备份 / 转移包 / 外部 `.md` | 写入时 secret 参数转 `user` 且不落值 + 回源标记；执行期回源，取不到则降级为执行前收集（§3.2 / §5.2，已确认） |
| 密钥硬编码在命令文本里 | 参数规则覆盖不到，仍会明文进正文 | P1：保存时对命令文本做"疑似密钥"提示（`Bearer` / `sk-` / `token=` / `password` 等），命中即提醒 |
| 抽取编辑器组件回归（P0 范围已定：工具 + 流水线**同抽**） | 工具 / 流水线编辑页行为变化 | 抽组件后跑**两页**页面级回归（保存、预执行、另存为工具、添加步骤菜单、资源面板）；受控组件保持现有行为，页面只做接线 |

---

## 10. 评审问题清单与已确认项

> 现状核查日期：2026-12-26。**10.1–10.4 已确认（2026-12-26）**：10.1 选「常驻提醒」（不自动同步 + 常驻徽标 + 来源更新徽标 + 重新同步二次确认），10.2–10.4 按推荐，结论见 §0 决策 18–21；**10.6–10.8 为已确认项**，验收清单见 §11。

### 10.1 派生后是否自动同步实体更新

**背景**：引用态是"活的"—— 实体改了，笔记里的卡片跟着变。派生后变成快照，这个自动跟随消失。

| 选项 | 说明 | 评价 |
|---|---|---|
| A. 纯快照 + 手动重新同步（建议） | 派生即定格；实体后续更新只提示，不自动改笔记 | 语义最清晰，符合"改了就作为笔记一部分" |
| B. 快照 + 强提醒 | 实体 `updatedAt > forkedAt` 时卡片常驻提示，可一键重新同步 | 体验更好，P0 需多做一条提示 |
| C. 自动同步 | 实体一变就覆盖本地修改 | 等于没有派生，排除 |

**建议**：A + 轻量提醒（徽标显示「本地副本 · 源自 X」，实体更新后追加「实体已更新」）。
**需一并确定**：提醒是徽标常驻还是打开时提示一次；重新同步是否必须二次确认（建议必须，会覆盖本地修改）。

### 10.2 规模闸阈值

**背景**：快照内联在正文，体积影响可读性、备份与转移包大小。**原草案 `steps > 20` 与 `> 16KB` 口径不一致**：

- 一个内联 `Step` 序列化后约 200–400 字节（估算，含命令文本）
- 20 步 ≈ 4–8 KB；16 KB 实际对应 40–60 步，几乎不会触发

| 选项 | 说明 |
|---|---|
| A. 统一为「8 KB 或 20 步」，先到先触发（建议） | 与"20 步"口径对齐 |
| B. 只看字节数（8 KB） | 口径单一，短命令多步时可能误报 |
| C. 只看步数（20） | 大命令少步时漏报 |

**建议**：A；阈值放 `AppConfig` 便于调整；超阈值**只提示不拦截**（提示"建议另存为实体"）。
**需一并确定**：阈值数值；提示出现在保存按钮旁还是弹窗顶部。

### 10.3 「另存为实体」后围栏如何处理

| 选项 | 说明 | 代价 |
|---|---|---|
| A. 改回引用新实体（建议） | 笔记重新变"活"，后续可再 fork | 笔记不再自包含，重新依赖实体 |
| B. 保留 fork | 笔记仍自包含 | 库里多一份可能过时的副本，两份会漂移 |
| C. 保存时让用户勾选 | 灵活 | 多一个决策负担 |

**建议**：A，保存后提示"已改为引用新实体"。理由：点「另存为」的意图通常是把内容转成正式资产。
**需一并确定**：新实体重名是否沿用现有 `uniqueCopyName` 规则（`名称 (2)`）；工具参数 `command.params` 是否一并带走（建议带）。

### 10.4 笔记执行的风险确认覆盖到哪一层（现状已查实）

| 入口 | 是否确认 | 风险等级来源 |
|---|---|---|
| 笔记列表页 →「执行」 | 有（`NotesPage.openExec` → `risk.ask`） | 笔记自身，**未传 `risk`，实际按 low** |
| 笔记编辑器内执行栏 / 单单元执行 | 无（`useNoteExec.start` 直接调 API） | — |
| 内嵌卡片上的「执行」按钮 | 无（`EmbeddedEntityCard` 直接 `api.post`） | — |

《执行前风险确认 · 跨页面改动点清单》要求"所有执行动作统一确认，不因入口不同而跳过或降级"。fork 会引入**笔记内定义的命令**，风险等级应取快照 `risk`（可能为 high）；沿用现状等于高风险命令绕过确认。

| 选项 | 说明 | 工作量 |
|---|---|---|
| A. P0 只保证 fork 单元 | fork 单元执行前确认（卡片按钮 + 执行栏单单元 + 整篇执行前取最高风险）；引用态缺口留 P1 | 小 |
| B. 全量对齐（建议） | 所有笔记执行入口统一守卫，引用态缺口一并补齐；风险按单元聚合 | 中 |
| C. 暂不接入 | P0 不做 | 留安全缺口，不建议 |

**建议**：B；若需压缩 P0 范围则至少 A。
**需一并确定**：整篇执行是"每个单元各确认一次"还是"聚合最高风险确认一次"（建议聚合一次，避免连弹）；卡片执行按钮是否纳入。

### 10.5 建议结论速记（供回填 §0）

| # | 议题 | 建议结论 |
|---|---|---|
| 1 | 同步策略 | A（纯快照）+ 轻量提醒；重新同步必须二次确认 |
| 2 | 规模闸 | 8 KB 或 20 步，先到先触发；只提示不拦截；阈值入 `AppConfig` |
| 3 | 另存为实体 | A（改回引用新实体）；重名沿用 `名称 (2)`；参数一并带走 |
| 4 | 风险确认 | B（全量对齐）；整篇执行聚合最高风险确认一次 |

### 10.6 secret 参数处理（已确认，2026-12-26）

**结论**：写入脱敏 + 执行回源 + 降级为执行前收集。

| 环节 | 规则 |
|---|---|
| 写入快照 | `type='secret'` 参数 → `mode: 'user'`、删除 `value`、保留 `required` / `inject` / `label`、打 `secretRef: true` |
| 执行（来源工具可用） | 内存中改回 `{ mode: 'fixed', value }`，不弹窗，行为与引用态一致；**不写回正文** |
| 执行（来源工具不可用 / 参数缺失 / 值为空） | **降级为执行前收集**：按 `user` 计入 `requiredParams`，由 `NoteExecParamModal` 收集；禁止静默注入空值 |

**背景**：`ParamEditor` 前端可设置 `type=secret` + `mode=fixed` + 明文 `value`（脚本头 `@param ... type=secret` 生成的固定是 `mode='user'`；`@fixed` 生成的是 `type='string'`；sidecar json 与转移包导入也可产生该组合）。原草案"置空 `value` 但保留 `fixed`"会触发 `sys:paramFixedMissing` 并导致执行缺值，故改为上述规则。

**验收要点**

1. 笔记正文、`data/backups`、转移包中**不出现** secret 值。
2. 来源工具存在时执行 fork 单元：不弹窗、命令拿到正确密钥、行为与引用态一致。
3. 来源工具删除后执行：给出明确的"缺密钥，请填写"提示，**不是**静默空值。
4. 快照中不存在 `mode: 'fixed'` 且无 `value` 的非法参数定义。
5. **回填不写回正文**：执行过一次 fork 单元后保存笔记，正文仍无密钥值。
6. **降级可闭环**：执行前弹窗收集密钥后，命令能正常执行（不只是弹窗出现）。
7. **来源覆盖全**：sidecar `*.params.json`、转移包导入产生的 `secret` + `fixed` 组合同样被脱敏。

> 以上 7 条即 §11.2 **B3** 的完整口径。

**遗留**：命令文本硬编码密钥的保存提示放 P1（见 §9）。

### 10.7 P0 范围（已确认，2026-12-26）

**结论**：RV-02 选 A —— **工具与流水线 fork 同时进 P0**，不采用"只做工具、流水线延后"的降级路径（§8 P0 已按此改写）。

| 项 | 决定 |
|---|---|
| 工具 fork | P0 必做：`ToolsPage` 的 `ToolForm` 改造成受控 `ToolDefEditor`（`initial` + `onSubmit`，草稿模式不调保存 API） |
| 流水线 fork | P0 必做：`PipelineEditorPage` 拆出受控 `PipelineDefEditor`（草稿模式不落库、不产生运行记录；保留添加步骤菜单、资源面板、预执行、打开类步骤、串并行） |
| 执行侧 | 工具 `runLocalToolUnit` 与流水线 `startWithDef` 同批交付 |
| 代价与防线 | 两个编辑页同批改动 → 页面级回归必须覆盖两页（§11 F4）；受控组件保持现有行为，页面只做接线 |

### 10.8 验收清单（已确认，2026-12-26）

**结论**：RV-03 已落为 **§11 验收清单**；其中 **A1 / A3 / A4 / B1 / C1 / D1** 为 P0 必过项（决策 17）。

---

## 11. 验收清单（已确认）

> 依据：RV-03（2026-12-26 确认）。阶段对应 §8；**必过** = P0 上线底线，任一不过不得上线。

### 11.1 必过底线（P0）

| 编号 | 验收项 | 含义 | 关联 |
|---|---|---|---|
| A1 | 老笔记零改动：既有引用围栏与 `---` 自由文本覆盖行为不变（回归） | 不破坏存量 | §3.3 |
| A3 | 快照 JSON 损坏 → 卡片提示「本地副本损坏」，该单元执行跳过并提示，**其他单元不受影响** | 坏数据不炸整篇 | §3.3 / §4.5 |
| A4 | 同一笔记两个围栏指向同一实体（一引用一 fork）→ **两个独立单元**，`unit` 生效 | 不丢单元 | §5.1 |
| B1 | 保存 fork 不调用任何实体保存 API，工具 / 流水线库无新增、无改动 | 不污染实体库 | §4.2 |
| C1 | 派生态执行**不请求实体**：把来源工具 / 流水线删除后仍可执行 | 自包含成立 | §5.2 / §5.3 |
| D1 | 还原为引用：二次确认后清除 `mode` / `unit` / `origin` / 快照，执行恢复走实体 | 可回退 | §4.3 |

### 11.2 解析与写入

| 编号 | 验收项 | 阶段 | 关联 |
|---|---|---|---|
| A2 | `mode=fork` + 快照可解析 → 派生态；无 `mode` 但快照可解析 → 宽松视为 fork | P0 | §3.3 |
| B2 | 快照多行缩进；内容含 ``` 时围栏自动加长、不提前闭合 | P0 | §3.4 |
| B3 | secret 脱敏 7 条（§10.6 原文 4 条 + 补充：回填不写回正文 / 降级后填值可正常执行 / sidecar 与转移包导入组合同样脱敏） | P0 | §3.2 / §10.6 |

### 11.3 执行

| 编号 | 验收项 | 阶段 | 关联 |
|---|---|---|---|
| C2 | 与引用态行为一致：输出、退出码、常驻 / 一次性判定相同 | P0 | §5.2 |
| C3 | 参数走 `requiredParams`，统一参数 / 分表参数规则不变 | P0 | §5.4 |
| C4 | 取消与超时对 fork 单元生效 | P0 | §5.2 |
| C5 | fork 运行记录不污染原实体历史（`fork:<noteId>:<unitKey>`） | P0 | §5.3 |
| C6 | secret 回源成功不弹窗；回源失败降级为执行前收集且不静默空值 | P0 | §5.2 / §10.6 |

### 11.4 出口

| 编号 | 验收项 | 阶段 | 关联 |
|---|---|---|---|
| D2 | 另存为实体：按 §10.3 结论处理围栏，重名走 `名称 (2)` | P1 | §4.3 |
| D3 | 重新同步：先展示只读 diff 预览（新增 / 删除 / 修改，secret 不回显），无变化提示；确认后才按来源覆盖（保留 unit） | 已实现 | §4.3 |

### 11.5 依赖、转移、导出与检索

| 编号 | 验收项 | 阶段 | 关联 |
|---|---|---|---|
| E1 | fork 不产生 `origin` 依赖；快照内残留 `toolId` 仍被收集与映射 | P1 | §6.1 / §6.2 |
| E2 | 转移后 fork 仍可执行（secret 降级为执行前收集） | P1 | §6.2 |
| E3 | 导出物化为可读步骤 + 代码块并标注「本地副本」；损坏态导出为提示段落、不抛错 | P1 | §6.3 |
| E4 | 检索与 RAG 不命中 fork 快照内容 | P1 | §6.4 |

### 11.6 体验、安全与可运维

| 编号 | 验收项 | 阶段 | 关联 |
|---|---|---|---|
| F1 | 派生态徽标「本地副本 · 源自 X」；实体更新后提示 | P0 | §4.1 |
| F2 | 规模闸：超阈值只提示不拦截（默认 8 KB / 20 步） | P0 | §4.5 |
| F3 | fork 单元执行前按快照 `risk` 确认（按 §10.4 结论执行） | P1 | §5.6 |
| F4 | 编辑器抽取后两页页面级回归通过（保存 / 预执行 / 另存为工具 / 添加步骤菜单 / 资源面板） | P0 | §8 |

---

## 12. 实施记录（2026-12-26）

### 12.1 P0 已实施

| 范围 | 落点 |
|---|---|
| shared | `note-embed.ts`（EmbedSpec 扩展 / 快照解析兼容 / `replaceEmbedSpec` / `stripForkFences`）；`note-exec.ts`（unit 取值 `unit → id → name`、`local` / `origin` / `unitKey`、损坏组进 skipped）；`note-fork.ts`（快照转换、secret 脱敏、快照回构实体、`containsSecretLikeText`）；`ToolParam.secretRef` |
| 服务端 | `startWithDef` / `requiredParamsOfDef`；`runLocalToolUnit` / `runLocalPipelineUnit`；secret 回源与降级（执行前收集）；`fork:<noteId>:<unitKey>` 运行记录；`GET /api/notes/fork-limits` |
| 前端 | `ToolDefEditor` / `PipelineDefEditor`（草稿模式；`ToolsPage` / `PipelineEditorPage` 改薄壳）；`EmbeddedEntityCard` fork 展示 / 损坏态 / 徽标 / 来源更新提示 / 「在笔记中调整」/ 还原为引用 / 规模闸；`EnhancedMarkdown` / `MarkdownBodyEditor` / `ExecUnitBlock` 透传 |

**P0 自检后修复的三个缺陷**

1. **fork 单元 chip 不再被执行块编辑器改写**：`NoteEditorView.openExecUnit` 拦截并提示；`ExecUnitEditor` 兜底 `forkLocked`（只读提示，保存 / 删除禁用）。
2. **移除卡片内 `execForkUnit` 死路径与 `noteId` 链路**：fork 执行统一走笔记执行面板 / `ExecUnitBlock` 按钮（该路径带风险确认）。
3. **规模闸阈值配置化**：`AppConfig.noteExec.forkSizeLimitBytes`（默认 8192，env `NOTE_EXEC_FORK_SIZE_LIMIT_BYTES`）、`forkSizeLimitSteps`（默认 20，env `NOTE_EXEC_FORK_SIZE_LIMIT_STEPS`）；前端经 `GET /api/notes/fork-limits` 读取，失败回退默认值。

### 12.2 P1 已实施

| 项 | 落点 |
|---|---|
| 依赖收集排除 fork / 快照 toolId 穿透 | `NoteDependencyService.collect`：fork 变体 / 围栏不产生 origin 依赖；快照内 `source='tool'` 脚本的 `toolId` 仍收集并登记未解析 |
| 引用改写跳过 fork + 快照 toolId 映射 | `rewriteNoteRefs` 跳过 fork 元数据；`rewriteForkSnapshotToolIds` 按 `entityMap.tools` 映射快照 JSON 内 `toolId` |
| 导出物化 fork | `noteExport.embedBlocks`：fork 按快照物化（标注「本地副本」；来源缺失 / 损坏不抛错，输出损坏提示）；不请求来源实体 |
| 检索与 RAG 剥离 | 共享 `stripForkFences`；`note.search.service.searchNotes` 与 `search/rag/rag.service` 笔记分块前剥离 |
| 风险确认统一接入 | `NotePreviewModal.requestStart`：全部单元（引用 + 派生 + 代码）聚合最高风险确认一次；`NotesPage.openExec` 移除列表级重复确认 |
| 命令文本疑似密钥提示 | `containsSecretLikeText`；fork 保存时命中弹确认提示（`$WB_ARG_*` 变量不误报） |

### 12.3 验证与勾稽

- `pnpm -r typecheck`、`pnpm -r build` 通过。
- 单测：`note-embed` / `note-exec` / `note-fork`（含 `stripForkFences`、密钥检测）；`note.exec.service`（含 fork 用例：回源 / 降级 / 填值 / 脏快照 / 流水线 runKey / 2 条自包含）；`note.dependency.service`（fork 收集与改写口径）；`note.search`（fork 剥离）；`search.rag`；`pipeline.run.service` / `pipeline.service` / `pipeline.runner`；`embedParser` / `embedLoader` / `noteExport`。
- §11 P0 必过项：**A1 / A3 / A4** 由 shared 单测 + 卡片损坏态实现覆盖；**B1** 由保存路径（仅 `onSaveSpec → replaceEmbedSpec`）保证；**C1** 由 2 条来源缺失自包含用例覆盖；**D1** 由 `replaceEmbedSpec` 还原往返用例 + 卡片还原入口覆盖。

### 12.4 第二轮收尾（2026-12-26 晚）

| 项 | 落点 / 结果 |
|---|---|
| §11 D2 另存为实体（P1） | fork 卡片新增「另存为实体」：按当前快照创建工具 / 流水线（重名追加 ` (2)`；params 去 `secretRef`、secret 保持 `user` 口径），成功后围栏改回引用新实体并提示 |
| §11 D3 重新同步（含只读 diff 视图） | fork 卡片新增「重新同步」：从来源实体拉当前定义重建快照（保留 `unit`，更新 `forkedAt`），与本地快照比较后弹出只读差异预览（`diffForkSnapshots`：基础信息 / 步骤 / 停止步骤 / 参数 / 流水线步骤 / 脚本，新增·删除·修改三类；secret 参数不回显值）；无变化提示「已与来源实体一致」；确认后覆盖；来源缺失给出明确提示 |
| §11 E3 导出物化测试 | `noteExport.test.ts` 新增 fork 用例：合法快照物化（含标题 / 「本地副本 · 源自」标注 / 命令）/ 损坏快照输出 3 块提示不抛错 |
| §11 E4 RAG 剥离测试 | `search.rag.test.ts` 新增 fork 笔记用例：快照唯一标记不进 RAG 分块，普通正文仍命中 |
| 测试接入 `pnpm test` | `apps/server/package.json` test 链追加：`note.exec.service` / `note.dependency.service` / shared 3 个测试 / web `embedParser` / `embedLoader` / `noteExport` |
| §11 F4 页面级回归（无头 Chrome 实测） | 流水线编辑页（真实流水线 5 步）加载 + 资源面板展开 + 工具栏（返回/收起面板/预执行/保存）；`/pipelines/new` 添加步骤菜单（5 项）+ 点击首项新增 1 步；保存空名校验提示「请填写流水线名称」；预执行空步骤提示「没有可预执行的脚本」；工具页「添加工具」打开 `ToolDefEditor`（标题/步骤编辑/取消·保存），空名保存提示「请填写工具名称」 |
| §10.4 全量对齐补口 | 抽出 `noteExecRisk.resolveNoteExecRisk` 供预览弹框与查找面板共用：查找面板笔记执行也按正文单元聚合最高风险（替换原 hit.risk） |
| 编辑入口显性化与执行块接入 | 卡片头部图标改为常驻操作栏（`.embed-card-actions`：在笔记中调整 / 编辑内容 / 另存为实体 / 重新同步 / 还原为引用）；抽出 `forkSpec.ts` 与 `ForkEditModal` 共用；执行块面板：fork 单元 chip 加 fork 样式，点击直接开「在笔记中调整」；`wb-exec` 实体执行块的 `ExecUnitEditor` 新增「在笔记中调整（转为本地副本）」按钮，保存时原地把注释块替换为 fork 围栏（保留 unit id）；无头 Chrome 实测通过 |
| 拖入插入防损坏与损坏还原修复 | 新增共享 `safeNoteInsertOffset`：拖放 / 点击插入工具、流水线、执行块时，落点位于执行块（`wb-exec` / fork 围栏）或任意代码围栏内部则后移到块尾，有选区取选区末尾；`insertionOffset` / `insertEmbeds` / `insertEntityBatch` 全部接入；修复 `textareaOffsetFromPoint` 坐标基准（内容坐标系换算）导致拖放落点偏到末尾；`replaceEmbedSpec` 对损坏 fork 围栏额外清理残片（被插入内容提前闭合后的快照正文与原闭合围栏），「还原为引用」可完整还原；补单测与无头 Chrome 实测（拖入围栏内 / 光标在围栏内点击插入 / 选中区域后插入均不破坏原块，损坏笔记还原后无 JSON 残留） |
| 插入即卡片统一 + 图标操作栏 | 可执行笔记插入工具 / 流水线不再写 `wb-exec` 实心块（编辑器预览里是纯文本、无按钮），统一写引用态嵌入围栏（`wb-tool` / `wb-pipeline`），预览立即渲染卡片并带操作栏；执行单元仍由 `parseNoteExecUnits` 识别（新增 `viaFence` 标记），chip 点击改为打开「在笔记中调整」草稿编辑器（避免文本执行块编辑器误改围栏）；卡片操作按钮改为图标按钮（在笔记中调整 / 编辑内容 / 另存为实体 / 重新同步 / 还原为引用），悬浮 / 键盘聚焦显示 tooltip；`Icons.tsx` 新增 `IconSave` / `IconUndo` / `IconSliders` |

### 12.5 仍未完成

- 浏览器实测已覆盖：编辑页进入、卡片操作栏、卡片「在笔记中调整」弹窗、`wb-exec` 实体块转本地副本并保存持久化、fork chip 再次打开调整弹窗；尚未点击实测：另存为实体 / 重新同步（含 diff 弹窗）/ 还原为引用 / 损坏态；
- `pnpm test` 全量 44 项尚未一次性跑完（本轮逐条跑了新增与相关项）。
