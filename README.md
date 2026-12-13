# WorkBeach · 我的工作台

一个本地优先、跨平台的，借用主流智能体 CLI，管理个人本地工作流的工作台。

详细设计见 [`docs/方案.md`](docs/方案.md)、[`docs/跨平台支持.md`](docs/跨平台支持.md)、[`docs/智能体接入方案.md`](docs/智能体接入方案.md)。

---

## 目录

- [功能特性](#功能特性)
- [技术栈](#技术栈)
- [快速开始](#快速开始)
- [常用命令](#常用命令)
- [项目结构](#项目结构)
- [API 概览](#api-概览)
- [配置说明](#配置说明)
- [已知限制](#已知限制)

---

## 功能特性

### 模块（本地项目 / 服务）

- 填写名称、描述、启动 / 停止脚本流水线、健康检查地址、打开地址，即可把任意本地项目变成一张卡片。
- 一键**启动 / 停止 / 打开**；启动就绪后可在浏览器新标签页打开项目首页。
- 五种实时状态：`未启动 / 启动中 / 运行中 / 停止中 / 异常`，通过 WebSocket 推送，无需刷新页面。
- 三类健康检查：`url`（HTTP 探测）、`port`（端口连通）、`script`（自定义命令），可配置重试次数与间隔。
- 图标状态圆点 + 卡片状态色边框 + 状态标签，一眼分辨哪个在跑。

### 工具（快捷入口）

| 类型 | 用途 | 打开方式 |
|---|---|---|
| **命令** | 启动一个本地服务 / 脚本 | 执行脚本流水线 |
| **文件 / 文件夹** | 快速打开某个文件或目录 | 系统默认程序 / 指定程序 |
| **系统应用** | 一键打开已安装的应用 | 操作系统级启动 |

- **系统应用选择器**：自动扫描已安装应用（macOS 扫 `.app`、Windows 解析开始菜单快捷方式、Linux 扫 `.desktop`），支持关键词过滤，选中即回填路径。
- **应用运行状态检测**：识别应用是否真的在运行，运行中显示绿点并禁止重复打开。
- **自动填名**：选择应用或路径后，自动用应用名 / 文件夹名 / 文件名填充名称与描述（已手动改过的字段不会被覆盖）。
- **打开方式兜底**：文件类工具无默认打开程序时，引导选择并记住打开方式。

### 组织与检索

- **分类分组**：模块 / 工具可归属分类，按分类分组展示，分组可折叠。
- **收藏**：星标按钮收藏，收藏区固定在列表最上方，开合状态按页面独立记忆。
- **拖拽排序**：拖动条目调整分类内顺序，拖动分类标题调整分类间顺序，结果立即持久化。
- **搜索**：名称、描述、别名、**分类**模糊匹配，支持**拼音全拼**（`yule`）与**拼音首字母**（`yl`）；命中分类时显示分类标签说明命中原因。
- **置顶**：置顶项排在分类内最前，排序模式下以手动顺序为准。

### 智能体（Agent CLI）

把本机已装的多家智能体 CLI 接进工作台，首页直接对话，并展示它「想了什么、调了什么工具、跑了什么命令」。

| 能力 | 说明 |
|---|---|
| **已接入** | `claude` / `workbuddy-code`（codebuddy/cbc）/ `codex` / `qoder` / `traecli` / `dsh` |
| **环境探测** | 绿点 = 找到可执行且版本探测通过；灰点 = 未安装 / 探测失败并给出原因（缓存 60s，可「重新检测」） |
| **模型 / 权限** | 每个智能体可设默认模型与默认权限；聊天窗口可临时覆盖（仅影响本次发送）。模型清单按各家真实能力获取 |
| **聊天渲染** | Markdown、思考过程（折叠）、工具调用（入参 / 结果）、命令执行日志（等宽 + 退出码）、文件改动、计划清单、子任务、诊断日志、未识别事件原文折叠（不丢数据） |
| **多轮续接** | 自动记录 CLI 会话 id，下一轮 `--resume` / `exec resume` 续接，上下文不断 |
| **用量统计** | 每轮记录 token / 缓存 / 费用或 credits / 耗时 / 工具与命令计数，落主库并做日聚合 |

> 交互方式分「聊天模式」（解析事件分块展示）与「内嵌终端」（TUI 透传，规划中）。headless 没有交互审批通道，所以权限档位在设置里显式选择，风险档会在 UI 标注。

### 界面

- 浅色 / 深色 / 跟随系统三态主题；侧边栏或顶部导航；卡片 / 列表两种视图，逐个页面记忆。
- 中英文双语界面（`zh` / `en`）。
- 自适应高度文本框（无滚动条、无拖拽手柄）；编辑弹窗只能通过「取消 / 关闭」退出，点击遮罩不会误关。

### 状态判定规则

| 对象 | 状态来源 | 说明 |
|---|---|---|
| **模块** | 健康检查（`url` / `port` / `script`） | 真实探测，可配置重试；停止由用户主动触发 |
| **工具 · 命令类** | 流水线执行结果 | 启动即视为成功，非真实存活检测 |
| **工具 · 系统应用** | 真实进程检测 | 见 [`docs/跨平台支持.md`](docs/跨平台支持.md) |
| **工具 · 文件类** | 无状态 | 打开文件是一次性动作，无「运行中」概念 |

---

## 技术栈

| 层 | 技术 | 版本 / 说明 |
|---|---|---|
| **仓库** | pnpm workspaces（monorepo） | pnpm `12.23.0`（由 `packageManager` 锁定） |
| **后端** | Node.js + Fastify + TypeScript | Node `24`（`.nvmrc` 锁定，engine ≥22）；Fastify 5；TS 5.6，`strict: true` |
| **后端依赖** | better-sqlite3、@fastify/websocket、@fastify/cors、pino、cross-spawn、pinyin-pro、uuid、dotenv | SQLite 单文件持久化；ESM（`type: module`） |
| **前端** | React 18 + Vite 6 + TypeScript | react-router-dom 6、react-markdown 10 + remark-gfm；TS `strict: true` |
| **样式 / 国际化** | 原生 CSS 变量 + React Context | 三态主题、自研双语 i18n，无 UI 组件库 |
| **共享** | `packages/shared` | 前后端共用 TypeScript 类型 / 协议定义 |
| **实时通信** | WebSocket（`@fastify/websocket`） | 模块状态推送、智能体聊天事件流 |
| **搜索** | 自研模糊匹配 + `pinyin-pro` | 全拼 / 首字母索引；语义匹配预留接口 |
| **跨平台** | `PlatformAdapter` 接口 | macOS / Windows / Linux 各一实现 |
| **环境管理** | nvm（Node）、corepack（pnpm）、uv（Python，可选） | Python 工具链仅用于托管 Python 项目，工作台自身后端为 Node/TypeScript |
| **启停脚本** | Bash / PowerShell / CMD + Node 统一入口 | `scripts/` 下三平台原生脚本，`workbench.mjs` 统一转发 |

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

# Windows（PowerShell）
.\scripts\start.ps1
.\scripts\restart.ps1
.\scripts\stop.ps1
# 或直接双击对应的 .bat 文件
```

启动成功后访问：

- 前端：<http://127.0.0.1:5173>
- 后端健康检查：<http://127.0.0.1:8787/health>
- 后台日志与 PID：`.run/`（`server.log` / `web.log` / `*.pid`）

### 配置

复制 `.env.example` 为 `.env` 后按需修改端口、数据目录、CORS 来源、日志级别。

```bash
cp .env.example .env
```

> 数据库在首次启动时自动建表 / 补列，无需手动迁移。

### 常用命令

| 命令 | 作用 |
|---|---|
| `pnpm dev` | 前后端并行前台开发 |
| `pnpm dev:server` / `pnpm dev:web` | 仅启动后端 / 前端 |
| `pnpm build` | 构建全部 workspace 包（`pnpm -r build`） |
| `pnpm typecheck` | 全量 TypeScript 类型检查 |
| `pnpm bootstrap` | 一键初始化环境 |

---

## 项目结构

```text
workbeach/
├── apps/
│   ├── server/                     # 后端 Fastify + TypeScript
│   │   └── src/
│   │       ├── config.ts           # 集中配置（环境变量校验）
│   │       ├── errors.ts           # 类型化错误
│   │       ├── agents/             # 智能体接入：抽象基类 / 每家 provider / 会话 / 用量
│   │       ├── engine/             # PipelineRunner / ProcessManager
│   │       ├── platform/           # 跨平台适配器（mac / win / linux）
│   │       ├── routes/             # HTTP 控制器
│   │       ├── search/             # 模糊 + 拼音搜索
│   │       ├── services/           # Module / Tool / Settings / Agent 业务逻辑
│   │       └── store/              # SQLite 持久化（含自动迁移）
│   └── web/                        # 前端 React + Vite + TypeScript
│       └── src/
│           ├── pages/              # ModulesPage / ToolsPage / AgentPage / SettingsPage
│           ├── components/         # 共享组件与 hooks（拖拽、收藏、分组、应用选择器等）
│           │   ├── agent/          # 聊天消息渲染块
│           │   └── settings/       # 设置页各 Tab
│           ├── api/                # 请求封装与状态轮询 hooks
│           ├── i18n/               # 中英文语言包
│           ├── theme/              # 主题 Context
│           └── styles/             # 全局样式与 CSS 变量
├── packages/shared/                # 前后端共享类型
├── scripts/                        # 三平台启停脚本 + Node 统一入口
├── docs/                           # 设计 / 跨平台 / 智能体方案文档
├── data/                           # （运行时生成）SQLite 数据库等，见下方说明
├── .run/                           # （运行时生成）后台日志与 PID
├── .env.example                    # 环境变量模板（可提交）
├── .nvmrc                          # Node 版本锁定
├── pyproject.toml                  # Python 工具链声明（可选）
└── pnpm-workspace.yaml             # workspace 与原生构建白名单
```

> 实际数据库默认生成在 `apps/server/data/`（`workbench.db` 及 `agent-sessions/`），由启动脚本的工作目录决定；如通过 `DATA_DIR` 覆盖则以配置为准。

---

## API 概览

### 模块

| 方法 | 路径 | 说明 |
|---|---|---|
| GET / POST / PUT / DELETE | `/api/modules` | 模块 CRUD |
| POST | `/api/modules/:id/start` | 启动模块（返回 openUrl） |
| POST | `/api/modules/:id/stop` | 停止模块 |
| GET | `/api/modules/:id/status` | 模块状态与健康检查明细 |

### 工具

| 方法 | 路径 | 说明 |
|---|---|---|
| GET / POST / PUT / DELETE | `/api/tools` | 工具 CRUD |
| POST | `/api/tools/:id/execute` | 执行工具（启动 / 打开） |
| POST | `/api/tools/:id/open-with` | 设置文件打开方式 |
| GET | `/api/tools/:id/running` | 单工具运行状态（应用类） |
| GET | `/api/tools-running` | 批量运行状态（前端轮询） |
| GET | `/api/tools/:id/icon` | 系统应用图标 |
| GET | `/api/apps` | 系统已安装应用列表（`?refresh=1` 强制重扫） |

### 智能体 / 通用

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/agents?refresh=1` | 智能体列表 + 可用性 + 版本 + 能力 |
| GET | `/api/agents/:id/options?refresh=1` | 模型清单 + 权限选项 |
| GET | `/api/usage/summary?from=&to=` | 用量总览（只读日聚合表） |
| WS | `/ws/agent` | 聊天流：`start` / `cancel` → `session` / `event` / `end` / `error` |
| GET | `/api/search?q=&scope=` | 搜索（名称 / 描述 / 别名 / 分类 / 拼音） |
| POST | `/api/reorder` | 拖拽排序持久化 |
| POST | `/api/picker/pick` | 系统文件 / 文件夹选择器 |
| POST | `/api/probe` | 探测 URL 是否可访问 |
| GET / PUT | `/api/settings` | 主题、导航、分类顺序、智能体设置 |
| GET | `/health` / `/ready` | 健康检查 |
| WS | `/ws` | 模块状态推送 |

---

## 配置说明

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `8787` | 后端 HTTP 端口 |
| `HOST` | `127.0.0.1` | 后端监听地址 |
| `DATA_DIR` | `./data` | SQLite 与运行态数据目录 |
| `CORS_ORIGIN` | `http://127.0.0.1:5173` | 开发期允许的跨域来源 |
| `LOG_LEVEL` | `info` | 日志级别 |

配置在启动时集中校验，缺项快速失败。

---

## 已知限制

- 应用状态检测依赖系统进程查询，个别自启动参数复杂的应用（如自定义 launcher）可能漏判，降级为不显示绿点。
- Wine / 移植类应用关闭窗口后，后台服务进程可能残留数秒，绿点会延迟消失。
- 拖拽基于浏览器原生 HTML5 Drag & Drop，触屏设备体验一般（桌面场景可接受）。
- Windows / Linux 平台实现已完成但未在真机充分验证，详见 [`docs/跨平台支持.md`](docs/跨平台支持.md)。
- 内嵌终端（TUI 透传）聊天模式仍在规划中。

---

## License

本项目采用 [MIT License](LICENSE)，可自由使用、复制、修改、合并、发布、分发、再许可和/或销售本软件的副本。
