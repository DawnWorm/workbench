---
name: workbench-tool-manager
description: 工作台工具管理：新建/创建/新增/添加/修改/更新/删除/查看/列出/执行工具，批量做几个工具、按需求生成工具、工具不重名检查。工具类型包括命令工具（脚本流水线）、文件/文件夹工具、系统应用工具、书签工具。写操作必须经 _shared/wb_api.py 的脚本层确认闸门。
version: 1.1.0
---

# 工作台工具管理

通过工作台本地 API（默认 `http://127.0.0.1:8787`）管理工具实体。数据只落本机 SQLite，不进 git。

## 何时使用（命中本技能的说法）

出现以下任意说法就直接用本技能，**不要先去 grep 源码确认数据结构**：

- 「做一个工具 / 做几个工具 / 新建工具 / 添加工具 / 批量加几个工具」
- 「把这条命令做成工具 / 加个启动脚本 / 加个停止脚本」
- 「加一个文件工具 / 文件夹快捷入口 / 应用快捷方式 / 书签工具」
- 「改一下工具的参数 / 给工具加参数 / 工具执行一下」
- 「看看有哪些工具 / 工具列表 / 删除某个工具」

## 实体定义（完整结构，无需再查代码）

`ToolInput`（create/update 的 JSON）：

```json
{
  "name": "必填，工具名",
  "description": "可选",
  "aliases": ["可选，搜索别名"],
  "type": "command | file | app | bookmark",
  "risk": "high | medium | low（可选）",
  "category": "可选，分类名",
  "pinned": false,
  "favorite": false,
  "command": {
    "start": { "steps": [] },
    "stop": { "steps": [] },
    "healthChecks": [],
    "params": []
  },
  "file": { "path": "文件或目录绝对路径" },
  "app": { "appId": "bundleId / exe 路径 / .desktop 名", "displayName": "可选" },
  "bookmark": { "url": "http(s)://..." }
}
```

按 `type` 只填对应分支：`command` 用 `command`，`file` 用 `file`，`app` 用 `app`，`bookmark` 用 `bookmark`。

### 命令工具的步骤（Step）

`command.start.steps` / `command.stop.steps` 的每一项：

```json
{
  "name": "步骤名",
  "type": "script-file | inline",
  "command": "script-file 时是脚本路径；inline 时是命令行",
  "shell": "bash | zsh | sh | cmd | powershell",
  "runtime": { "kind": "shell | python | node | java", "interpreter": "解释器绝对路径（可选）" },
  "cwd": "工作目录（可选）",
  "timeout": 60,
  "display": "background | foreground",
  "onFail": "abort | continue",
  "lifecycle": "daemon | once",
  "variants": { "win": { "command": "...", "shell": "powershell" }, "posix": { "command": "..." } }
}
```

- `type=script-file`：`command` 必须是**已存在的脚本绝对路径**；
- `type=inline`：`command` 直接是命令行；
- `runtime.kind` 不是 shell 时（python/node/java），`command` 为入口脚本，`runtime.interpreter` 建议给绝对路径；
- `timeout` 单位是**秒**；`lifecycle=once` 会等待退出并按退出码判定，`daemon` 拉起即返回；
- 平台差异用 `variants.win` / `variants.posix` 覆盖，不要在 command 里写 `if (Windows)`。

### 工具参数（ToolParam）

`command.params` 的每一项：

```json
{
  "name": "变量名（脚本里引用）",
  "label": "表单显示名（可选）",
  "type": "string | number | boolean | enum | path | secret",
  "required": true,
  "mode": "user | fixed",
  "default": "user 模式的预填值（可选）",
  "value": "fixed 模式的固定值",
  "options": ["enum 候选项"],
  "inject": "env | positional | flag | template",
  "min": 0,
  "max": 100
}
```

`mode=user` 启动时弹窗询问；`mode=fixed` 配置期写死。`inject=env` 时脚本从环境变量 `WB_ARG_<name>` 读取。

## 安全与幂等（写脚本/命令时必须遵守）

1. **路径用 `${WB_HOME}`**：`cwd`、`command` 里指向用户目录的路径一律写 `${WB_HOME}`（或 `{{WB_HOME}}`），执行期会替换为「设置 → 运行环境」里的本机 Home；**禁止硬编码** `C:\Users\xxx`、`/Users/xxx`、`~`。脚本内部不要拼用户绝对路径，用相对路径或由参数传入。
2. **脚本幂等**：重复执行结果一致。创建目录用 `mkdir -p` / `New-Item -Force`；写文件前判断存在；启动前检查端口/进程是否已在运行；不要无条件追加内容。
3. **脚本安全**：不做 `rm -rf` / `del /s` / 全盘递归删除；不写入系统目录；不把密钥写进脚本（用 `type=secret` 参数）；`kill` 前先确认进程属于本工具。
4. **可验证**：脚本给出明确退出码（0 成功，非 0 失败），关键步骤打印日志。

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

批量创建：对每个工具各调一次 `create`（脚本层会逐个确认），不要合并成一个未定义的批量结构。

## 输出约定

脚本统一输出 JSON；确认取消退出码 2，接口错误退出码 1。把关键结果（实体 id、执行 runId）原样反馈给用户。

删除后如需恢复：`python workbench-skills/_shared/restore.py list` 查看备份，`restore <file>` 按备份重新创建（写操作仍走确认闸门）。
