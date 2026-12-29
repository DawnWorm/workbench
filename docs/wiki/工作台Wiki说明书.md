# My WorkBench 工作台 Wiki 说明书

> 适用版本：当前工作区代码（pnpm workspace，Fastify 5 + React 18 + SQLite WAL）
> 依据：源码（`apps/server`、`apps/web`、`packages/shared`）、设计文档（`docs/`）与运行态界面
> 阅读约定：文中「DB」均指 `<DATA_DIR>/workbench.db`；截图取自本机运行实例


## 0 系统总览

### 0.1 定位与架构

本地优先、跨平台的个人工作流工作台，做本机脚本执行、应用启动、知识检索与智能体 CLI 接入。数据保存在本机 `<DATA_DIR>`，不依赖云端。

| 层 | 技术 | 职责 |
|---|---|---|
| 后端 | Node 24 + Fastify 5 + TypeScript（strict） | REST API、WebSocket 推送、进程编排、SQLite 持久化 |
| 前端 | React 18 + Vite 6 + TypeScript | 七大页面、中英双语、三态主题、卡片/列表双视图 |
| 共享 | `packages/shared` | 领域模型、检索分词、执行块解析/派生、RAG 契约 |
| 平台层 | `PlatformAdapter`（mac / win / linux） | 应用扫描、图标、进程检测、打开方式、Home 目录 |
| 实时层 | `/ws` 通用事件流、`/ws/agent` 对话事件流 | 模块状态、批量进度、流水线日志、笔记执行、索引进度、智能体流 |

### 0.2 启动与配置

```bash
bash scripts/bootstrap.sh   # 初始化 Node / pnpm / 依赖
pnpm dev                    # 前台开发（前端 5173，后端 8787）
pnpm start:bg / pnpm status / pnpm restart / pnpm stop
```

| 环境变量 | 默认 | 用途 |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `8787` | 后端监听地址 |
| `DATA_DIR` | `./data` | SQLite、笔记正文、日志、备份根目录 |
| `CORS_ORIGIN` | `http://127.0.0.1:5173` | 允许的前端来源，逗号分隔 |
| `LOG_LEVEL` | `info` | 结构化日志级别 |
| `TOOL_EXEC_CONCURRENCY` | `10`（1~64） | 工具/流水线/笔记共享的启动并发闸门 |
| `TOOL_EXEC_QUEUE_MAX` | `64`（1~1024） | 批量执行排队总量上限 |
| `TOOL_EXEC_BATCH_TIMEOUT_MS` | `30000` | 批量执行整体超时 |
| `OCR_CONCURRENCY` | `4`（1~8） | OCR 并发度 |
| `AGENT_TURN_TIMEOUT_MS` | `3600000` | 智能体单轮默认超时（设置页可覆盖） |
| `NOTE_EXEC_*` | 见第 4 章 | 可执行笔记内核、超时、输出与日志保留策略 |

### 0.3 持久化布局

| 路径 | 内容 |
|---|---|
| `<DATA_DIR>/workbench.db` | 主库：模块、工具、设置、流水线、笔记元数据、执行日志、智能体会话索引与用量 |
| `<DATA_DIR>/search-index.db` | 独立内容索引库（FTS5），含 `meta / files / files_fts / ocr_texts` |
| `<DATA_DIR>/agent-sessions/<sid>.db` | 每智能体会话一个独立库（消息事件与大字段） |
| `<DATA_DIR>/notes/*.md`、`notes/assets/*` | 笔记正文与图片/附件二进制 |
| `<DATA_DIR>/logs/{tool-runs,pipeline-runs,search,open}` | 运行记录、脚本输出、检索与打开耗时日志 |
| `<DATA_DIR>/backups/*.json` | 删除前实体快照（最近删除） |
| `<DATA_DIR>/external-notes-recent.json`、`inline-tmp-manifest.json` | 外部 md 最近文件夹、内联代码临时目录清单 |

### 0.4 数据库表速查

| 表 | 归属章节 | 主要内容 |
|---|---|---|
| `modules` | 3 | 模块名称、启停脚本流水线、健康检查、打开地址 |
| `tools` | 6 | 四类工具定义、参数与运行时覆盖（JSON `payload`） |
| `pipelines`、`pipeline_runs`、`pipeline_run_steps` | 5 | 流水线定义与执行记录/步骤明细 |
| `notebooks`、`notes`、`note_assets` | 4 | 笔记本、笔记元数据、资源引用 |
| `note_exec_runs`、`note_exec_unit_runs` | 4 | 笔记执行会话与逐单元日志 |
| `agent_sessions`、`agent_usage`、`agent_usage_daily` | 1 | 会话索引、每轮用量、日聚合 |
| `settings` | 7 | `key='app'` 的单行 JSON 应用设置 |
| `meta / files / files_fts / ocr_texts`（索引库） | 2 | 本机内容索引与 OCR 文本 |
| `messages / blobs`（会话库） | 1 | 单会话归一化事件与超长字段 |

### 0.5 全局约定

- 执行前统一确认：工具、模块、流水线、查找动作、笔记执行入口均通过 `RiskConfirmHost` 二次确认；未设置风险视为 `low`，`high` 额外显示红色警示。确认在前端完成，执行环境没有隔离。
- 统一并发闸门：单点执行、批量执行、流水线脚本、笔记执行共享 `ToolExecutionGate`（默认 10），只限制同时启动的数量，常驻进程的稳态数量不受它约束。
- `${WB_HOME}` / `{{WB_HOME}}`：脚本、检查目标与工作目录中的机器路径变量，执行期替换为设置页的本机 Home；该变量必填且锁定工具同样读取当前值。
- 启动自动迁移：`Store.migrate()` 在建表后幂等补列，无需手工迁移；外链文件（正文、日志、备份）与 DB 元数据分离以控制主库体积。
- 查找入口：页内 `Cmd/Ctrl+K` 唤起查找覆盖层；工作台结果点「打开并仅显示该条记录」，列表页用 `?focus=<id>` 收敛到单条并跳过收藏、分组与拖拽。

### 0.6 API 与实时事件速查

REST 接口位于 `/api/`，另提供 `/health`、`/ready` 与两条 WebSocket 通道。

| 分组 | 主要端点 |
|---|---|
| 模块 | `/api/modules`、`/api/modules/:id/start\|stop\|status` |
| 工具 | `/api/tools`、`/api/tools/:id/execute\|runs\|runtime/preview\|runtime/diff\|runtime/sync`、`/api/tools/batch-execute`、`/api/tools-running`、`/api/runtime/candidates\|detect\|help-probe` |
| 流水线 | `/api/pipelines`、`/api/pipelines/step-kinds`、`/api/pipelines/:id/execute\|params\|runs`、`/api/pipelines/preview`、`/api/pipelines/runs/:runId/cancel\|input` |
| 笔记 | `/api/notes`、`/api/notebooks`、`/api/external-notes`、`/api/notes/:id/exec\|assets`、`/api/notes/export\|import/unpack\|batch-delete` |
| 查找与 RAG | `/api/search/workbench\|local\|index/*\|files/open\|apps/open`、`/api/rag/retrieve\|status` |
| 智能体 | `/api/agents`、`/api/agents/:id/options\|skills`、`/api/agent-sessions`、`/api/usage/summary`、`/api/skills/sync` |
| 设置与其他 | `/api/settings`、`/api/backups`、`/api/apps`、`/api/picker`、`/api/probe`、`/api/fonts/cjk` |

`/ws` 推送 `hello`、`status`、`tool.batch`、`pipeline.run`、`pipeline.openWithRequired`、`note.exec`、`search.index.progress`，新连接建立时补发全部模块状态。`/ws/agent` 接收 `start`、`cancel`，返回 `session`、`event`、`end`、`error`。

## 1 智能体（Agent CLI）

### 1.1 功能说明

直接对接本机主流智能体 CLI（`claude`、`workbuddy-code`、`codex`、`qoder`、`trae`、`dsh`），在首页发起无头对话。提供环境探测（绿点/灰点）、模型与权限档位选择、多轮续接、图片粘贴、`@` 引用文件、`/` 命令、结构化消息渲染（Markdown、思考过程、工具调用、命令日志、文件改动、计划清单、子任务）与用量统计日聚合；支持将 6 个内置工作台技能一键同步到智能体技能目录。

### 1.2 内置技能（workbench-skills）

`workbench-skills/` 随仓库提供 6 个可执行技能（Python 脚本 + `SKILL.md`），可一键同步到智能体的项目级或用户级技能目录，让智能体通过本地 API（`http://127.0.0.1:8787`）操作工作台：

| 技能 | 定位与特色能力 |
|---|---|
| `workbench-tool-manager` | 四类工具的批量创建/修改/删除/执行与不重名检查；内置完整 `ToolInput` 与 `Step` 结构定义，无需再检索源码 |
| `workbench-pipeline-manager` | 流水线编排（步骤串行/并行、失败策略、引用工具）、执行与状态查询 |
| `workbench-note-module-manager` | 笔记（Markdown 正文 ≤512KB、可执行笔记）、笔记本与模块（启停脚本、健康检查、打开地址）的创建与启停 |
| `workbench-executor` | 目标→计划→执行：先只读 `plan`，逐条说明关键词一致性、`risk` 等级、是否需新建实体；无匹配时停下不臆造；`run` 前强制人工确认 |
| `workbench-doctor` | 体检与修复：只读 `scan` 分级报告（`error` 路径缺失/引用失效、`warn` cwd 或解释器未指定、`info`）；白名单目录内检索候选路径、切换运行时版本、白名单下载（SHA256 校验 + 二次确认 + 回滚）安装，不可修复则建议删除（服务端自动备份） |
| `workbench-rag` | 只读本机知识检索：`status` → 问题关键词化（2~5 个高信息量词）→ `POST /api/rag/retrieve` → 按 `citation` 逐条标注路径与行号作答；只读免确认，索引不可用或 OCR 未完成时明确降级 |

统一安全闸门：所有写操作经 `_shared/wb_api.py` 打印变更计划并交互确认（无头环境需 `--yes` 或 `WB_CONFIRM=1`）；删除/install 需二次 `yes`；下载安装经 `_shared/downloader.py` 白名单 + SHA256 + 回滚。`workbench-rag` 只调用只读检索接口，不经过确认闸门。

### 1.3 技能同步机制与启用方式

去哪里同步：进入设置 → 智能体设置 → 技能同步面板（`screenshots/scene-skill-sync.png`）。选择同步层级（项目级 / 用户级 / 两者），可勾选「启用智能体后自动同步」，再点「立即同步」；也可在智能体列表中点「设为生效」时自动触发一次同步（同步失败仅提示，不阻断生效）。

![技能同步面板](screenshots/scene-skill-sync.png)

| 智能体 | 探测目录（相对 Home） | 项目级技能根目录 | 用户级技能根目录 | 目录规范状态 |
|---|---|---|---|---|
| `claude` | `.claude` | `.claude/skills` | `.claude/skills` | 已实测 |
| `workbuddy-code` | `.workbuddy` | `.workbuddy/skills` | `.workbuddy/skills` | 已实测 |
| `trae` | `.trae` | `.trae/skills` | `.trae/skills` | 已实测 |
| `codex` | `.codex` | `.codex/skills` | `.codex/skills` | 待验证 |
| `qoder` | `.qoder` | `.qoder/skills` | `.qoder/skills` | 待验证 |
| `dsh` | `.dsh` | `.dsh/skills` | `.dsh/skills` | 无安装目录时跳过 |

项目级相对 `WORKBENCH_PROJECT_ROOT`（默认仓库根），用户级相对当前用户 Home；源目录为仓库内 `workbench-skills/`（由 `_registry.json` 声明 6 个技能）。

同步规则：幂等执行：目标目录不存在则复制；存在且版本一致则跳过；版本不同则产生冲突，不静默覆盖，需在面板逐项选择「覆盖 / 另存 / 保留目标版本」。每轮先同步 `_shared` 共享脚本（按源内容指纹比对，变化则备份旧目录后覆盖，避免新技能脚本搭配旧 `wb_api.py`）；每个技能目录写 `.wb-skill.json` 记录版本；选择覆盖前先将旧目录备份到带版本后缀的目录。若目标 CLI 的探测目录不存在或映射表缺失，返回 `unsupported` 并跳过，不写任何文件。

哪里让技能可用：同步完成后，在智能体页输入框输入 `/` 唤出命令菜单 → 选择「技能」二级列表（读取 `GET /api/agents/:id/skills?scope=both`，列出项目级与用户级已同步技能），点选目标技能会把 `请使用技能「<name>」完成任务：` 写入输入框，补全任务后发送即可。无头对话模式不执行斜杠命令，用自然语言触发技能。列表提示「该智能体还没有已同步的技能」时，到设置 → 智能体设置 → 技能同步点「立即同步」。

### 1.4 解决场景

1. 统一对话入口：不想为每个 CLI 单独开终端，在首页选择 Trae CLI / Claude 并设置模型与权限后直接派活。
1. 带上下文的任务交接：用 `@` 引用工作目录中的文件、粘贴截图，让智能体按工作区文件定位问题；一轮结束后从「历史会话」续接或重命名。
1. 让智能体操作工作台：同步 `workbench-tool-manager`、`workbench-rag` 等技能后，智能体可通过本地 API 创建工具、体检脚本、按引用检索本机文档。

### 1.5 界面截图

场景 A：首页对话与模型/权限/工作目录选择（`screenshots/page-agent.png`）

![智能体首页对话](screenshots/page-agent.png)

场景 B：智能体设置，含生效智能体、默认模型/权限与单轮时长（`screenshots/scene-agent-settings.png`）

![智能体设置](screenshots/scene-agent-settings.png)

场景 C：技能同步面板见 1.3 节（`screenshots/scene-skill-sync.png`）。

### 1.6 字段用途说明

#### 界面与配置字段

| 字段 | 用途 |
|---|---|
| 生效智能体 `activeId` | 选择默认对话 CLI；未选择时自动取探针通过的第一个 |
| 默认模型 / 权限 `model` / `permissionMode` | 每智能体独立配置，留空跟随 CLI 默认；单次发送可在输入框临时覆盖 |
| 默认工作目录 `defaultCwd` | 智能体进程 cwd 与 `@` 文件扫描根目录；留空用后端进程目录 |
| 附加参数 `extraArgs` / 环境变量 `env` | 透传给 CLI 的额外启动参数与环境变量 |
| 单轮最长时长 `turnTimeoutMin` | 1~240 分钟，0/留空为默认 60 分钟，下一轮生效 |
| 技能同步层级 `scope` | `project`（当前工作台目录）/ `user`（全局）/ `both` |
| 启用后自动同步 `autoOnActivate` | 切换生效智能体成功时自动执行技能同步 |
| 对话请求 `prompt / cwd / resumeSessionId / appSessionId / model / permissionMode / images` | WS `start` 帧字段；`resumeSessionId` 为 CLI 会话 id，`appSessionId` 为工作台会话索引 id |
| 事件类型 `AgentChatEvent` | `session.started / env.info / message.delta / thinking.delta / tool.call\|result / command.* / file.change / todo.updated / usage / error` 等，前端据此渲染结构化块 |

权限档位：`default`（敏感操作确认）、`plan`（只读规划）、`acceptEdits`（自动接受编辑）、`bypassPermissions` / `yolo`（全放行，仅隔离环境）、`read-only`、`workspace-write`、`danger-full-access` 等，按各家 CLI 实际声明列出。

### 1.7 数据库设计

| 表 | 关键字段 | 说明 |
|---|---|---|
| `agent_sessions` | `id, agent_id, title, preview, cwd, model, permission_mode, cli_session_id, message_count, bytes, status, created_at, updated_at` | 主库小字段索引；列表用 keyset 分页（`updated_at < before`），禁止 OFFSET |
| `agent_usage` | `id, session_id, turn, agent_id, model, model_reported, permission_mode, cli_version, project, mode, status, started_at, ended_at, duration_ms, api_duration_ms, ttft_ms, num_turns, input/output/cache_read/cache_creation/reasoning_tokens, cost_usd, credits, cost_basis, usage_source, tool_calls, command_calls, command_failures, file_changes, errors, env_summary, raw_usage` | 每轮一行；token/费用缺失写 `NULL` 而非 0，保留「无数据」语义 |
| `agent_usage_daily` | `date, agent_id, model, project` 主键；`turns, ok/error/cancelled_turns, token/cost 列, duration_ms, tool_calls, usage_reported_turns` | 同事务增量 upsert，仪表盘只读此表；`usageCoverage = 有上报轮次 / 总轮次` |
| `<sid>.db: messages` | `seq, turn, kind, created_at, truncated, item_json` | 每会话独立 SQLite，一行一个归一化事件，读取端折叠成消息流 |
| `<sid>.db: blobs` | `id, message_seq, encoding, bytes, data` | 序列化超 8KB 的大字段 gzip 后外置，>1MB 截断；LRU 缓存 5 个连接 |

### 1.8 流程说明

1. `GET /api/agents` 逐个探测 CLI 路径与版本 → 返回可用性与能力声明（模型来源、流式、思考、用量字段）。
1. `GET /api/agents/:id/options` 获取模型清单（动态 CLI / 配置文件 / 内置静态 / 无）与权限档位、斜杠命令。
1. 输入框 `Enter` 发送 `WS /ws/agent` 的 `start` 帧；服务端 `AgentService.startTurn` 创建或复用 `appSessionId`，解析 CLI 会话 id 与工作目录。
1. `ChatSession` 启动 CLI 无头进程，逐行解析输出并归一化为 `AgentChatEvent`；`seq` 递增经 WS 推送。
1. 轮次结束后采集用量 → 同事务写 `agent_usage` 与 `agent_usage_daily` → 刷新 `agent_sessions` 摘要与 `cli_session_id`。
1. 发送 `cancel` 或关闭 WS 连接时终止当前 CLI 进程，避免僵尸。

### 1.9 风险点与局限性

- 无头模式限制：内嵌终端（TUI 透传）仍在规划中；默认/手动权限在 headless 下对需要确认的操作可能直接拒绝。
- 连接即生命周期：页面关闭会取消正在运行的智能体进程，长任务需保持页面打开。
- @ 文件扫描有界：最多 4000 条、深度 4 层、跳过 `node_modules` 等重目录，结果缓存 30 秒；超大规模项目可能列不全。
- 用量非全量：各家 CLI 上报字段不一，缺失项以 `null` 展示为「无数据」，费用可能为估算值（UI 标注不可信）。
- 技能目录映射差异：claude / workbuddy-code / trae 已实测；codex / qoder 的项目级目录规范待验证，dsh 无技能目录会按 `unsupported` 跳过；版本冲突不静默覆盖。


## 2 查找与本地知识库

### 2.1 功能说明

统一检索四类对象：工作台内容（模块、工具、流水线、笔记）、已安装应用、本机文件名、本机正文内容（FTS5）。支持空格分词、双引号精确短语、拼音全拼/首字母匹配（工作台标题与应用名）、高级选项只收窄本次检索（目录/类型/后缀/匹配方式）、两段式渲染（先快结果后内容补齐）、文件打开/定位/选择打开方式。另提供只读 RAG 检索（`POST /api/rag/retrieve`）：基于本机索引分块打分并返回带 citation 的上下文，供智能体技能调用。

### 2.2 解决场景

1. 忘记入口位置：输入 `workbench` 一次列出相关工具、笔记、本机文件与应用，直接「执行」「打开」或「所在位置」。
1. 按正文找出处：在 `~/code`、`~/Documents` 建好内容索引后，搜「并发上限」「OCR」可命中文档/代码/PDF/Office 片段并高亮；扫描件由本机 OCR 补录。
1. 智能体引用本机资料：`workbench-rag` 技能按目录与预算取回 topK 分块与行号引用，用于回答「某配置在哪里定义」，索引未就绪时返回结构化降级结果。

### 2.3 界面截图

场景 A：检索入口与范围提示（`screenshots/page-search.png`）

![查找入口](screenshots/page-search.png)

场景 B：关键词 `workbench` 命中工作台实体并显示命中字段与风险标签（`screenshots/scene-search-results.png`）

![查找结果](screenshots/scene-search-results.png)

场景 C：设置 → 查找与索引，含检索目录（用户自行添加）、开关、类型与 OCR（`screenshots/scene-settings-search.png`）

![查找与索引设置](screenshots/scene-settings-search.png)

### 2.4 字段用途说明

检索设置（`Settings.search`）

| 字段 | 用途 |
|---|---|
| `defaultDirs` | 检索目录绝对路径清单（初始为空，由使用者添加，去重、去嵌套）；高级选项只能选这些目录或其子目录 |
| `contentEnabled` | 内容检索总开关；关闭时仅按文件名检索，已有索引保留但不使用 |
| `autoRefresh` | 周期性自动增量扫描（默认关）；关闭时仅手动「立即更新」 |
| `everythingPath` | Windows 下 `es.exe` 手动关联路径，自动探测失败时兜底 |
| `index.typeGroups` | 建索引的类型组：`text / code / pdf / office / image`，至少保留一种 |
| `index.ocr` | 扫描件与图片 OCR 开关；关闭时 `image` 类型不可启用 |
| `index.excludes` | 追加排除规则（目录名或相对 glob） |
| `index.maxTextBytes` / `maxDocBytes` | 单文件抽取上限，默认 2MB / 50MB |
| `index.ocrMaxPages` / `maxFiles` | OCR 单文档最大页数 30 / 索引文件总数上限 200000 |

#### 查询与结果字段

| 字段 | 用途 |
|---|---|
| `q / terms` | 查询词；空格分隔 AND，双引号短语精确匹配 |
| `dirs / types / exts / mode / fast / limit` | 高级收窄参数；`mode=name\|name+content`，`fast=1` 不等遍历兜底，默认 limit 30（上限 300） |
| `WorkbenchHit` | `entity, id, name, description, category, matchedFields, snippet, score, actions, risk` |
| `AppHit` / `LocalFileHit` | `appId`；`path, kind, group, size, mtime, matchedBy(name\|content\|ocr), snippet, actions` |
| `IndexStatus` | `state`（9 态）、`serving / servingVersion`、`filesIndexed / sizeBytes / baselineSizeBytes`、`manifestFingerprint`、`progress`、`ocr` |
| `RagRetrieveRequest` | `query, keywords, topK(1~50,默认 8), budgetChars(1000~32000,默认 8000), maxPerDoc(1~5,默认 3), timeBudgetMs(1000~30000,默认 4500), dirs, types, includeNotes, includeOcr` |
| `RagRetrieveResponse` | `plan, chunks(含 citation、行号/偏移、score、matchedTerms), docs, stats, degraded` |

### 2.5 三平台检索实现与能力修复

文件名检索（原生引擎优先，缺失时自动降级到遍历兜底）：

| 平台 | 原生文件名检索 | 内容与 OCR 抽取 | 缺失时的修复入口 |
|---|---|---|---|
| macOS | `mdfind -onlyin <dir> 'kMDItemFSName == "*词*"cd'`（Spotlight） | 自建 FTS5；PDF 由 `pdfjs-dist` 抽取；OCR 走系统 Vision（`swiftc` 首次编译辅助程序，需 macOS 11+） | `ocr.mac-version` 攻略笔记（仅说明升级路径） |
| Windows | Everything CLI `es.exe`（`es -n -i -p -path <dir> <terms>`；优先设置页手动关联，其次 PATH 与常见安装目录；输出按 GBK 兜底解码） | 自建 FTS5；PDF 同上；OCR 走 WinRT/.NET 中文识别，需系统中文 OCR 语言包 | `native.everything`（自动安装 Everything 与 es.exe）、`ocr.win-zh`（提权安装中文 OCR 语言包） |
| Linux | 依次探测 `plocate` → `tracker3` → `recollq` | 自建 FTS5；PDF 同上；OCR 走 `pdftoppm + tesseract + chi_sim` | `ocr.linux-tesseract`、`ocr.linux-pdftoppm`（按 apt/dnf/pacman 安装） |

遍历兜底（`WalkNameProvider`）：BFS + 16 路并发（上限 32），跳过符号链接、隐藏目录、`.git/node_modules/.ssh/.aws` 等重目录与敏感目录，Windows 额外跳过系统目录；路径清单缓存 45 秒（最多 20 组目录），扫描上限 200000 条、时间预算 35 秒，截断结果不缓存以免持续漏命中。

内容检索三平台一致：均由 `ContentProvider` 查询独立 FTS5 索引（中文重叠二元组 + 英文标识符细分，BM25 排序），再按配额回读原文做字面校验并生成高亮片段；图片与扫描件命中来自 `ocr_texts`。查询异常时惰性降级为仅文件名检索。

内置攻略笔记（快捷修复）：`CapabilitiesService` 每 30 秒缓存检测 PDF 抽取、原生文件名后端与 OCR 环境，返回 `guideNoteId`；`GuideNoteService` 在「workbench环境准备」笔记本中按当前平台幂等创建 5 篇可执行笔记（不覆盖用户编辑，清理其他平台的历史内置笔记）。设置页「能力检测」行点击「查看攻略」直达对应笔记，笔记内提供平台条件执行块（如 `Add-WindowsCapability` 提权安装中文语言包、Everything 静默安装、Linux 包管理器安装命令），装完回到设置页点击「重新检测」即可恢复能力。

### 2.6 数据库设计

独立索引库 `<DATA_DIR>/search-index.db`（与主库分离，建库/重建在 `search-index.build.db` 完成并原子切换，旧库 `search-index.prev.db` 继续服务）：

| 表 | 关键字段 | 说明 |
|---|---|---|
| `meta` | `key, value` | `schema_version, tokenizer_version, manifest_fingerprint, built_at, last_scan_at, scope_json, size_baseline, files_indexed` |
| `files` | `id, path UNIQUE, name, ext, kind, size, mtime, state, error, ocr_done_pages, indexed_at` | 清单与抽取状态；`idx_files_state`、`idx_files_name` |
| `files_fts` | `body`（FTS5 `content=''`, `contentless_delete=1`, `detail='full'`, `unicode61`） | 只存分词词项与位置，不存原文；中文重叠二元组 + 英文标识符细分；回读原文做字面校验 |
| `ocr_texts` | `file_id, text, pages_done, created_at` | OCR 渐进结果，与 `files.ocr_done_pages` 协同 |

主库 `settings` 中 `search` 键保存本节设置；内置攻略笔记通过 `notebooks/notes.builtin_key` 幂等种子，不覆盖用户编辑。

### 2.7 流程说明

1. 检索：输入词解析 → 并行调用工作台实体（名称/描述/别名/分类/拼音）、已安装应用、原生文件名（`mdfind` / Everything `es.exe` / 遍历兜底）与内容 FTS5 → 按相关度融合去重 → `fast=1` 先渲染快结果，35 秒内补齐内容结果。
1. 索引建立：`prescan` 估算文件数与体积 → 用户确认 → 后台按清单抽取（文本/PDF/Office）与分词写入 `build.db` → 收尾切换为当前库。
1. 增量更新：启动 30 秒后首轮、每 10 分钟或手动 `refresh`；对比清单指纹与 mtime，仅重索引新增/变更文件；OCR 任务后台排空，不阻塞索引就绪。
1. 安全约束：高级目录必须是默认目录或其子目录（`realpath` 校验）；「打开方式」只接受服务端下发过的命令候选；「打开应用」只接受本轮已下发的 `appId`。

### 2.8 风险点与局限性

- 非实时：新文件需等启动后首轮、周期扫描或手动更新；首次大目录建索引期间仅文件名可用。
- 查询语义边界：中文单字不搜内容；英文按词/词前缀；中文按连续子串，多个概念用空格分隔；本机文件名不做拼音（拼音仅用于工作台标题与应用名）。
- 额外存储占用与索引膨胀：
- 预估口径：`prescan` 按「待索引文件原文总字节 × 40%~55% + 每文件约 250 字节元数据」给出体积区间；本机 Spike 实测（203 文件 / 1.64 MB 语料）FTS5 `detail='full'` 索引为 0.75 MB（占原文 45.6%），不同文本构成会在 40%~55% 间浮动。例如 300 MB 文本约需 120~165 MB 索引，10 万文件另计约 25 MB 元数据。
- 重建期峰值：重建写入独立的 `search-index.build.db`，Windows 原子替换时另保留 `search-index.prev.db`，期间磁盘峰值约为当前索引的 2~3 倍；开启 OCR 后 `ocr_texts` 还会额外保存识别文本。
- 墓碑膨胀：FTS5 删除/更新采用 `contentless_delete=1` 的 rowid 删除重插，墓碑不回收；实测删除重插 20% 行体积 +23.7%，执行 `optimize` 反而涨到 1.86×，因此不要对 `files_fts` 执行 `optimize`。状态接口暴露 `sizeBytes` 与 `baselineSizeBytes`，超过基线 1.5 倍时设置页提示重建，重建/清理是唯一回收路径。
- 上限跳过：超过 `maxFiles`（默认 200000）、单文本/代码 2MB、单 PDF/Office 50MB 或 OCR 30 页的文件被跳过，仅保留文件名命中。
- 抽取与 OCR：旧版 `.doc/.xls/.ppt` 仅按文件名命中；OCR 为渐进增强，手写体/复杂表格识别率有限，Linux 需系统已装 `tesseract + chi_sim + pdftoppm`；macOS `mdfind` 受 Spotlight 隐私排除影响。
- 平台与快捷键：系统级全局快捷键不可用，仅页内 `Cmd/Ctrl+K`；Windows 默认仅当前盘符，`explorer /select` 对含空格路径在个别版本可能失败。


## 3 模块（本地项目 / 服务）

### 3.1 功能说明

把任意本地项目或服务抽象为一张卡片：配置启动/停止脚本流水线、健康检查与打开地址后，一键「启动 / 停止 / 打开」。运行状态由真实探测得出并通过 WebSocket 实时推送五态（`未启动 / 启动中 / 运行中 / 停止中 / 异常`）；启动就绪后自动在新标签页打开 `openUrl`。支持分类、收藏、置顶、拖拽排序、复制与删除备份。

### 3.2 解决场景

1. 一键拉起本地服务：为 `BiliNote 视频转文字` 配置启动脚本与 `http://127.0.0.1:3015` 健康检查，点「启动」后等待服务真正可访问再自动打开首页，无需手盯终端。
1. 多服务状态总览：在模块页集中查看多个本地项目的绿点/异常点与当前执行步骤，避免逐个切终端确认端口。
1. 外部进程也能同步：服务由笔记、工具或手动脚本拉起时，空闲探测仍会识别其健康状态，绿点不会停留在「未启动」。

### 3.3 界面截图

场景 A：模块卡片、状态徽标、打开地址与启停按钮（`screenshots/page-modules.png`）

![模块列表](screenshots/page-modules.png)

场景 B：新增模块表单，含名称、打开地址、启停脚本与健康检查（`screenshots/scene-modules-form.png`）

![新增模块表单](screenshots/scene-modules-form.png)

### 3.4 字段用途说明

| 字段 | 用途 |
|---|---|
| 名称 `name` / 描述 `description` / 别名 `aliases` | 卡片展示与查找匹配（含拼音全拼/首字母） |
| 启动脚本 `start` / 停止脚本 `stop` | `Pipeline` 结构（`steps[]`），按顺序执行；长驻服务后台运行 |
| 启动后打开地址 `openUrl` | 服务就绪后新标签页打开的 URL；为空则不自动打开 |
| 健康检查 `healthChecks[]` | `type`：`url`（HTTP 2xx/3xx）、`port`（TCP connect）、`script`（退出码 0）；`target` 支持 `${WB_HOME}`；`interval` 轮询秒数；`timeout` 超时秒数 |
| `pinned` / `favorite` / `category` / `sortOrder` | 置顶最前、收藏区展示、分类分组与拖拽排序权重 |
| `ModuleStatus` | `status`（五态）、`checks[]`（每项 `target, healthy, lastChecked`）、`currentStep`、`error` |

步骤字段（启停脚本复用第 5 章 Step 定义）：`name`、`type`（`script-file` / `inline`）、`command`、`shell`、`runtime`、`variants`（win/posix 平台变体）、`cwd`、`timeout`、`display`（`background`/`foreground`）、`onFail`、`lifecycle`（`daemon`/`once`）。

### 3.5 数据库设计

主库 `modules` 表（JSON 列保存脚本与检查配置，便于步骤结构扩展）：

| 列 | 类型 | 说明 |
|---|---|---|
| `id` | TEXT PK | UUID |
| `name` / `description` | TEXT | 名称、描述（默认 `''`） |
| `aliases` | TEXT | JSON 字符串数组 |
| `start_pipeline` / `stop_pipeline` | TEXT | JSON `Pipeline`（默认 `{"steps":[]}`） |
| `health_checks` | TEXT | JSON `HealthCheck[]` |
| `open_url` | TEXT | 可空 URL |
| `pinned` / `favorite` | INTEGER | 0/1，增量迁移补列 |
| `category` / `sort_order` | TEXT / INTEGER | 分类与排序权重 |
| `created_at` / `updated_at` | INTEGER | 毫秒时间戳 |

运行状态不落库，保存在 `ProcessManager.statuses` 内存 Map，服务启动后 `probeAll()` 重新探测。

### 3.6 流程说明

1. `POST /api/modules/:id/start` → 校验 `WB_HOME` 必填 → 状态置 `starting` → 对启动流水线做一次全量预检（`preflightSteps`）→ `PipelineRunner.run()` 注入 `WB_HOME`、`WB_MODULE_NAME`。
1. 任一启动步骤失败 → `error`；有健康检查则保持 `starting` 并启动轮询，全部检查通过才置 `running`；无健康检查则脚本拉起成功即 `running`。
1. 状态稳定化：初次未就绪继续 `starting`；已就绪后连续 2 轮失败判 `error`，偶发单轮失败维持 `running`；检查未结束时跳过本轮防止堆积。用户主动启动后按检查项 `interval` 轮询（钳制 2~30 秒）；空闲探测固定 `IDLE_PROBE_INTERVAL_MS = 60000`（60 秒），用于服务启动后 `probeAll` 及模块停止后的后台监测。
1. `POST /api/modules/:id/stop` → `stopping` → 停止脚本预检并执行（失败仅告警，不阻断）→ 置 `stopped` → 有检查项时转入空闲探测。
1. 状态变化经 `EventEmitter → /ws` 推送；新连接建立时补发全部模块当前状态。

### 3.7 风险点与局限性

- 60 秒空闲探测的滞后性：模块状态由后台定时轮询得出。服务启动后首轮探测、模块「停止」后转入的空闲探测均固定 60 秒一次。因此当模块由外部脚本、笔记、工具或手动终端启动/停止时，界面绿点或「未启动」状态最长可滞后 60 秒（极端情况再加单次健康检查超时时间），且空闲态下初次检查不通过会直接显示「未启动」而非「启动中」。判断是否真正就绪应以健康检查地址/端口或日志为准，不要只凭绿点判断；如需立即校验，可点击「启动」由工作流切换到按检查项间隔（2~30 秒）的活跃探测。
- 探测依赖真实进程/端口：复杂自启动参数的 launcher、Wine/打包类应用可能漏判或延迟回落，界面仅表现为无绿点，不会阻止打开。
- 停止语义：停止脚本执行失败不阻断状态置 `stopped`；若进程未被真正终止，需结合日志人工核查。
- 状态非持久：服务重启期间模块状态重置，由启动后探测重新判定，可能有短暂「未启动」窗口。
- Windows `.sh` 依赖：需要 Git Bash（优先解析真实路径，避免误用 WSL 存根）或 WSL，缺失时预检明确报错；Home 未设置会阻止所有启动脚本。


## 4 笔记（超级笔记本）

### 4.1 功能说明

笔记本 + Markdown 正文，支持 KaTeX 公式、图片与附件（图片 ≤5MB、附件 ≤50MB）、全文检索、颜色标记、收藏/置顶、批量分类/删除、拖拽排序，以及 JSON / ZIP / 可执行 Markdown / Word / PDF 导出与导入。可执行笔记：正文内运行 Python / JS / Java / Shell 代码块或引用工具/流水线，逐单元实时推送输出与历史；外部 md 工作区：就地读写磁盘 `.md` 文件夹而不入库；引用派生（fork）：将嵌入的工具/流水线转为笔记内本地副本独立调整。

### 4.2 解决场景

1. 可执行操作手册：在「启用 Vision OCR（macOS）」类笔记中写步骤说明与执行块，可直接点播放按钮执行并查看每个单元的退出码与输出，执行前统一二次确认。
1. 整理既有 Markdown 资料：从文件夹导入 `.md` 时自动把受支持的代码块转换为可执行块；也可选择「打开外部文件夹」直接就地编辑原文件，用 `mtimeMs` 防止外部改写的覆盖冲突。
1. 跨机器迁移笔记与依赖：导出 ZIP 时一并打包笔记本、正文、图片及所引用的工具/流水线快照；导入时检测同名/同 ID 冲突，逐项选择跳过、覆盖或另存副本并改写正文引用。

### 4.3 界面截图

场景 A：笔记本分组与笔记卡片（`screenshots/page-notes.png`）

![笔记列表](screenshots/page-notes.png)

场景 B：笔记预览，含正文、执行入口与导出/编辑（`screenshots/scene-notes-preview.png`）

![笔记预览](screenshots/scene-notes-preview.png)

场景 C：笔记执行前风险确认（`screenshots/scene-notes-risk-confirm.png`）

![笔记执行确认](screenshots/scene-notes-risk-confirm.png)

### 4.4 字段用途说明

#### 笔记与笔记本

| 字段 | 用途 |
|---|---|
| `Notebook.name / color / sortOrder / builtin_key` | 笔记本名称（唯一）、颜色标识、排序、内置攻略幂等键 |
| `Note.name / description / body / color` | 标题、一句话描述、Markdown 正文（上限 524288 字符）、9 色标识 |
| `favorite / pinned / notebookId / sortOrder` | 收藏、置顶、归属笔记本（删除笔记本时置空，不级联删笔记）、排序 |
| `executable / execConfig / builtin_key` | 是否开启执行入口（唯一准入依据）、按语言执行配置、内置键 |
| `bodyMissing` | 只读标记：正文文件缺失时为 true，保存后重建文件 |
| `NoteAsset` | `filename`（ASCII 落盘名）、`originalName`、`mime`、`size`、`kind(image\|attachment)`、`createdAt`；按 `filename` 引用计数决定是否删物理文件 |

#### 执行配置与运行

| 字段 | 用途 |
|---|---|
| `execConfig.runtimeOverrides` | 按语言（python/js/java/shell）保存的锁定运行时快照 |
| `execConfig.interpreters / javaHome` | 按语言指定解释器绝对路径；JDK 路径优先于 java 快照 |
| `execConfig.env / programArgs / cwd / timeoutMs` | 注入环境变量、启动参数、工作目录（默认笔记根目录）、单块超时覆盖 |
| `NoteExecStartInput` | `mode(all\|single)`、`unitId/unitIds`、`onFail(abort\|continue)`、`args`（统一/分单元参数） |
| `note_exec_runs` / `note_exec_unit_runs` | 会话（`mode,status,on_fail,platform,started_at,ended_at,error`）与单元（`unit_id,kind,label,language,entity_id,status,exit_code,error,output,truncated`） |

外部工作区：`ExternalNoteRef`（`relPath, name, mtimeMs, size`）、`ExternalFileRead`（`body, mtimeMs, eol`）、`ExternalFileWriteInput`（`path, body, expectedMtimeMs`，不一致返回 409）。

### 4.5 数据库设计

| 表 | 关键字段与约束 | 说明 |
|---|---|---|
| `notebooks` | `id PK, name UNIQUE, color, sort_order, created_at, updated_at, builtin_key` | 独立分类实体；`idx_notebooks_name / sort` |
| `notes` | `id PK, name, description, file UNIQUE, color, favorite, pinned, notebook_id → notebooks(id) ON DELETE SET NULL, sort_order, created_at, updated_at, executable, exec_config, builtin_key` | 表内只存正文文件名；正文落 `<DATA_DIR>/notes/*.md`；`exec_config` 为 JSON 容错解析 |
| `note_assets` | `id PK, note_id → notes(id) ON DELETE CASCADE, filename, original_name, mime, size, kind, created_at` | 引用计数来源；物理文件在 `notes/assets`；`idx_note_assets_file` |
| `note_exec_runs` | `id PK, note_id → notes(id) ON DELETE CASCADE, note_name, mode, status, on_fail, platform, started_at, ended_at, error` | 执行会话，一次执行一条 |
| `note_exec_unit_runs` | `id PK, run_id → note_exec_runs(id) ON DELETE CASCADE, unit_id, kind, label, language, entity_id, status, exit_code, error, output, truncated, started_at, ended_at` | 单元日志，输出超上限置 `truncated`，按 30 天清理 |

`external-notes-recent.json` 仅存 `{path, openedAt}`；外部 `.md` 内容永不写入工作台 DB。

### 4.6 流程说明

1. 编辑/存储：新建或保存笔记 → 元数据写 `notes` 表、正文写 `notes/<file>.md`；粘贴/上传图片先落 `notes/assets` 并登记 `note_assets`，删除时按引用计数清理物理文件。
1. 导入：解析 JSON/ZIP 包或 `.md` 文件 → 依赖实体收集与冲突检测 → 用户选择策略（跳过/覆盖/另存副本）→ 落地实体并改写正文引用 → 批量写元数据与资源。
1. 可执行笔记：`parseNoteExecUnits()` 按当前平台解析执行块（`wb-exec` 代码、`wb-tool` 工具、`wb-pipeline` 流水线、引用/派生围栏）→ 必填参数弹窗 → 串行执行单元（Python/JS/Java 复用常驻内核，Shell/工具/流水线复用执行链路）→ `/ws` 逐单元推送 → 结束写两张执行日志表。
1. 外部工作区：打开文件夹建立内存会话 → 列出 `.md` 清单 → 读取正文并记录 `mtimeMs`/换行风格 → 保存时比对 `expectedMtimeMs`，冲突给出「重新加载/覆盖」选择 → 就地写回原文件。

### 4.7 风险点与局限性

- 双存储一致性：DB 元数据与正文文件分离，文件被外部删除时以 `bodyMissing` 兜底；直接改 DB 可能导致正文与元数据不一致。
- 体积与附件上限：正文 ≤512KB、图片 ≤5MB、附件 ≤50MB；导入 ZIP 请求体上限 70MB。
- 执行无沙箱：代码与工具在本机以当前用户权限真实执行；高风险命令虽经二次确认，但不提供隔离；派生快照中 `secret` 参数会脱敏回源，但硬编码在命令文本中的密钥仍会以明文进入正文与备份（保存时给疑似密钥提示）。
- 派生快照不同步：fork 后本地副本不自动跟随来源实体更新，仅常驻徽标 + 来源更新提示 + 显式「重新同步」；快照损坏时跳过执行并提示还原；副本过大（默认 8KB / 20 步）仅提示不拦截。
- 执行资源边界：内核空闲 10 分钟回收、最多 8 个；代码超时默认 60 秒、Shell 300 秒；输出上限 1MB 截断；日志保留 30 天；JDK 8 使用独立进程，片段间变量不共享（JDK ≥9 用 JShell 共享内核）。
- 外部文件冲突：以 `mtimeMs` 乐观锁避免静默覆盖，但外部编辑器未改变 mtime 的写入仍可能冲突失败。


## 5 流水线（编排与执行）

### 5.1 功能说明

将多个工具与脚本编排为可复用、可观测的流水线。支持 4 种步骤类型（`script` 脚本、`open` 打开文件夹/文件、`app` 打开应用、`bookmark` 打开网址），步骤内多脚本可串行或并行，支持引用已有工具（执行期解析最新版本）、内联命令/多语言内联代码、复用已有流水线、必需参数声明、预执行草稿（不落库、不留执行记录）、执行历史与日志、WebSocket 实时进度与执行中打开方式交互选择。列表页支持勾选导出 / 导入流水线 JSON，用于备份或分享。

### 5.2 解决场景

1. 发布流程标准化：把「更新 workbench 代码 → 重启服务 → 打开前端」编排为一条流水线，一次点击完成，进度与每步日志实时可见。
1. 混合动作编排：先并行跑两个构建/检查脚本，再打开产物文件夹与项目主页；没有默认打开方式的文件在执行时挂起询问，由用户选程序后继续。
1. 先试后存：在编排页写草稿后点「预执行」，在本机真实跑一遍验证命令与参数，不保存也不产生正式执行记录。

### 5.3 界面截图

场景 A：流水线列表与执行入口（`screenshots/page-pipelines.png`）

![流水线列表](screenshots/page-pipelines.png)

场景 B：编排页基础属性（`screenshots/scene-pipelines-editor.png`）

![流水线编辑器](screenshots/scene-pipelines-editor.png)

场景 C：添加步骤类型菜单（`screenshots/scene-pipelines-steps.png`）

![步骤类型菜单](screenshots/scene-pipelines-steps.png)

### 5.4 字段用途说明

| 字段 | 用途 |
|---|---|
| `PipelineDef.name / description / risk / pinned / favorite / category / sortOrder` | 名称（必填）、描述（步骤变更自动同步标记块）、风险等级、展示与分组；编辑不改变排序 |
| `PipelineStep.id / name / kind` | 步骤标识、名称、类型（`script\|open\|app\|bookmark`） |
| `mode` | 步骤内多脚本执行方式：`serial` / `parallel` |
| `onFail` | 非脚本步骤失败策略：`abort` / `continue`（缺省 abort） |
| `PipelineScript.source / toolId / label` | `tool` 引用工具 id（执行期解析最新定义）或 `inline` 内联脚本；`label` 为展示名快照，工具删除后仍可显示 |
| `PipelineScript.step` | 内联脚本定义，复用 Step 字段；`params` 参数定义，`args` 预设参数值（留空则执行时必填），`runtimeOverride` 锁定运行环境 |
| `OpenStepConfig` | `target(folder\|file)`、`path`（支持 `${WB_HOME}`）、`openWith`、`openWithOptions[]`、`openPolicy(ask\|fail)` |
| `AppStepConfig` / `BookmarkStepConfig` | `appId`（bundleId / exe 路径 / .desktop 名）、`displayName`；`url`（仅 http/https） |
| `Step` | `type(script-file\|inline)`、`command`、`shell`、`runtime`、`variants(win\|posix)`、`cwd`、`timeout`、`display(background\|foreground)`、`onFail`、`lifecycle(daemon\|once)` |
| `ToolParam` | `name, label, description, type(string\|number\|boolean\|enum\|path\|secret), required, mode(user\|fixed), default, value, options, inject(env\|positional\|flag\|template), pattern, min, max, origin, secretRef` |
| `PipelineRun / PipelineStepRun / PipelineScriptRun` | 运行状态（`running\|succeeded\|failed\|cancelled`）、单元状态（含 `pending\|awaitingInput`）、`currentStepIndex`、`error`、`logPath`、`scripts[]` |

### 5.5 数据库设计

| 表 | 关键字段 | 说明 |
|---|---|---|
| `pipelines` | `id PK, name, description, risk, pinned, favorite, category, sort_order, steps(JSON), created_at, updated_at` | `steps` 内嵌完整步骤/脚本定义，与 `tools.payload` 同构 |
| `pipeline_runs` | `id PK, pipeline_id, pipeline_name, status, current_step_index, total_steps, started_at, ended_at, error` | 执行汇总；`idx_pipeline_runs_pipeline` |
| `pipeline_run_steps` | `(run_id, step_id) PK, step_index, step_name, kind, status, started_at, ended_at, exit_code, error, log_path, scripts(JSON)` | 步骤级快照与脚本级状态（含 `logPath`，日志正文落 `<DATA_DIR>/logs/pipeline-runs/<runId>/`） |

删除流水线时在同一事务内级联删除其运行汇总与步骤明细，并尽力清理日志目录；删除前写快照到 `data/backups`。

### 5.6 流程说明

1. 同步段 `POST /api/pipelines/:id/execute`：校验 `WB_HOME` → 遍历步骤与脚本做 `preflightSteps` 预检 → 收集用户入参并与步骤预设值合并、`validateParamValues` 二次校验 → 创建 `pipeline_runs` + `pipeline_run_steps` 行 → 返回 `runId` 并启动后台编排。
1. 异步段 `orchestrate`：步骤严格串行；步骤内按 `mode` 串行或并行执行动作，每个动作经全局闸门 `gate.acquire()`；日志逐行写文件并经 `/ws` 推送 `pipeline.run` 增量。
1. 交互挂起：`open` 步骤无默认打开方式且 `openPolicy=ask` 时置 `awaitingInput`，推送 `pipeline.openWithRequired`；用户通过 `POST /api/pipelines/runs/:runId/input` 提交候选命令后恢复；超时按失败处理。
1. 失败/取消：并行步骤中任一脚本失败会终止同步骤兄弟动作；步骤 `onFail=continue` 可继续后续步骤；取消仅标记未启动项为 `cancelled` 并向运行中脚本发取消信号。
1. 预执行：`POST /api/pipelines/preview` 直接接收草稿 `steps[]`（最多 50 步），复用相同执行链同步返回结果，不写库、不留记录。

### 5.7 风险点与局限性

- 真实本机执行：预执行与正式执行均在本机真实运行、不做环境隔离；内联代码与本地脚本同风险等级，沿用风险确认与并发闸门。
- 取消与中断：取消不保证立即杀掉所有已启动子进程；服务重启后遗留的 `running` 记录在读取时标记 `interrupted`（不落库），需人工复查。
- 引用脆弱性：`source=tool` 执行期解析最新脚本（工具改动立即生效）；工具被删除后显示「工具已删除」且无法执行。
- 多语言内联代码边界：Java 仅支持单文件源码（片段自动包 `Main.main`，完整源码类名限 ASCII，依赖 JDK 11+，`package` 声明在 JDK <11 报错）；Node 混用 `import/require` 以 `.mjs` 优先；Python/Node 临时目录优先落在有效 `cwd` 下以保证依赖查找。
- 前台窗口语义：`display=foreground` 无法获取退出码，`lifecycle=once` 的一次性判定不生效；`open` 书签仅调用默认浏览器，不校验页面可达性。


## 6 工具（快捷入口）

### 6.1 功能说明

四类工具的统一管理入口：命令（多步脚本流水线，支持 Java / JS / Python / Shell 内联或本地脚本、`@param` 参数识别、前台/后台执行）、文件 / 文件夹、系统应用（自动扫描 macOS `.app` / Windows 开始菜单 / Linux `.desktop`、图标、真实进程状态、自动填名与打开方式兜底）、浏览器书签（Chrome / Edge / Firefox HTML 导入、一键折叠管理）。提供参数弹窗与记忆、运行环境探测/锁定/差异同步、命令执行记录与日志、批量执行（全局并发与队列上限）及执行前风险确认。

### 6.2 脚本命令的复杂配置

命令类工具由多步流水线、运行时、参数与平台变体组成：`command.start.steps[]` 按顺序执行，`command.stop` 用于停止，`command.params[]` 定义启动参数，`runtimeOverride` 决定是否锁定首步运行环境。

#### Step 字段逐项说明

| 字段 | 用途 |
|---|---|
| `name` | 步骤名，显示在模块当前步骤与执行日志中 |
| `type` | `script-file`（本地脚本文件路径）或 `inline`（直接填写命令/源码） |
| `command` | 脚本路径或内联命令/源码；支持 `${WB_HOME}`、`${WB_TOOL_NAME}`、`${WB_TOOL_CWD}`、`{{param}}` |
| `shell` | Shell 解释器：`bash` / `zsh` / `sh` / `cmd` / `powershell`；选 Python / Node / Java 运行时后由解释器接管 |
| `runtime` | 运行环境：`kind`（`shell` / `python` / `node` / `java`）、`interpreter`、`vmArgs`、`classpath`、`modulePath`、`entry`、`entryKind`（`source` / `jar` / `class` / `module`）、`version`、`env`；其中 `vmArgs` / `classpath` / `modulePath` 在步骤卡「运行环境高级项」按行填写 |
| `variants` | 平台变体 `win` / `posix`，分别覆盖命令、解释器或程序入口；执行前按主机平台取值 |
| `cwd` | 工作目录；留空用后端进程目录；选中的 Home 下路径会自动转为 `${WB_HOME}` |
| `timeout` | 超时秒数；`0` 表示不限制；仅对 `lifecycle=once` 生效，到点终止进程树 |
| `display` | `background`（后台管道，输出落日志）或 `foreground`（Windows 新开可见控制台窗口） |
| `lifecycle` | `daemon`（常驻，拉起后 0.5s 观察窗通过即返回）或 `once`（等待真正退出，按退出码判成败） |
| `onFail` | 失败策略：`abort`（中止后续步骤）或 `continue`（继续下一步） |

参数识别与注入：识别链为 `@param` 脚本头 → Python/Node/Java 静态文本扫描 → 显式 `--help` 沙箱探测（3s 超时、最小环境）。每个 `ToolParam` 支持 `name`、`label`、`type`、`required`、`mode`（`user` / `fixed`）、`default` / `value`、`options`、`inject` 与数值/正则约束。

| `inject` | 服务端行为 | 代码中如何读取 |
|---|---|---|
| `env` | 注入环境变量 `WB_ARG_<name>` | Python `os.environ` / Node `process.env` / Java `System.getenv` / Shell `$WB_ARG_<name>` |
| `flag` | 追加 `--<name>=<值>` 到程序参数 | Python `sys.argv` / Node `process.argv` / Java `args` |
| `positional` | 追加裸值到程序参数 | 同上，按位置读取 |
| `template` | 替换首步 `{{name}}` / `${name}`（裸值替换、不加引号，避免破坏脚本已有引号） | 直接写在命令或源码文本中 |

Java 且（Windows 或参数含空格/引号/反斜杠）时，程序参数自动写入 `@argfile`，避开引号转义问题。必填参数在弹窗与服务端各校验一次，支持「记住本次输入」。

平台变体与预检：`preflightSteps` 按扩展名/shell 提前检查 `.sh → bash`、`.ps1 → pwsh/powershell`、`.bat/.cmd → Windows`，避免 `ENOENT`；`${NAME}` 变量支持三层嵌套插值。

运行时锁定与差异同步：锁定后保存当时解析快照（`runtimeOverride.locked / resolved / basedOn`），首步运行环境完全隔离系统默认改动；`scriptFingerprint`（路径/mtime/size/at）检测脚本变更；`runtime/preview`、`runtime/diff`、`runtime/sync` 提供逐项差异勾选并维持锁定。

本机多版本环境由 `/api/runtime/candidates` 列出 nvm / uv 等安装目录，步骤内可指定其中一个版本；`/api/runtime/detect` 会清空缓存后重新探测。

典型配置结构：

```json
{
  "type": "command",
  "command": {
    "start": { "steps": [
      { "name": "拉取代码", "type": "inline", "shell": "bash",
        "command": "cd \"${WB_HOME}/code\" && git pull origin {{branch}}",
        "lifecycle": "once", "onFail": "abort", "timeout": 120,
        "variants": { "win": { "shell": "powershell", "command": "..." } } }
    ] },
    "params": [{ "name": "branch", "label": "分支", "required": true,
                 "mode": "user", "inject": "template", "default": "main" }]
  },
  "runtimeOverride": { "locked": true }
}
```

### 6.3 内联代码编写指南（Java / Node / Python / Shell）

在工具或流水线步骤中选择 `type=inline` 并把运行环境设为对应语言，即可直接编写源码。执行期由 `materializeInlineCode` 把源码落盘为临时脚本（位于 `cwd` 下的隐藏目录 `.wb-inline-XXXX`，不可写时回落系统临时目录），再按标准 `script-file` 入口执行；退出后自动清理（详见 6.10 实现原理）。

Java：是否必须写 `main`？`import` 怎么写？

工作台按「去掉注释与字符串后是否出现 `class / interface / enum / record` 声明」自动判定两种模式：

| 模式 | 判定 | 是否需要写 `main` | 能否写 `import` | 落盘文件 |
|---|---|---|---|---|
| 语句片段 | 无类型声明 | 不需要，工作台自动包进 `Main.main` | 不能（`import` 必须在类外，包进方法体会编译失败） | `Main.java` |
| 完整源码 | 有 `class / interface / enum / record` | 必须自己写 `public static void main(String[] args)` | 可以，写在类声明之前 | `<ClassName>.java` |

- 片段模式（最简写法）：直接写语句即可，自动包裹为 `public class Main { public static void main(String[] args) throws Exception { ... } }`，无需处理受检异常样板：

```java
System.out.println("hello world");
```

- 需要 `import`、顶层方法、类字段或自定义类名时，写完整源码（含 `main`）：

```java
import java.nio.file.Files;
import java.nio.file.Path;

public class Main {
  public static void main(String[] args) throws Exception {
    System.out.println(Files.readString(Path.of("data.txt")));
  }
}
```

- 约束与依赖：完整源码的类名（即文件名）仅限 ASCII 标识符 `[A-Za-z_$][\w$]*`；工作台提取 `public class` 或首个类型声明作为文件名，须与类名一致；其余代码（注释、字符串、输出）支持任意 Unicode，落盘 UTF-8 且编译带 `-encoding UTF-8`。片段中写 `import` / 顶层方法 / `package` / `return` 会由 `javac` 报错透出，按上表改成完整源码即可。单文件源码适合单文件程序；多文件工程或第三方依赖改用 `runtime.entryKind=jar` 或 `class`，并通过 `runtime.classpath`（`-cp`）/ `modulePath`（`-p`）指定依赖，JVM 参数放 `vmArgs`。单文件源码启动依赖 JDK 11+，JDK 8 需先编译为 class/jar。程序参数通过 `main(String[] args)` 读取，含空格或 Windows 下自动转 `@argfile`。

#### 依赖第三方 JAR 的场景与配置

JVM 依赖路径由步骤 `runtime` 承载，服务端与前端界面均已支持；最终命令固定按四段式拼装：`java [vmArgs] [-p modulePath] [-cp classpath] <entry> [programArgs]`。其中 `vmArgs` 放 `-Xmx`、`-Dfile.encoding=UTF-8` 等 JVM 参数；`classpath` 对应 `-cp`（路径数组由 `path.delimiter` 连接，macOS/Linux 为 `:`，Windows 为 `;`）；`modulePath` 对应 `-p`（JPMS 模块化）；所有字符串均做 `${NAME}` 变量插值。

| 场景 | 推荐配置 | 实际命令形态 |
|---|---|---|
| 依赖已打进可执行包（fat jar / shade） | `entryKind=jar`，`entry` 指向该 jar；无需 `classpath` | `java <vmArgs> -jar app.jar <args>` |
| 主类 + 外部第三方 jar（最常见） | `entryKind=class`，`entry=com.example.Main`，`classpath=["${WB_HOME}/lib/*", "${WB_HOME}/app.jar"]` | `java <vmArgs> -cp "/path/lib/*:/path/app.jar" com.example.Main <args>` |
| JPMS 模块化应用 | `entryKind=module`，`entry=my.module/com.example.Main`，`modulePath=["${WB_HOME}/mods"]` | `java <vmArgs> -p /path/mods -m my.module/com.example.Main <args>` |
| 内联 Java 代码需 `import` 第三方库 | 完整源码模式（含 `main`），`runtime.classpath` 指向依赖 jar 目录；JDK 11+ 单文件源码模式可配合 `-cp` | `java -cp "/path/lib/*" <临时目录>/Main.java` |

配置入口：三个字段均已在步骤卡的「运行环境高级项」中开放编辑，工具启动脚本、模块启停脚本与流水线内联脚本共用同一套控件。`vmArgs` 对所有语言模式显示，`classpath`（-cp）与 `modulePath`（-p）在 Java 模式下显示，每行一条，支持 `${NAME}` 变量；切换模式、入口或来源时会保留已填内容（切出 Java 时才清除 Java 专用路径）。保存时写入 `command.start.steps[i].runtime`，服务端 `resolveRuntime` 按平台拼接分隔符，差异同步（`runtime/diff`、`runtime/sync`）与「最终生效配置」预览均覆盖这三项。已锁定工具需同步差异或重新锁定后，界面改动才会进入生效快照。

也可通过 API 直接写入运行时字段（适合批量生成配置）：

```json
{
  "kind": "java",
  "entryKind": "class",
  "entry": "com.example.Main",
  "classpath": ["${WB_HOME}/lib/*", "${WB_HOME}/app.jar"],
  "modulePath": ["${WB_HOME}/mods"],
  "vmArgs": ["-Xmx512m", "-Dfile.encoding=UTF-8"]
}
```

需要手写 JVM 命令时，可将步骤设为 `type=inline`、`shell=bash`、`lifecycle=once`，`command` 写 `java -cp "${WB_HOME}/lib/*:${WB_HOME}/app.jar" com.example.Main {{arg}}`；Windows 变体把分隔符改为 `;` 并用 `powershell`。

注意事项：

- `-jar` 与 `-cp` 互斥：使用 `-jar` 时 JVM 会忽略 `-cp`，依赖必须已打进可执行 jar；否则应改用 `entryKind=class` + `classpath` 显式指定主类。
- classpath 传路径数组，分隔符由服务端按平台拼接，手写字符串在 Windows 上容易失效；推荐用 `${WB_HOME}` 或绝对路径，避免相对路径受 `cwd` 影响。
- 内联代码临时文件按 `entryKind=source` 执行，只能 `import` classpath 中已有的类；JDK 8 不支持单文件源码 + `-cp` 启动，需先 `javac -cp` 编译后用 `class` 入口运行。

Python：源码写 `main.py`，无需 `if __name__ == '__main__'`，内置 `PYTHONIOENCODING=utf-8` 与 `PYTHONUNBUFFERED=1`。临时目录优先建在 `cwd` 下，可直接 `import` 项目内模块；回落系统临时目录时自动注入 `PYTHONPATH=cwd`。参数读取：`os.environ['WB_ARG_<name>']`（env）、`sys.argv`（flag/positional）、`{{name}}`（template 直接替换）。注意 `cwd` 决定相对路径基准，`__file__` 指向临时文件，读写业务文件建议使用绝对路径或 `${WB_HOME}`。

Node / JavaScript：按语法推断后缀：含 `import/export` → `.mjs`，含 `require/module.exports` → `.cjs`，否则按最近 `package.json` 的 `type` 决定 `.mjs` / `.js`。ESM 下 `require` 不可用（改用 `import` 或 `createRequire`）；临时目录在 `cwd` 下时 Node 可向上查找 `node_modules`。`.ts` 入口自动添加 `--experimental-strip-types`（Node 22.6+）。参数读取：`process.env.WB_ARG_<name>`、`process.argv`、`{{name}}`；注意 `{{name}}` 与 JS 模板字符串 `${name}` 的区分。

Shell：`shell` 可选 `bash` / `zsh` / `sh` / `cmd` / `powershell`；`lifecycle=once` 等待退出并按退出码判成败，`daemon` 拉起后 0.5 秒观察窗通过即返回。参数可用 `{{name}}` 模板替换或 `$WB_ARG_<name>` 读取；Windows 下 `.sh` 需 Git Bash / WSL，`.ps1` 需 PowerShell，否则预检直接给出 `sys:needBash` / `sys:needPowershell`。

#### 常见错误速查

| 报错 / 现象 | 原因 | 处理 |
|---|---|---|
| Java 报 `illegal start of expression` | 片段模式里写了 `import` | 改为完整 `class` + `main`，把 `import` 放在类外 |
| Java 报 `sys:javaClassInvalid` | 类名含非 ASCII 字符或与文件名不一致 | 类名限 ASCII `[A-Za-z_$][\w$]*`，中文可写在注释/字符串/输出中 |
| Java 单文件源码执行失败 | JDK < 11 不支持 `java <file>.java` | 升级 JDK 11+，或改用 JAR / Class + `classpath` |
| Node 报 `require is not defined` | 代码被识别为 `.mjs`（ESM） | 改用 `import`，或用 `createRequire` |
| Windows 报 `sys:needBash` | 执行 `.sh` 但无 Git Bash / WSL | 安装 Git Bash 或改用 `.ps1` / `.bat` |
| Python 找不到数据文件 | 相对路径以 `cwd` 为基准而非临时源码目录 | 使用绝对路径或 `${WB_HOME}` 变量 |

### 6.4 已安装应用列表的跨平台读取与读不到场景

`PlatformAdapter.listInstalledApps()` 按平台分别实现；`OpenService` 做 5 分钟 TTL 缓存，并记录「已下发」appId 集合（`knownApps`）用于打开校验，`GET /api/apps?refresh=1` 可强制重扫。

| 平台 | 扫描来源 | `appId` 形式 | 图标 / 进程检测 |
|---|---|---|---|
| macOS | `/Applications`、`/Applications/Utilities`、`/System/Applications`、`/System/Applications/Utilities`、`~/Applications`，深度 ≤2 的 `.app` 目录 | `.app` 绝对路径 | `Info.plist` 的 `CFBundleIconFile` → `sips` 转 PNG；`pgrep -x CFBundleExecutable` → 包内进程（剔除 Wine 基础设施）→ `lsappinfo` |
| Windows | PowerShell 遍历 `ProgramData` / `APPDATA` 下「开始菜单 → Programs」与 `PUBLIC\Desktop` 的 `.lnk`，经 `WScript.Shell` 解析存在的 `.exe` 目标并去重 | `.exe` 绝对路径 | `System.Drawing.ExtractAssociatedIcon`；`Get-Process` 按 ProcessName 精确比对，UWP 按 `AppUserModelID` 前缀；强制 UTF-8 输出防 GBK 乱码 |
| Linux | `/usr/share/applications`、`/usr/local/share/applications`、`~/.local/share/applications`、Flatpak/Snap 导出目录的 `.desktop`；过滤 `NoDisplay/Hidden`，`TryExec` 校验可执行 | `.desktop` 文件名（不含后缀） | 标准图标目录 png/svg/xpm；解析 `Exec=`（含 flatpak `--command`、env 前缀）后 `pgrep` |

可能读不到的场景：

- macOS：安装在非标准位置的 `.app`（如 `~/Downloads`、`/opt`、自定义目录）或嵌套层级 >2；未打包成 `.app` 的 CLI 工具；Spotlight 隐私排除会导致按 bundleId 反查路径/图标失败（不影响 `.app` 路径扫描）。
- Windows：绿色/便携软件未创建开始菜单 `.lnk`；Microsoft Store / UWP 应用没有指向 `.exe` 的快捷方式（进程检测有 AppUserModelID 兜底，但列表不覆盖）；`.lnk` 指向 `.bat/.cmd/.msi` 或链接目标已失效；PowerShell 执行超时（30s）、输出超 8MB 或不可用时返回空列表。
- Linux：AppImage、未导出 `.desktop` 的 Flatpak/Snap、非标准目录的 desktop 文件；`NoDisplay=true` 或 `TryExec` 不在 PATH 的条目被主动跳过；缺少 `gtk-launch` / `xdg-open` 时列表可见但打开失败。
- 共性：5 分钟缓存内新装应用不会立即出现（可点「重新扫描」）；后台服务权限不足导致目录不可读；所有异常都返回空列表。「选择应用」弹窗支持手动填写 `appId`，且工具创建时 `app.appId` 可手工录入，读不到列表时还可以手动填 `appId`。

### 6.5 解决场景

1. 常用脚本一键跑：把「进入项目目录」「更新代码」「重启服务」做成命令工具，执行时填写 `@param` 声明的参数，从「执行记录」回看参数替换后的实际脚本与输出。
1. 批量启动开发环境：勾选多个工具批量执行，进度按 WebSocket 逐项推送；超出并发上限自动排队，点「停止剩余」只取消未开始项。
1. 统一打开入口：导入浏览器书签并折叠管理；系统应用卡片显示真实运行绿点；文件无默认打开方式时弹窗选择并记忆到工具配置。

### 6.6 界面截图

场景 A：四类工具卡片、描述、风险徽标与执行按钮（`screenshots/page-tools.png`）

![工具列表](screenshots/page-tools.png)

场景 B：新增工具表单，含名称、类型、展示设置、风险等级与启动脚本（`screenshots/scene-tools-form.png`）

![新增工具表单](screenshots/scene-tools-form.png)

场景 C：高风险工具执行前二次确认（`screenshots/scene-tools-risk-confirm.png`）

![高风险执行确认](screenshots/scene-tools-risk-confirm.png)

场景 D：Java 步骤的「运行环境高级项」，配置 VM 参数、Classpath 与 Module path（`screenshots/scene-tools-java-runtime.png`）

![Java 运行时高级配置](screenshots/scene-tools-java-runtime.png)

### 6.7 字段用途说明

| 字段 | 用途 |
|---|---|
| `name / description / aliases` | 卡片展示与检索匹配（名称、描述、别名、分类、拼音） |
| `type` | `command\|file\|app\|bookmark`，决定执行分派与表单内容 |
| `command.start / stop / healthChecks` | 脚本流水线（同第 3/5 章 Step 定义）与状态检查 |
| `command.params[]` | 启动参数定义；`name` 脚本引用名、`label` 表单显示名、`type`、`required`、`mode(user\|fixed)`、`default/value`、`options`、`inject(env\|positional\|flag\|template)`、`pattern/min/max`、`origin(auto\|manual)` |
| `command.scriptFingerprint` | 保存时记录脚本 `path/mtimeMs/size/at`，用于提示「脚本已变更」 |
| `file.path / file.openWith` | 文件或文件夹绝对路径；无默认打开方式时持久化用户所选命令 |
| `app.appId / displayName / icon` | 应用标识（bundleId / exe 路径 / .desktop 名）、自定义显示名与图标 |
| `bookmark.url / browser / folder / icon` | 书签地址、来源浏览器、原书签文件夹与图标 |
| `risk` | `high\|medium\|low` 或不设置；驱动徽标与执行前确认警示强度 |
| `pinned / favorite / category / sortOrder` | 置顶、收藏栏、分类与排序权重 |
| `runtimeOverride` | `locked`、`lockedAt`、`resolved(ResolvedRuntime)`、`basedOn`；锁定时首步运行环境完全按快照解析，不读系统默认 |
| `runtimeStatus`（只读） | `scriptChanged`、`settingsChanged`，提示差异同步 |
| `ToolRunRecord` | `id, toolId, toolName, status(running\|succeeded\|failed), startedAt, endedAt, exitCode, error, script, outputTail, logTruncated` |
| `ToolBatchProgress` | `batchId, done, total, id, ok, message, cancelled, runId, script` |

参数识别链：脚本头 `@param` 声明 → Python/Node/Java 静态文本扫描 → 显式 `--help` 沙箱探测（3 秒超时、临时目录、最小环境）；系统保留变量（如 `WB_HOME`）禁止作为参数名。

### 6.8 数据库设计

主库 `tools` 表：

| 列 | 类型 | 说明 |
|---|---|---|
| `id` | TEXT PK | UUID |
| `name / description / aliases` | TEXT | 名称、描述、JSON 别名数组 |
| `type` | TEXT | 四类工具类型 |
| `payload` | TEXT | JSON 对象，按类型存 `command / file / app / bookmark / risk / runtimeOverride` |
| `pinned / favorite` | INTEGER | 0/1，增量迁移补列 |
| `category / sort_order` | TEXT / INTEGER | 分类与排序权重 |
| `created_at / updated_at` | INTEGER | 毫秒时间戳 |

非 DB 持久化：命令工具运行记录落 `<DATA_DIR>/logs/tool-runs/<runId>/meta.json` + `output.log`（内存保留最近 200 条，每工具磁盘保留最近 50 条，日志上限 2MB）；分类顺序存 `settings.toolCategoryOrder`。

### 6.9 流程说明

1. 执行分派：`POST /api/tools/:id/execute` → `ToolExecutor.execute` 先获取全局闸门许可 → 按 `type` 分派到 `command / file / app / bookmark`。
1. 命令工具：校验 `WB_HOME` → 应用平台变体 → `preflightSteps` 预检 → `resolveForTool` 解析运行时（锁定快照隔离系统默认）→ 校验并注入参数 → 创建 `ToolRunRegistry` 运行记录并立即返回 `runId` → 执行各步骤，步骤退出后追加输出并更新终态。
1. 打开类工具：`OpenService` 按路径/应用标识/URL 调用系统打开；文件无默认打开方式时返回 `needsOpenWith` 与候选列表，用户选择后执行或写入 `file.openWith`。
1. 批量执行：`POST /api/tools/batch-execute` 去重、过滤未知 id 与已运行应用 → 检查队列上限 → 建立 `batchId` 与与并发上限等量的 worker → FIFO 出队经由同一闸门执行 → WS 广播逐项进度 → 完成/取消/超时后清理批次状态。
1. 运行时同步：`runtime/preview` 对比当前生效值与按系统默认解析值 → `runtime/diff` 产出逐项差异 → `runtime/sync` 应用用户勾选的项且保持锁定。

### 6.10 实现原理

#### 文件夹与文件是怎么打开的

`ToolExecutor.executeFile` → `OpenService.openPath(path, { openWith })`：

1. 若工具配置了 `file.openWith`，优先执行该命令（Windows 用 `spawnDetached` 启动即返回；macOS/Linux 用 `execFileP(..., { shell: true })`）；命令失效则静默回落默认打开方式。
1. 调用 `PlatformAdapter.openPath`：macOS 执行 `open <path>`；Windows 执行 `explorer.exe <path>`（detached + 参数数组直传，规避 `cmd` 对 `&`、`%` 与尾部反斜杠的二次解析）；Linux 执行 `xdg-open <path>`。系统按文件类型/文件夹自动分派默认程序。
1. 默认打开失败时，返回 `needsOpenWith=true` 与 `listOpenWithOptions` 候选：macOS 用 `mdls` 取 UTI 后 `mdfind` 反查 `/Applications`；Windows 读注册表 `HKLM:\SOFTWARE\Classes\Applications\*`（按扩展名缓存 5 分钟）；Linux 用 `xdg-mime query filetype` 后 grep `.desktop` 的 `MimeType=`。用户选定后执行命令或保存到 `file.openWith`。
1. 查找页的「所在位置」使用 `revealInFolder`：macOS `open -R`、Windows `explorer /select,<path>`、Linux `dbus-send org.freedesktop.FileManager1.ShowItems`（失败回落 `xdg-open` 父目录）。
1. 安全约束：查找/打开路径必须经 `resolveAllowedPath` 落在允许目录内；「打开方式」提交时回查服务端下发候选，拒绝客户端自由命令。

#### 书签是怎么打开的

`ToolExecutor.executeBookmark` → `OpenService.openUrl(url)` → `PlatformAdapter.openUrl`：macOS 用 `open <url>`；Windows 用 `rundll32 url.dll,FileProtocolHandler <url>`（避开 `cmd start` 对 `&`、`%` 的解析异常）；Linux 用 `xdg-open <url>`。保存期校验 URL 必须是 `http(s)`；执行只负责交给系统默认浏览器，不校验网页是否可达（`/api/probe` 仅允许探测 `127.0.0.1 / localhost / ::1`，防止被当作 SSRF 跳板）。

#### 命令是怎么执行的

所有平台均通过 `spawn(cmd, args, { shell: false })` 启动，命令与参数分离，不做 shell 字符串拼接；启动前 `preflightSteps` 预检解释器可用性，`OutputDecoder` 解码增量输出并落日志。两条执行器语义不同：

| 执行器 | 使用场景 | 退出语义 | 进程与终止策略 |
|---|---|---|---|
| `PipelineRunner` | 命令工具、模块启停 | 默认「拉起即返回」：0.5 秒观察窗内立即非零退出判失败，否则视为后台运行成功；`lifecycle=once` 时等待真正退出并按退出码判定，超时杀进程树 | POSIX `detached: true` 自成进程组、`unref()` 脱离父进程；Windows `windowsHide: true`；终止时 POSIX `kill(-pid, SIGTERM)`、Windows `taskkill /PID /T /F` |
| `PipelineScriptRunner` | 流水线步骤、笔记执行块 | 「等待退出」：以退出码判定成败，超时杀进程树；`display=foreground` 强制降级后台管道（前台窗口无法判定完全结束） | 同上；支持取消信号与可 kill 句柄 |

Windows 前台窗口（`display=foreground`）走特殊包装：把内联 PowerShell 写入带 BOM 的 `.ps1`，生成 `.cmd` 包装文件（放在项目 `.run` 目录而非系统 Temp），经 `powershell` 启动器调用 `Process.Start('cmd.exe', '/c wrapper')` 打开可见控制台；该启动器随即退出，无法按 PID 跟踪，窗口需用户自行关闭。

#### Java / Node / Python 是怎么可执行的

1. 解释器探测（`runtime.detector.ts`）：候选顺序为「显式指定解释器 → 项目 `.venv`（Python，沿脚本目录向上 6 层）→ `nvm` / `uv` 已安装版本目录 → PATH 标准命令（`python3/python`、`py -3`、`node`、`JAVA_HOME/bin/java` 或 `java`）」；`which` 与 `detect` 各缓存 60 秒，`/api/runtime/detect` 先清缓存再重探；`assertInterpreterExists` 校验绝对路径存在。
1. 四段式参数拼装（`buildLanguageArgs`）：`解释器 + vmArgs（Java 另含 -p / -cp）+ 入口 + programArgs`。`classpath` 与 `modulePath` 路径数组分别以 `path.delimiter` 连接为 `-cp` / `-p`；Java 按 `entryKind` 生成 `-jar <包>`、`-m <模块/类>`、`<类名>` 或单文件 `<源码>.java` 执行；Node 入口为 `.ts` 时自动加 `--experimental-strip-types`（Node 22.6+ 内置类型剥离）；Python 内置 `PYTHONIOENCODING=utf-8`、`PYTHONUNBUFFERED=1`；环境变量按「内置 → 系统默认 → 工具/步骤自定义 → 参数注入」逐层合并并做 `${NAME}` 插值。
1. 内联代码落盘（`materializeInlineCode`）：在 `cwd` 下创建隐藏临时目录 `.wb-inline-XXXX`（不可写时回落系统临时目录，并为 Python 注入 `PYTHONPATH=cwd`），再改写步骤为 `type=script-file` 走统一 spawn 链路：
1. Python：写 `main.py`。
1. Node：按语法推断后缀，`import/export` → `.mjs`，`require/module.exports` → `.cjs`，否则按最近 `package.json` 的 `type` 决定 `.mjs` / `.js`，保证 ESM 与 CJS 都能运行。
1. Java：去掉注释与字符串后检测 `class/interface/enum/record` 声明；完整源码提取类名（仅允许 ASCII 标识符，写 `<ClassName>.java`），语句片段自动包进 `public class Main { public static void main(String[] args) throws Exception { ... } }` 写 `Main.java`，再按单文件源码模式执行。片段无需写 `main` 但不能写 `import`，需要 `import` 时改写为含 `main` 的完整 class；具体写法与依赖配置见 6.3。
1. 清理：子进程退出后清理临时目录并从 `inline-tmp-manifest.json` 移除；前台窗口延迟 10 分钟清理，服务启动时按 manifest 清扫超过 24 小时的残留目录。

### 6.11 风险点与局限性

- 闸门语义：默认 10 并发只约束「同时启动数」，16 个长驻服务最终仍会同时运行；批量执行期间单点工具会排队，前台窗口也可能同时弹出多个。
- 取消语义：批量取消只停止未开始的项；已启动进程不杀，需用户自行关闭或停止。队列超过上限返回 `QUEUE_FULL`。
- 锁定范围：只冻结命令工具首步的运行时快照，多步的后续步骤按各自配置与系统默认实时解析；模块无锁定概念；`${WB_HOME}` 为执行期例外，始终读当前值。
- 识别与探测边界：Node / Java 参数识别基于静态文本，动态生成选项无法覆盖；`--help` 探测仍执行脚本，不能保证零副作用；Homebrew 未链接 PATH 或自定义目录的 JDK 可能不出现在候选中。
- 平台与进程检测：Windows 执行 `.sh` 需自备 Git Bash / WSL；应用状态依赖系统进程查询，复杂 launcher / UWP 可能漏判（安全降级为不显示绿点，不阻止打开）；Windows / Linux 真机验证覆盖有限。
- 应用列表读取不全：扫描受安装位置与快捷方式规范限制（详见 6.4）：macOS 非标准 `.app` 目录、Windows 便携版与 UWP、Linux AppImage 与隐藏 `.desktop` 都可能缺席；5 分钟缓存内新装应用不会自动出现。所有扫描异常都返回空列表，可在弹窗点「重新扫描」或手动输入 `appId`。
- Java 第三方依赖边界：`classpath` / `modulePath` / `vmArgs` 可在「运行环境高级项」配置，但界面只按行拆分字符串，不校验路径是否存在或 jar 是否可读，错误路径在执行期才由 JVM 报 `ClassNotFoundException`；`-jar` 与 `-cp` 互斥，内联源码依赖需 JDK 11+。
- 打开动作边界：Windows「打开方式」候选按扩展名缓存 5 分钟且源自注册表 Applications 项，新装关联程序需等缓存过期；`explorer /select` 对含空格路径在个别 Windows 版本可能失败；书签只调用默认浏览器，不保证页面可达；前台窗口模式无法按 PID 跟踪或获取退出码。


## 7 设置与数据安全

### 7.1 功能说明

集中管理外观与组织偏好（浅色 / 深色 / 跟随系统、侧边栏 / 顶部导航、中英双语、分类顺序）、本机运行环境（解释器探测、默认 VM 参数与环境变量、必填 Home 目录）、查找与索引配置、智能体与技能同步、以及「最近删除」快照恢复。所有设置持久化于主库 `settings` 表。删除工具、流水线、笔记、笔记本或模块前，服务端自动写一份不可变快照到 `data/backups`，可在设置页恢复或永久删除。

### 7.2 解决场景

1. 切换工作环境：在「运行环境」检测本机 Home 与 Python/Node/Java 解释器；锁定工具不受系统默认改动影响，未锁定工具随设置生效。
1. 配置检索范围与 OCR：在检索目录 `defaultDirs`（初始为空，由使用者自行添加）中加入 `~/code`、`~/Documents`，开启内容检索与 OCR，先预扫描估算体积再建立索引，能力缺失时按内置攻略笔记安装依赖。
1. 误删恢复：误删一条流水线或笔记后，到「最近删除」按名称与时间定位并一键恢复；也可批量永久清理快照。

### 7.3 界面截图

场景 A：主题设置：外观主题、导航栏位置、界面语言与侧边栏（`screenshots/page-settings.png`）

![主题设置](screenshots/page-settings.png)

场景 B：运行环境，含默认解释器、环境变量与本机 Home（`screenshots/scene-settings-runtime.png`）

![运行环境设置](screenshots/scene-settings-runtime.png)

场景 C：最近删除，含快照列表、恢复与永久删除（`screenshots/scene-settings-backup.png`）

![最近删除](screenshots/scene-settings-backup.png)

### 7.4 字段用途说明

| 设置键 | 字段与用途 |
|---|---|
| `theme` / `navPosition` / `language` | 外观三态、导航左/顶、界面中/英（切换立即生效，语言落库） |
| `sidebarCollapsed` | 侧边栏展开状态（前端主题上下文持久化） |
| `runtime.interpreters` / `vmArgs` / `env` / `commonEnv` | 各语言默认解释器、VM 参数与环境变量；仅影响未锁定工具 |
| `runtime.detected` | 探测结果缓存（`/api/runtime/detect` 会先清缓存再重探） |
| `runtime.home` | `{path, source(detected\|custom), checkedAt}`；`${WB_HOME}` 替换源，执行期必填 |
| `runtime.versions` | 期望使用的本机 node/python 版本（留空自动选择；旧字段无界面入口但可经 API 写入） |
| `settingsVersion` | 每次 runtime 配置变更自增，用于锁定工具差异提示 |
| `moduleCategoryOrder` / `toolCategoryOrder` / `pipelineCategoryOrder` | 分类显示顺序，拖拽排序时一并提交 |
| `agent` | `activeId, mode(chat\|terminal), defaultCwd, perAgent(model/permissionMode/reasoningEffort/extraArgs/env/cwd), turnTimeoutMin` |
| `skillSync` | `scope(project\|user\|both)`、`autoOnActivate` |
| `search` | 见第 2.4 节 |
| 备份记录 `BackupRecord` | `version(1), kind, entityId, name, deletedAt, entity`（删除前完整实体快照） |

### 7.5 数据库设计

| 表 / 文件 | 结构 | 说明 |
|---|---|---|
| `settings` | `key TEXT PK, value TEXT NOT NULL` | 仅一行 `key='app'`，`value` 为完整 `Settings` JSON；读取时与默认值合并，解析失败回落默认 |
| `<DATA_DIR>/backups/<kind>-<id>-<ts>.json` | `BackupRecord` JSON | 原子写（`.tmp` → `rename`），写入失败中止删除，避免不可恢复；列表按 `deletedAt` 倒序，损坏文件忽略 |
| `workbench-skills/_registry.json` | 6 个技能名、版本、入口与依赖 | `workbench-tool-manager`、`workbench-pipeline-manager`、`workbench-note-module-manager`、`workbench-executor`、`workbench-doctor`、`workbench-rag` |

### 7.6 流程说明

1. 设置读写：页面修改 → `PUT /api/settings` → `SettingsService.save` 合并写入 `settings(key='app')`；`runtime` 变更自增 `settingsVersion`；前端主题/语言上下文同步响应。
1. 运行时解析链：系统默认（设置页）→ 步骤/工具自定义 → 锁定快照（仅首步）→ `${WB_HOME}` 当前值；`runtime/detect` 清缓存重探并更新 `detected`。
1. 技能同步：按 CLI→目录映射表定位目标目录（项目级相对项目根、用户级相对 Home）→ 复制 6 个技能与 `_shared` 共享脚本 → 版本冲突不静默覆盖，返回 `conflicts` 供选择「覆盖 / 另存 / 保留」。
1. 删除备份与恢复：删除路由在删库前调用 `BackupService.save()` → 设置页 `GET /api/backups` 列出 → `POST /api/backups/:file/restore` 按快照以新 id 重建实体（笔记归属笔记本若已不存在自动降级）→ 成功后移除该备份文件。

### 7.7 风险点与局限性

- 恢复非原 id：备份恢复会创建新实体 id，原有引用（如流水线中 `toolId`、笔记正文中的 id 引用）不会自动重定向；覆盖本地实体的导入操作会丢失本地修改。
- 备份保留与边界：备份目录无自动过期清理策略，长期积累需定期在「最近删除」中永久删除；智能体会话删除不走此备份机制，删除即不可恢复。
- 技能目录映射：`codex / qoder / dsh` 目录规范尚未全部实测，目标已存在不同版本时须人工决策；自动同步仅在切换生效智能体成功时触发。
- 配置单点与必填约束：全部设置存于单库单行 JSON；`runtime.home` 为空会阻止所有脚本执行，须先检测或手填。
- 跨平台覆盖：macOS 为当前主要实测平台；Windows / Linux 的应用扫描、路径选择器（Linux 依赖 `zenity`）、OCR 与未打包辅助程序在真机验证有限；云端部署无法调用本地 OS，本工作台按本地桌面工具设计。
