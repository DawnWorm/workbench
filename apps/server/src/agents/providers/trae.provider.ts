import type {
  AgentCapabilities,
  AgentModelList,
  AgentModelOption,
  AgentSlashCommand,
  AgentTurnRequest,
} from '@workbench/shared';
import { CodexCompatibleProvider } from '../base/codex-compatible.base.js';
import { runProbeCommand } from '../base/exec.resolver.js';
import { arr, obj, str, type AgentPermissionDefinition, type Json, type OptionsContext } from '../types.js';

/** Trae CLI：实测 0.221.0 的 exec --json 走 Codex 兼容协议；模型走 traecli models --json */
export class TraeProvider extends CodexCompatibleProvider {
  readonly id = 'trae' as const;
  readonly displayName = 'Trae CLI';
  readonly vendor = 'Trae';
  readonly description = 'Trae CLI（traecli），exec --json 输出 Codex 兼容事件流';
  readonly binCandidates = ['traecli'];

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
    reasoningEffort: false,
    usage: { tokens: true, cost: false, credits: false, duration: true },
  };

  readonly permissions: AgentPermissionDefinition[] = [
    {
      id: 'read-only',
      label: 'read-only（只读沙箱）',
      risk: 'safe',
      description: '命令在只读沙箱内执行，不能写文件',
      args: ['-s', 'read-only'],
    },
    {
      id: 'workspace-write',
      label: 'workspace-write（可写当前工作区）',
      risk: 'medium',
      description: '允许修改工作目录并执行命令',
      args: ['-s', 'workspace-write'],
    },
    {
      id: 'auto',
      label: 'auto（工作区可写 + 自动审批）',
      risk: 'medium',
      description: '需要审批的操作交给 auto-reviewer 子代理判定',
      args: ['-s', 'workspace-write', '--permission-mode', 'auto'],
    },
    {
      id: 'danger-full-access',
      label: 'danger-full-access（无沙箱）',
      risk: 'danger',
      description: '取消沙箱但仍走审批策略，风险高',
      args: ['-s', 'danger-full-access'],
    },
    {
      id: 'yolo',
      label: 'yolo（跳过全部确认与沙箱）',
      risk: 'danger',
      description: '等价 -y/--dangerously-bypass-approvals-and-sandbox，仅在隔离环境使用',
      args: ['-y'],
    },
  ];

  /** Trae CLI 官方斜杠命令（交互终端能力；无头模式下仅通用动作可执行） */
  readonly slashCommands: AgentSlashCommand[] = [
    { id: 'models', kind: 'action', action: 'model', description: '选择本次使用的模型' },
    { id: 'permission', kind: 'action', action: 'permission', description: '选择本次的权限模式' },
    { id: 'folder', kind: 'action', action: 'folder', description: '选择本次的工作目录' },
    { id: 'agent', kind: 'action', action: 'agent', description: '切换到其他智能体' },
    { id: 'new', kind: 'action', action: 'new', description: '开始一个新对话' },
    { id: 'clear', kind: 'action', action: 'new', description: '清空上下文，开始新对话' },
    { id: 'resume', kind: 'action', action: 'history', description: '恢复历史会话' },
    { id: 'skills', kind: 'action', action: 'skill', description: '调用已同步到当前智能体的技能' },
    { id: 'copy', kind: 'action', action: 'copy', description: '复制最近一条回答' },
    { id: 'stop', kind: 'action', action: 'stop', description: '停止所有后台终端与当前运行' },
    { id: 'init', kind: 'cli-only', description: '生成项目说明文件（AGENTS.md）' },
    { id: 'fork', kind: 'cli-only', description: '从当前会话复刻出一个新分支' },
    { id: 'rename', kind: 'cli-only', description: '重命名当前会话' },
    { id: 'compact', kind: 'cli-only', description: '压缩上下文，释放窗口空间' },
    { id: 'diff', kind: 'cli-only', description: '查看当前工作区改动' },
    { id: 'review', kind: 'cli-only', description: '评审当前改动并给出问题' },
    { id: 'raw', kind: 'cli-only', description: '切换到便于复制的原始模式' },
    { id: 'ps', kind: 'cli-only', description: '查看运行中的后台进程' },
    { id: 'token-saving', kind: 'cli-only', description: '为新会话开启极简模式' },
    { id: 'help', kind: 'cli-only', description: '查看帮助与全部命令' },
  ];

  protected execArgs(): string[] {
    return ['exec', '--json', '--skip-git-repo-check'];
  }

  protected resumeHeadArgs(): string[] {
    return ['exec', 'resume'];
  }

  protected resumeTailArgs(): string[] {
    // 实测 exec resume 支持 --json 与 --skip-git-repo-check，但不支持 -s / -C
    return ['--json', '--skip-git-repo-check'];
  }

  /** 续接时只允许 -m（实测支持）；权限沿用会话原策略 */
  protected resumeExtraArgs(req: AgentTurnRequest): string[] {
    return req.model ? ['-m', req.model] : [];
  }

  parseVersion(stdout: string): string {
    // 0.221.0 的 --version 会输出多行（含 installation: public），取第一行版本号
    const first = stdout.split(/\r?\n/).find((l) => /traecli\s+\S+/.test(l));
    const m = first?.match(/traecli\s+(\S+)/);
    return m ? m[1] : (first?.trim() ?? '');
  }

  /** 模型清单：traecli models --json（实测返回数组，含 access 评估） */
  async listModels(ctx: OptionsContext): Promise<AgentModelList> {
    const res = await runProbeCommand(ctx.bin, ['models', '--json'], {
      platform: ctx.platform,
      cwd: ctx.cwd,
      timeoutMs: 10000,
    });

    const items: AgentModelOption[] = [];
    const seen = new Set<string>();
    if (res.ok) {
      try {
        const parsed = JSON.parse(res.stdout) as unknown;
        for (const raw of arr(parsed) ?? []) {
          const rec = obj(raw);
          const name = str(rec?.name);
          if (!name || seen.has(name)) continue;
          const meta = obj(obj(rec?._meta)?.trae);
          const assessment = obj(obj(meta?.access)?.assessment);
          // 只保留明确 allowed 的模型（无评估结果时也保留，避免漏掉自定义模型）
          if (str(assessment?.type) === 'denied') continue;
          seen.add(name);
          items.push({
            id: name,
            label: name,
            description: str(rec?.description),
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
        ? `来自 traecli models --json（${items.length} 个可用模型）`
        : `未获取到模型列表${res.ok ? '' : `：${res.error ?? '命令失败'}`}，可手动输入`,
    };
  }
}
