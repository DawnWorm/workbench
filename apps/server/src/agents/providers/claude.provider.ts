import type { AgentCapabilities, AgentModelList } from '@workbeach/shared';
import { ClaudeCompatibleProvider } from '../base/claude-compatible.base.js';
import type { AgentPermissionDefinition } from '../types.js';

/** Claude Code：stream-json 协议；无模型列表命令，用别名 + 自定义模型名 */
export class ClaudeProvider extends ClaudeCompatibleProvider {
  readonly id = 'claude' as const;
  readonly displayName = 'Claude Code';
  readonly vendor = 'Anthropic';
  readonly description = 'Anthropic 官方 CLI，stream-json 输出思考过程与工具调用';
  readonly binCandidates = ['claude'];

  readonly capabilities: AgentCapabilities = {
    chat: true,
    terminal: true,
    resume: true,
    streaming: true,
    thinking: true,
    toolCalls: true,
    commandLog: true,
    modelSource: 'static',
    allowCustomModel: true,
    reasoningEffort: true,
    usage: { tokens: true, cost: true, credits: false, duration: true },
  };

  readonly permissions: AgentPermissionDefinition[] = [
    {
      id: 'default',
      label: 'default（需审批的调用会被拒绝）',
      risk: 'safe',
      description: 'headless 无交互审批通道，需要确认的操作直接拒绝',
      args: ['--permission-mode', 'default'],
    },
    {
      id: 'plan',
      label: 'plan（只读规划）',
      risk: 'safe',
      description: '只做规划与读取，不写文件',
      args: ['--permission-mode', 'plan'],
    },
    {
      id: 'acceptEdits',
      label: 'acceptEdits（自动接受文件编辑）',
      risk: 'medium',
      description: '工作目录内的文件编辑自动通过，命令仍需确认',
      args: ['--permission-mode', 'acceptEdits'],
    },
    {
      id: 'auto',
      label: 'auto（模型自动判定）',
      risk: 'medium',
      description: '由模型自行决定是否放行',
      args: ['--permission-mode', 'auto'],
    },
    {
      id: 'dontAsk',
      label: 'dontAsk（不再询问）',
      risk: 'medium',
      description: '需要确认的操作按默认策略处理，不弹询问',
      args: ['--permission-mode', 'dontAsk'],
    },
    {
      id: 'manual',
      label: 'manual（全部需确认）',
      risk: 'safe',
      description: '任何操作都视为需要确认（headless 下等同拒绝）',
      args: ['--permission-mode', 'manual'],
    },
    {
      id: 'bypassPermissions',
      label: 'bypassPermissions（跳过全部权限检查）',
      risk: 'danger',
      description: '不检查任何权限，等价于完全放行，仅在隔离环境使用',
      args: ['--permission-mode', 'bypassPermissions'],
    },
  ];

  protected printArgs(): string[] {
    return ['-p', '--output-format', 'stream-json', '--verbose'];
  }

  /** claude 支持 --include-partial-messages：text/thinking 逐段 delta 推给前端，打字机式呈现 */
  protected partialMessagesArgs(): string[] {
    return ['--include-partial-messages'];
  }

  protected reasoningArgs(effort: string): string[] {
    return ['--effort', effort];
  }

  parseVersion(stdout: string): string {
    return stdout.trim().split(/\s+/)[0] ?? '';
  }

  async listModels(): Promise<AgentModelList> {
    return {
      source: 'static',
      items: [
        { id: '', label: '跟随 CLI 默认', isDefault: true },
        { id: 'fable', label: 'fable（最新）' },
        { id: 'opus', label: 'opus' },
        { id: 'sonnet', label: 'sonnet' },
        { id: 'haiku', label: 'haiku' },
      ],
      allowCustom: true,
      fetchedAt: Date.now(),
      note: 'claude 没有模型列表命令；可用别名或直接手输模型名',
    };
  }
}
