---
name: workbench-doctor
description: 工作台体检与修复：扫描工具 / 模块 / 流水线的脚本路径、cwd、解释器与应用标识，分级报告；支持检索候选修复路径、切换运行时版本、白名单下载安装、不可修复时建议删除。
version: 1.0.0
---

# 工作台体检与修复

对工作台实体做只读体检，再按用户选择修复。所有写操作经 `_shared/wb_api.py` 确认闸门；安装走 `_shared/downloader.py`（白名单 + SHA256 + 二次确认 + 回滚）。

## 强制前置检查

1. `scan` 为只读，先看分级报告：`error`（路径不存在 / 引用实体缺失）、`warn`（cwd 缺失 / 未指定解释器）、`info`。
2. 修复前必须把「候选清单 / 版本清单 / 安装命令与目标路径」展示给用户，确认后才写。
3. 检索候选只在白名单目录（用户主目录下的 Documents / Downloads / Desktop / Projects 与当前项目根）内进行，限制遍历深度，不扫系统目录。

## 确认闸门（脚本层强制）

`fix-path` / `switch-runtime` / `install` / `delete` 全部经 `wb_api.py`：打印变更计划 JSON，交互 `y`；删除与安装需要二次 `yes`；无头环境仅 `--yes` 或 `WB_CONFIRM=1` 放行；删除前服务端自动持久化备份（可经 restore.py 恢复）。

## 用法

```bash
# 只读体检
python scripts/repair.py scan [--check-apps]

# 按文件名检索候选路径（只读）
python scripts/repair.py find --name run.sh

# 修复路径（展示 diff 后确认）
python scripts/repair.py fix-path --kind tool --id <toolId> --path /new/path
python scripts/repair.py fix-path --kind tool --id <toolId> --step-index 0 --path /new/script.sh
python scripts/repair.py fix-path --kind module --id <moduleId> --pipeline start --step-index 0 --path /new/script.sh

# 切换运行时版本
python scripts/repair.py switch-runtime --kind python
python scripts/repair.py switch-runtime --kind python --interpreter /opt/homebrew/bin/python3.12

# 白名单下载安装（manifest 见 _shared/downloader.py 注释）
python scripts/repair.py install --manifest node.json

# 不可修复：建议删除（二次确认 + 自动备份）
python scripts/repair.py delete --kind tool --id <toolId>
```

## 输出约定

统一输出 JSON。`scan` 的 `issues[]` 含 `level / kind / id / name / field / message`；修复与安装返回变更前后值；删除由服务端自动持久化备份。
