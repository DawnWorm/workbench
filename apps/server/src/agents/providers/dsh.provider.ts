import type { AgentCapabilities, AgentChatEvent, AgentModelList, AgentTurnRequest, AgentUsage } from '@workbeach/shared';
import { AbstractAgentProvider } from '../base/agent-provider.base.js';
import { contentToText, extractImages, toolKindFor } from '../base/tool-kind.js';
import {
  asJson,
  num,
  obj,
  str,
  type AgentPermissionDefinition,
  type ParseContext,
  type ResolvedAgent,
  type SpawnSpec,
} from '../types.js';

/** DeepSeek Harness：dsh --profile headless --json，任务走 stdin */
export class DshProvider extends AbstractAgentProvider {
  readonly id = 'dsh' as const;
  readonly displayName = 'DeepSeek Harness';
  readonly vendor = 'DeepSeek';
  readonly description = 'dsh --profile headless --json（单进程单任务，session-id 续接）';
  readonly binCandidates = ['dsh', 'deepseek'];

  readonly capabilities: AgentCapabilities = {
    chat: true,
    terminal: true,
    resume: true,
    streaming: false,
    thinking: true,
    toolCalls: true,
    commandLog: false,
    modelSource: 'none',
    allowCustomModel: false,
    reasoningEffort: false,
    usage: { tokens: false, cost: false, credits: false, duration: true },
  };

  readonly permissions: AgentPermissionDefinition[] = [
    {
      id: 'read-only',
      label: 'read-only（只读）',
      risk: 'safe',
      description: '只读文件系统，拒绝需审批的调用',
      args: ['--permission-mode', 'read-only', '--approval-policy', 'never'],
    },
    {
      id: 'workspace-write',
      label: 'workspace-write（可写工作区）',
      risk: 'medium',
      description: '允许修改工作区文件，需审批的调用自动拒绝',
      args: ['--permission-mode', 'workspace-write', '--approval-policy', 'never'],
    },
    {
      id: 'danger-full-access',
      label: 'danger-full-access（无沙箱）',
      risk: 'danger',
      description: '取消沙箱与审批，仅在隔离环境使用',
      args: ['--permission-mode', 'danger-full-access', '--approval-policy', 'never'],
    },
  ];

  buildChatSpawn(req: AgentTurnRequest, env: ResolvedAgent): SpawnSpec {
    const args = ['--profile', 'headless', '--json'];
    if (req.permissionMode) args.push(...this.permissionArgs(req.permissionMode).args);
    if (req.resumeSessionId) args.push('--session-id', req.resumeSessionId);
    args.push(...(env.settings.extraArgs ?? []));
    // 任务走 stdin（末尾单独的 -），避免超长提示词超出 argv 限制
    args.push('-');

    return {
      cmd: env.bin,
      args,
      cwd: req.cwd,
      env: this.permissionArgs(req.permissionMode).env,
      stdin: req.prompt,
    };
  }

  parseLine(line: string, _ctx: ParseContext): AgentChatEvent[] {
    const j = asJson(line);
    if (!j) return line.trim() ? [{ type: 'raw', line }] : [];

    const type = str(j.type);
    switch (type) {
      case 'session':
        return [
          {
            type: 'session.started',
            agentId: this.id,
            sessionId: str(j.sessionId) ?? str(obj(j.session)?.sessionId),
          },
        ];
      case 'status':
        return [];
      case 'text':
        return [{ type: 'message.completed', text: str(j.text) ?? str(j.content) ?? '' }];
      case 'thinking':
        return [{ type: 'thinking.completed', text: str(j.text) ?? str(j.content) ?? '' }];
      case 'tool_call': {
        const name = str(j.name) ?? str(j.tool) ?? 'tool';
        return [
          {
            type: 'tool.call',
            id: str(j.id) ?? `tool-${Date.now()}`,
            name,
            kind: toolKindFor(name),
            input: j.input ?? j.arguments,
          },
        ];
      }
      case 'tool_result': {
        const output = str(j.output) ?? contentToText(j.result ?? j.content ?? '');
        const images = extractImages(j.result ?? j.content);
        return [
          {
            type: 'tool.result',
            id: str(j.id) ?? 'unknown',
            ok: j.error == null,
            output: output.slice(0, 20000),
            images: images.length ? images : undefined,
          },
        ];
      }
      case 'final': {
        const usage = this.mapUsage(j);
        return [
          { type: 'usage', usage },
          { type: 'turn.completed', usage },
        ];
      }
      case 'error':
        return [{ type: 'error', message: str(j.message) ?? '未知错误', code: str(j.code) }];
      default:
        return [{ type: 'raw', line }];
    }
  }

  protected mapUsage(j: Record<string, unknown>): AgentUsage {
    const u = obj(j.usage) ?? {};
    const inputTokens = num(u.input_tokens);
    const outputTokens = num(u.output_tokens);
    return {
      inputTokens,
      outputTokens,
      cacheReadTokens: num(u.cached_input_tokens),
      reasoningTokens: num(u.reasoning_output_tokens),
      source: inputTokens !== undefined || outputTokens !== undefined ? 'reported' : 'unavailable',
    };
  }

  async listModels(): Promise<AgentModelList> {
    return {
      source: 'none',
      items: [{ id: '', label: '跟随 CLI 默认', isDefault: true }],
      allowCustom: false,
      fetchedAt: Date.now(),
      note: 'dsh 未提供模型列表命令，使用配置里的默认模型',
    };
  }
}
