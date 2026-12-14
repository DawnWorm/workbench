import type { AgentCapabilities, AgentModelList, AgentModelOption } from '@workbench/shared';
import { CodexCompatibleProvider } from '../base/codex-compatible.base.js';
import { runProbeCommand } from '../base/exec.resolver.js';
import type { AgentPermissionDefinition, OptionsContext } from '../types.js';

/** Codex CLI：codex exec --json（item.* 协议）；模型走 codex debug models 动态获取 */
export class CodexProvider extends CodexCompatibleProvider {
  readonly id = 'codex' as const;
  readonly displayName = 'Codex CLI';
  readonly vendor = 'OpenAI';
  readonly description = 'OpenAI Codex CLI，codex exec --json 输出 JSONL 事件';
  readonly binCandidates = ['codex'];

  readonly capabilities: AgentCapabilities = {
    chat: true,
    terminal: true,
    resume: true,
    streaming: false,
    thinking: true,
    toolCalls: true,
    commandLog: true,
    modelSource: 'dynamic-cli',
    allowCustomModel: true,
    reasoningEffort: true,
    usage: { tokens: true, cost: false, credits: false, duration: true },
  };

  readonly permissions: AgentPermissionDefinition[] = [
    {
      id: 'read-only',
      label: 'read-only（只读沙箱）',
      risk: 'safe',
      description: '只在只读沙箱内执行，不能写文件',
      args: ['-s', 'read-only'],
    },
    {
      id: 'workspace-write',
      label: 'workspace-write（可写当前工作区）',
      risk: 'medium',
      description: '允许修改工作目录内的文件与执行命令',
      args: ['-s', 'workspace-write'],
    },
    {
      id: 'danger-full-access',
      label: 'danger-full-access（无沙箱全放行）',
      risk: 'danger',
      description: '取消沙箱与审批，风险极高',
      args: ['-s', 'danger-full-access'],
    },
  ];

  protected execArgs(): string[] {
    return ['exec', '--json', '--skip-git-repo-check'];
  }

  protected resumeHeadArgs(): string[] {
    return ['exec', 'resume'];
  }

  /** 模型清单：codex debug models --bundled（不联网，输出 JSON 目录） */
  async listModels(ctx: OptionsContext): Promise<AgentModelList> {
    const res = await runProbeCommand(ctx.bin, ['debug', 'models', '--bundled'], {
      platform: ctx.platform,
      cwd: ctx.cwd,
      timeoutMs: 8000,
    });

    const items: AgentModelOption[] = [];
    const seen = new Set<string>();
    if (res.ok) {
      try {
        const parsed = JSON.parse(res.stdout) as unknown;
        const list = Array.isArray(parsed)
          ? parsed
          : ((parsed as Record<string, unknown>)?.models as unknown[]) ?? [];
        for (const raw of list) {
          if (!raw || typeof raw !== 'object') continue;
          const rec = raw as Record<string, unknown>;
          const id =
            (typeof rec.slug === 'string' && rec.slug) ||
            (typeof rec.id === 'string' && rec.id) ||
            (typeof rec.model === 'string' && rec.model) ||
            '';
          if (!id || seen.has(id)) continue;
          seen.add(id);
          const label =
            (typeof rec.display_name === 'string' && rec.display_name) ||
            (typeof rec.displayName === 'string' && rec.displayName) ||
            id;
          items.push({
            id,
            label,
            description: typeof rec.description === 'string' ? rec.description : undefined,
            isDefault: rec.is_default === true || rec.isDefault === true,
          });
        }
      } catch {
        /* 解析失败走回落 */
      }
    }

    return {
      source: items.length ? 'dynamic-cli' : 'none',
      items: [{ id: '', label: '跟随 CLI 默认', isDefault: true }, ...items],
      allowCustom: true,
      fetchedAt: Date.now(),
      note: items.length
        ? '来自 codex debug models --bundled'
        : `未获取到模型目录${res.ok ? '' : `：${res.error ?? '命令失败'}`}，可手动输入模型名`,
    };
  }
}
