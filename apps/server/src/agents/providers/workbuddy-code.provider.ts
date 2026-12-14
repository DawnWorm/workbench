import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { AgentCapabilities, AgentModelList, AgentModelOption } from '@workbench/shared';
import { ClaudeCompatibleProvider } from '../base/claude-compatible.base.js';
import type { AgentPermissionDefinition, OptionsContext } from '../types.js';

/** 从 models.json 里宽松地提取模型 id/名称（结构随版本变化，不硬依赖） */
function readModelsFromJson(file: string): AgentModelOption[] {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : ((parsed as Record<string, unknown>)?.models as unknown[]) ?? [];
    if (!Array.isArray(list)) return [];

    return list
      .map((item): AgentModelOption | undefined => {
        if (typeof item === 'string') return { id: item, label: item };
        if (!item || typeof item !== 'object') return undefined;
        const rec = item as Record<string, unknown>;
        const id =
          (typeof rec.id === 'string' && rec.id) ||
          (typeof rec.model === 'string' && rec.model) ||
          (typeof rec.name === 'string' && rec.name) ||
          '';
        if (!id) return undefined;
        const label =
          (typeof rec.displayName === 'string' && rec.displayName) ||
          (typeof rec.display_name === 'string' && rec.display_name) ||
          (typeof rec.name === 'string' && rec.name) ||
          id;
        const description =
          typeof rec.description === 'string' ? rec.description : undefined;
        return { id, label, description };
      })
      .filter((m): m is AgentModelOption => Boolean(m));
  } catch {
    return [];
  }
}

/** WorkBuddy Code（CodeBuddy Code）：与 claude 同构；模型来自 models.json */
export class WorkbuddyCodeProvider extends ClaudeCompatibleProvider {
  readonly id = 'workbuddy-code' as const;
  readonly displayName = 'WorkBuddy Code';
  readonly vendor = 'Tencent';
  readonly description = '腾讯 CodeBuddy Code CLI（codebuddy / cbc），stream-json 与 claude 同构';
  readonly binCandidates = ['codebuddy', 'cbc'];

  readonly capabilities: AgentCapabilities = {
    chat: true,
    terminal: true,
    resume: true,
    streaming: false,
    thinking: true,
    toolCalls: true,
    commandLog: true,
    modelSource: 'config-file',
    allowCustomModel: true,
    reasoningEffort: false,
    usage: { tokens: true, cost: true, credits: false, duration: true },
  };

  readonly permissions: AgentPermissionDefinition[] = [
    {
      id: 'default',
      label: 'default（需审批的调用会被拒绝）',
      risk: 'safe',
      description: 'headless 无交互审批，需要确认的操作直接拒绝',
      args: ['--permission-mode', 'default'],
    },
    {
      id: 'plan',
      label: 'plan（只读规划）',
      risk: 'safe',
      description: '只做规划与读取',
      args: ['--permission-mode', 'plan'],
    },
    {
      id: 'acceptEdits',
      label: 'acceptEdits（自动接受文件编辑）',
      risk: 'medium',
      description: '工作目录内的编辑自动通过',
      args: ['--permission-mode', 'acceptEdits'],
    },
    {
      id: 'auto',
      label: 'auto（模型自动判定）',
      risk: 'medium',
      description: '由模型自行决定放行',
      args: ['--permission-mode', 'auto'],
    },
    {
      id: 'dontAsk',
      label: 'dontAsk（不再询问）',
      risk: 'medium',
      description: '需要确认的操作按默认策略处理',
      args: ['--permission-mode', 'dontAsk'],
    },
    {
      id: 'bypassPermissions',
      label: 'bypassPermissions（跳过全部权限检查）',
      risk: 'danger',
      description: '完全放行，仅在隔离环境使用',
      args: ['--permission-mode', 'bypassPermissions'],
    },
  ];

  protected printArgs(): string[] {
    return ['-p', '--output-format', 'stream-json'];
  }

  parseVersion(stdout: string): string {
    return stdout.trim().split(/\s+/)[0] ?? '';
  }

  async listModels(ctx: OptionsContext): Promise<AgentModelList> {
    const home = os.homedir();
    const files = [
      path.join(home, '.codebuddy', 'models.json'),
      ...(ctx.cwd ? [path.join(ctx.cwd, '.codebuddy', 'models.json')] : []),
    ];

    const seen = new Set<string>();
    const items: AgentModelOption[] = [];
    let foundFile = false;

    for (const file of files) {
      const list = readModelsFromJson(file);
      if (list.length) foundFile = true;
      for (const m of list) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        items.push(m);
      }
    }

    return {
      source: foundFile ? 'config-file' : 'none',
      items: [{ id: '', label: '跟随 CLI 默认', isDefault: true }, ...items],
      allowCustom: true,
      fetchedAt: Date.now(),
      note: foundFile
        ? '来自 ~/.codebuddy/models.json 与项目级配置'
        : '未找到 models.json，可手动输入模型名（如 hy3 / kimi-k3-2）',
    };
  }
}
