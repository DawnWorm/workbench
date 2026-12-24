import type { AgentCapabilities, AgentModelList, AgentModelOption, AgentSlashCommand, AgentTurnRequest } from '@workbench/shared';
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

  /** Codex CLI 官方斜杠命令（交互终端能力；无头模式下仅通用动作可执行） */
  readonly slashCommands: AgentSlashCommand[] = [
    { id: 'model', kind: 'action', action: 'model', description: '选择模型与推理强度' },
    { id: 'permissions', kind: 'action', action: 'permission', description: '设置免审批范围' },
    { id: 'approvals', kind: 'action', action: 'permission', description: '设置免审批范围（/permissions 别名）' },
    { id: 'new', kind: 'action', action: 'new', description: '开始新对话' },
    { id: 'resume', kind: 'action', action: 'history', description: '恢复历史对话' },
    { id: 'skills', kind: 'action', action: 'skill', description: '调用已同步到当前智能体的技能' },
    { id: 'mention', kind: 'action', action: 'file', description: '引用一个文件作为上下文' },
    { id: 'review', kind: 'cli-only', description: '评审当前工作区改动' },
    { id: 'diff', kind: 'cli-only', description: '查看 git diff（含未跟踪文件）' },
    { id: 'init', kind: 'cli-only', description: '生成 AGENTS.md 脚手架' },
    { id: 'compact', kind: 'cli-only', description: '总结对话以释放上下文' },
    { id: 'undo', kind: 'cli-only', description: '回滚最近一轮改动' },
    { id: 'status', kind: 'cli-only', description: '查看会话配置与 token 用量' },
    { id: 'mcp', kind: 'cli-only', description: '列出已配置的 MCP 工具' },
    { id: 'plan', kind: 'cli-only', description: '切换到规划模式' },
    { id: 'fork', kind: 'cli-only', description: '把当前对话分叉到新线程' },
    { id: 'ps', kind: 'cli-only', description: '查看后台终端与输出' },
    { id: 'personality', kind: 'cli-only', description: '设置回答风格' },
    { id: 'experimental', kind: 'cli-only', description: '开关实验性功能' },
    { id: 'statusline', kind: 'cli-only', description: '配置状态栏字段' },
    { id: 'debug-config', kind: 'cli-only', description: '打印配置诊断信息' },
    { id: 'feedback', kind: 'cli-only', description: '向维护者反馈日志' },
    { id: 'logout', kind: 'cli-only', description: '退出登录' },
    { id: 'quit', kind: 'cli-only', description: '退出 CLI' },
    { id: 'help', kind: 'cli-only', description: '查看帮助与全部命令' },
  ];

  protected execArgs(): string[] {
    return ['exec', '--json', '--skip-git-repo-check'];
  }

  protected resumeHeadArgs(): string[] {
    return ['exec', 'resume'];
  }

  /** 续接时带上本次选择的模型（codex exec resume 支持 -m），否则历史会话切换模型不生效 */
  protected resumeExtraArgs(req: AgentTurnRequest): string[] {
    return req.model ? ['-m', req.model] : [];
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
