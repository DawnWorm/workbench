# WorkBench · 我的工作台

一个本地优先、跨平台的，借用主流智能体 CLI，管理个人本地工作流的工作台。

---

## 目录

- [功能特性](#功能特性)
- [技术栈](#技术栈)
- [快速开始](#快速开始)
- [项目结构](#项目结构)
- [API 概览](#api-概览)
- [配置说明](#配置说明)
- [已知限制](#已知限制)

---

## 功能特性

七大页面：**智能体 · 查找 · 模块 · 笔记 · 流水线 · 工具 · 设置**。

### 工具（快捷入口）

- 四类工具：**命令**（脚本流水线）、**文件 / 文件夹**、**系统应用**、**浏览器书签**（支持导入 Chrome / Edge / Firefox 书签 HTML，一键折叠管理）。
- 命令类支持 Java / JS / Python / Shell 内联脚本与 `@param` 参数识别、前台一次性执行与后台长执行、执行状态与运行明细、批量执行（全局并发与队列上限）、高风险操作执行前确认；命令预览页可直接执行并回看历史。
- 系统应用自动扫描（macOS `.app` / Windows 开始菜单 / Linux `.desktop`）、图标与真实进程状态检测、自动填名、打开方式兜底；支持批量分类 / 排序 / 删除与复制。

### 流水线（可复用编排）

- 把多个工具与脚本编排成步骤，支持**串行 / 并行**、脚本 / 打开 / 应用 / 书签等步骤类型、复用已有流水线、内联代码与必需参数声明。
- 支持**预执行**（运行未保存草稿，不落库、不留执行记录）、执行历史与日志，进度经 WebSocket 实时推送，执行中可交互选择打开方式。

### 笔记（超级笔记本）

- 笔记本 + Markdown 正文，支持 KaTeX 数学公式、图片与附件（≤50MB）、导入导出、全文检索、批量操作。
- **可执行笔记**：正文中可直接运行 Python / JS / Java / Shell 代码块，或引用工具与流水线，逐单元推送执行结果。
- 支持就地读写外部 `.md` 文件夹（不入库）；导入 Markdown 时自动把代码块转换为可执行块。

### 查找与本地知识库

- 统一检索**工作台内容**（工具 / 模块 / 流水线 / 笔记）、**已安装应用**与**本机文件**；支持名称、描述、别名、分类及拼音全拼 / 首字母匹配。
- 本机内容索引：增量刷新、文件类型过滤、三平台 OCR（macOS Vision / Windows WinRT / Linux `pdftoppm + tesseract`）、内置平台攻略笔记，索引状态与进度经 WebSocket 推送。
- **本地知识库（RAG）**：基于索引做只读分块检索与引用（citation）回答，索引未就绪时自动降级，不阻断启动。

### 模块（本地项目 / 服务）

- 填写名称、启动 / 停止脚本流水线、健康检查地址与打开地址，即可把任意本地项目变成一张卡片，一键**启动 / 停止 / 打开**。
- 五态实时推送（`未启动 / 启动中 / 运行中 / 停止中 / 异常`）；支持 `url` / `port` / `script` 三类健康检查与重试配置。状态来自真实探测，工具应用类来自真实进程检测，文件类无状态。

### 智能体（Agent CLI）

- 接入 `claude` / `workbuddy-code`（codebuddy / cbc）/ `codex` / `qoder` / `traecli` / `dsh`，首页直接对话；环境探测、模型与权限档位、多轮续接、用量统计与日聚合。
- 聊天渲染 Markdown、思考过程、工具调用、命令日志、文件改动与计划清单；支持 `@` 引用文件与 `/` 命令。
- **技能同步**：`workbench-skills/` 内置 6 个技能（工具 / 流水线 / 笔记模块管理、执行计划、体检修复、RAG 检索），可一键同步到当前智能体的技能目录。

### 组织、体验与数据安全

- 分类分组、收藏、置顶、拖拽排序；浅色 / 深色 / 跟随系统主题，侧边栏或顶部导航，卡片 / 列表视图按页记忆，中英文双语。
- 删除实体前自动生成快照到 `data/backups`，设置页一键恢复；`scripts/push-with-check.sh` 提供带检查的安全推送。

---

## 技术栈

| 层 | 技术 | 版本 / 说明 |
|---|---|---|
| **仓库** | pnpm workspaces（monorepo） | pnpm `12.23.0`（由 `packageManager` 锁定） |
| **后端** | Node.js + Fastify + TypeScript | Node `24`（`.nvmrc` 锁定，engine ≥22）；Fastify 5；TS 5.6，`strict: true` |
| **后端依赖** | better-sqlite3、@fastify/websocket、@fastify/cors、pino、cross-spawn、pinyin-pro、uuid、dotenv | SQLite 单文件持久化；ESM（`type: module`） |
| **前端** | React 18 + Vite 6 + TypeScript | react-router-dom 6、react-markdown + remark-gfm、KaTeX；TS `strict: true` |
| **样式 / 国际化** | 原生 CSS 变量 + React Context | 三态主题、自研双语 i18n，无 UI 组件库 |
| **共享** | `packages/shared` | 前后端共用 TypeScript 类型 / 协议定义 |
| **实时通信** | WebSocket（`@fastify/websocket`） | 模块状态、批量执行、流水线、笔记执行、索引进度、智能体事件流 |
| **查找 / 知识库** | 自研模糊匹配 + `pinyin-pro` + 本地内容索引 + OCR + RAG | 全拼 / 首字母、三平台 OCR、只读分块检索与引用 |
| **跨平台** | `PlatformAdapter` 接口 | macOS / Windows / Linux 各一实现 |
| **环境管理** | nvm（Node）、corepack（pnpm）、uv（Python，可选） | Python 工具链仅用于托管 Python 项目，工作台自身后端为 Node/TypeScript |
| **启停脚本** | Bash / PowerShell / CMD + Node 统一入口 | `scripts/` 下三平台启停与重建脚本，`workbench.mjs` 统一转发 |

---

## 快速开始

### 环境要求

- **Node.js 24**（`.nvmrc` 已锁定；推荐 nvm，`package.json` 声明 `>=22`）
- **pnpm 12.23.0**（`packageManager` 已锁定，可用 `corepack enable` 自动获得）
- **uv**（可选）—— 仅当需要托管 Python 项目时使用

### 一键初始化

```bash
# macOS / Linux
bash scripts/bootstrap.sh

# Windows（PowerShell）
.\scripts\bootstrap.ps1
# 或直接双击 scripts\bootstrap.bat
```

初始化会：按 `.nvmrc` 切换 / 提示安装 Node → 安装 pnpm 依赖 → （如检测到 uv）同步 Python 环境。

### 配置

复制 `.env.example` 为 `.env` 后按需修改端口、数据目录、CORS 来源、日志级别与执行并发上限。

```bash
cp .env.example .env
```

> 数据库在首次启动时自动建表 / 补列，无需手动迁移。完整变量见下方[配置说明](#配置说明)。

### 启动

**跨平台统一命令（推荐）**

```bash
pnpm dev          # 前台开发模式（前端 + 后端）
pnpm start:bg     # 后台启动，自动等待就绪
pnpm restart      # 重启（停 → 等端口释放 → 启）
pnpm stop         # 停止
pnpm status       # 查看前后端运行状态
```

**原生脚本**

```bash
# macOS / Linux
bash scripts/start.sh                  # 后台启动
bash scripts/start.sh --foreground     # 前台启动，Ctrl+C 退出
bash scripts/restart.sh
bash scripts/stop.sh
bash scripts/rebuild.sh                # 重装依赖（--force）+ 编译（pnpm build）
bash scripts/rebuild.sh --restart      # 重建后自动重启服务

# Windows（PowerShell）
.\scripts\start.ps1
.\scripts\restart.ps1
.\scripts\stop.ps1
.\scripts\rebuild.ps1                  # 或双击 scripts\rebuild.bat；加 -Restart 可重建后重启
# 或直接双击对应的 .bat 文件
```

> `start.sh` 只负责启动开发服务，不会重新编译；仅当 `node_modules` 不存在时执行一次普通 `pnpm install`。
> 换 Node 版本、依赖/锁文件异常、需要生成构建产物时，再执行 `rebuild.sh` / `rebuild.ps1`（建议先 `stop.sh`）。

启动成功后访问：

- 前端：<http://127.0.0.1:5173>
- 后端健康检查：<http://127.0.0.1:8787/health>
- 后台日志与 PID：`.run/`（`server.log` / `web.log` / `*.pid`）

### 常用命令

| 命令 | 作用 |
|---|---|
| `pnpm dev` / `pnpm dev:server` / `pnpm dev:web` | 前后端并行 / 仅后端 / 仅前端开发 |
| `pnpm build` / `pnpm typecheck` | 全量构建 / 类型检查 |
| `pnpm bootstrap` | 一键初始化环境 |

---

## 项目结构

```text
workbench/
├── apps/
│   ├── server/                     # 后端 Fastify + TypeScript
│   │   └── src/
│   │       ├── agents/             # 智能体接入：provider / 会话 / 用量
│   │       ├── engine/             # PipelineRunner / ProcessManager / 内联脚本
│   │       ├── pipeline/           # 流水线步骤类型注册表
│   │       ├── platform/           # 跨平台适配器（mac / win / linux）
│   │       ├── routes/             # HTTP 控制器
│   │       ├── search/             # 检索 / 索引 / OCR / RAG
│   │       ├── services/           # 模块 / 工具 / 笔记 / 流水线 / 备份 / 技能同步
│   │       └── store/              # SQLite 持久化（含自动迁移）
│   └── web/                        # 前端 React + Vite + TypeScript
│       └── src/
│           ├── pages/              # Agent / Search / Modules / Notes / Pipelines / Tools / Settings
│           ├── components/         # 共享组件（agent / notes / markdown / search / settings 等）
│           ├── api/                # 请求封装与状态 hooks
│           ├── i18n/               # 中英文语言包
│           └── styles/             # 全局样式与 CSS 变量
├── packages/shared/                # 前后端共享类型
├── workbench-skills/               # 内置智能体技能（同步入口）
├── scripts/                        # 三平台启停 / 重建脚本 + Node 统一入口
├── docs/                           # 设计与跨平台方案文档
├── data/                           # （运行时生成）SQLite、笔记、索引、日志与备份
├── .run/                           # （运行时生成）后台日志与 PID
└── .env.example                    # 环境变量模板
```

---

## API 概览

按资源分组（均位于 `/api/` 下，另含 `/ws` 模块状态与 `/ws/agent` 智能体事件流）：

| 分组 | 主要能力 |
|---|---|
| `/modules` | 模块 CRUD、启动 / 停止 / 状态 |
| `/tools`、`/tools-running` | 工具 CRUD、执行、批量执行、运行记录、参数探测、批量运行状态 |
| `/pipelines` | 流水线 CRUD、执行、预执行、步骤类型、步骤日志 |
| `/notes`、`/notebooks`、`/external-notes` | 笔记 / 笔记本 CRUD、导入导出、附件、可执行单元、外部 md 工作区 |
| `/search`、`/rag` | 工作台 / 应用 / 本机文件检索、索引与 OCR 管理、能力检测、RAG 检索 |
| `/agents`、`/agent-sessions`、`/usage` | 智能体列表与选项、会话历史、用量总览 |
| `/skills`、`/backups`、`/settings`、`/runtime` | 技能同步、删除备份与恢复、工作台设置、运行环境探测 |
| `/apps`、`/picker`、`/probe` | 已安装应用、系统选择器、URL 探测 |

---

## 配置说明

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` / `HOST` | `8787` / `127.0.0.1` | 后端监听地址 |
| `DATA_DIR` | `./data` | SQLite 与运行态数据目录 |
| `CORS_ORIGIN` | `http://127.0.0.1:5173` | 开发期允许的跨域来源 |
| `LOG_LEVEL` | `info` | 日志级别 |
| `TOOL_EXEC_CONCURRENCY` | `10` | 同时启动的工具数上限（1–64） |
| `TOOL_EXEC_QUEUE_MAX` | `64` | 批量执行队列总量上限 |
| `TOOL_EXEC_BATCH_TIMEOUT_MS` | `30000` | 批量执行整体超时（毫秒） |
| `OCR_CONCURRENCY` | `4` | OCR 并发识别度（1–8） |

配置在启动时集中校验，缺项快速失败。

---

## 已知限制

- 应用状态检测依赖系统进程查询，个别自启动参数复杂的应用（如自定义 launcher）可能漏判，降级为不显示绿点。
- Wine / 移植类应用关闭窗口后，后台服务进程可能残留数秒，绿点会延迟消失。
- 拖拽基于浏览器原生 HTML5 Drag & Drop，触屏设备体验一般（桌面场景可接受）。
- Windows / Linux 平台实现已完成但真机验证覆盖有限，详见 [`docs/跨平台支持.md`](docs/跨平台支持.md)。
- 内嵌终端（TUI 透传）聊天模式仍在规划中。

---

## 文档

- [工作台 Wiki 说明书](docs/wiki/工作台Wiki说明书.html)：按功能分章说明界面、场景与截图、字段用途、数据库设计、执行流程与风险点（单文件 HTML，图片已内嵌）
- [Markdown 源文件](docs/wiki/工作台Wiki说明书.md)：便于二次编辑，配套截图在 `docs/wiki/screenshots/`

## License

本项目采用 [MIT License](LICENSE)，可自由使用、复制、修改、合并、发布、分发、再许可和/或销售本软件的副本。
