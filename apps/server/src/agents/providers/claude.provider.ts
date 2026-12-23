import type { AgentCapabilities, AgentModelList, AgentSlashCommand } from '@workbench/shared';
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

  /** Claude Code 官方斜杠命令（无头模式下仅部分有等价动作，其余标注 cli-only） */
  readonly slashCommands: AgentSlashCommand[] = [
    { id: 'model', kind: 'action', action: 'model', description: '切换模型（Opus / Sonnet / Haiku）' },
    { id: 'permissions', kind: 'action', action: 'permission', description: '调整工具权限与审批规则' },
    { id: 'add-dir', kind: 'action', action: 'folder', description: '添加本次可访问的工作目录' },
    { id: 'clear', kind: 'action', action: 'new', description: '清空上下文，开始新会话' },
    { id: 'resume', kind: 'action', action: 'history', description: '恢复历史会话' },
    { id: 'skills', kind: 'action', action: 'skill', description: '调用已同步到当前智能体的技能' },
    { id: 'compact', kind: 'cli-only', description: '压缩对话历史以释放上下文' },
    { id: 'context', kind: 'cli-only', description: '查看上下文窗口占用' },
    { id: 'usage', kind: 'cli-only', description: '查看本次用量与花费（/cost 别名）' },
    { id: 'cost', kind: 'cli-only', description: '查看本次用量与花费' },
    { id: 'effort', kind: 'cli-only', description: '调整推理强度' },
    { id: 'plan', kind: 'cli-only', description: '进入只读规划模式' },
    { id: 'rewind', kind: 'cli-only', description: '回滚代码与对话到检查点' },
    { id: 'branch', kind: 'cli-only', description: '从当前会话分支出新分支' },
    { id: 'fork', kind: 'cli-only', description: '把当前会话复制到后台会话' },
    { id: 'btw', kind: 'cli-only', description: '提问但不写入对话历史' },
    { id: 'diff', kind: 'cli-only', description: '查看本次改动' },
    { id: 'code-review', kind: 'cli-only', description: '评审当前改动（/review 别名）' },
    { id: 'security-review', kind: 'cli-only', description: '安全评审当前改动' },
    { id: 'init', kind: 'cli-only', description: '生成项目说明文件（CLAUDE.md）' },
    { id: 'memory', kind: 'cli-only', description: '查看与管理项目记忆' },
    { id: 'mcp', kind: 'cli-only', description: '管理 MCP 服务器' },
    { id: 'agents', kind: 'cli-only', description: '管理子智能体' },
    { id: 'hooks', kind: 'cli-only', description: '管理生命周期钩子' },
    { id: 'config', kind: 'cli-only', description: '打开配置编辑器' },
    { id: 'doctor', kind: 'cli-only', description: '诊断安装与配置问题' },
    { id: 'status', kind: 'cli-only', description: '查看会话状态与设置' },
    { id: 'export', kind: 'cli-only', description: '导出对话' },
    { id: 'help', kind: 'cli-only', description: '查看帮助与全部命令' },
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
