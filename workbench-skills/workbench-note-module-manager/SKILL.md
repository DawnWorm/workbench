---
name: workbench-note-module-manager
description: 工作台笔记 / 笔记本 / 模块管理：新建/创建/写/添加/修改/更新/删除/查看/列出笔记，写几篇笔记、整理成笔记本、做模块（项目）并启动/停止。笔记是 Markdown 正文，可包含可执行代码块；模块由启动/停止脚本流水线、健康检查、打开地址组成。写操作必须经 _shared/wb_api.py 的脚本层确认闸门。
version: 1.1.0
---

# 工作台笔记 / 笔记本 / 模块管理

通过工作台本地 API（默认 `http://127.0.0.1:8787`）管理三类实体。数据只落本机 SQLite，不进 git。

## 何时使用（命中本技能的说法）

出现以下任意说法就直接用本技能，**不要先去 grep 源码确认数据结构**：

- 「写几篇笔记 / 新建笔记 / 添加笔记 / 把这段内容存成笔记」
- 「整理成笔记本 / 新建笔记本 / 把笔记移动到某个笔记本」
- 「做一个模块 / 项目启动入口 / 一键启动某个项目」
- 「启动模块 / 停止模块 / 给模块加健康检查 / 配置打开地址」
- 「改一下笔记内容 / 删除笔记 / 列出所有笔记」

## 实体定义（完整结构，无需再查代码）

### 笔记（NoteInput）

```json
{
  "name": "必填，笔记标题",
  "description": "可选，摘要",
  "body": "Markdown 正文（上限 524288 字符）",
  "color": "red | orange | yellow | green | teal | blue | purple | pink | gray（可选）",
  "favorite": false,
  "pinned": false,
  "notebookId": "所属笔记本 id；null/省略 = 未归属",
  "executable": false
}
```

- 正文是 **Markdown**，落盘为 `.md` 文件，服务端从文件读回；支持标题、列表、表格、代码块、数学公式（`$...$` / `$$...$$`）；
- `executable=true` 时笔记里的代码块可执行（另有执行配置：解释器、环境变量、工作目录、超时），不需要在创建时提供执行配置；
- 笔记可引用附件/图片（走笔记页的插入能力），本脚本只负责正文与元数据。

### 笔记本（NotebookInput）

```json
{ "name": "必填", "color": "同上颜色键（可选）" }
```

### 模块（ModuleInput）

```json
{
  "name": "必填",
  "description": "可选",
  "aliases": ["搜索别名"],
  "start": { "steps": [] },
  "stop": { "steps": [] },
  "healthChecks": [
    { "type": "url | script | port", "target": "http://... / 命令 / host:port", "interval": 30, "timeout": 5 }
  ],
  "openUrl": "启动就绪后打开的地址（可选）",
  "category": "分类名（可选）"
}
```

- 模块 = 启动流水线 + 停止流水线 + 健康检查 + 可选打开地址；
- `start` / `stop` 的 `steps` 与工具命令步骤**同构**（见下），`healthChecks[].interval/timeout` 单位是**秒**。

#### 模块步骤（与工具命令步骤同构）

```json
{
  "name": "步骤名",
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

## 安全与幂等（写脚本/命令时必须遵守）

1. **路径用 `${WB_HOME}`**：`cwd`、`command` 里指向用户目录的路径一律写 `${WB_HOME}`（或 `{{WB_HOME}}`），执行期替换为「设置 → 运行环境」里的本机 Home；**禁止硬编码** `C:\Users\xxx`、`/Users/xxx`、`~`。
2. **脚本幂等**：启动前检查端口/进程是否已在运行（避免重复拉起），停止前确认进程属于本模块；重复执行结果一致。
3. **脚本安全**：不做全盘删除、不写系统目录、不硬编码密钥；停止脚本不要 `kill` 无关进程。
4. **笔记正文安全**：不写入真实密钥；示例代码用占位值；大段内容按需拆分多篇，避免单篇超过 524288 字符。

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

「写几篇笔记」= 每篇各调一次 `notes create`（脚本层逐个确认），不要合并成未定义的批量结构。

## 输出约定

统一输出 JSON；确认取消退出码 2，接口错误退出码 1。删除前服务端会自动持久化备份，可通过 `python workbench-skills/_shared/restore.py list|restore <file>` 或设置页「最近删除」恢复。
