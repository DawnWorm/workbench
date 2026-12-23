import type { AgentChatEvent, AgentTurnRequest, AgentUsage } from '@workbench/shared';
import { AbstractAgentProvider } from './agent-provider.base.js';
import { toolKindFor } from './tool-kind.js';
import { arr, asJson, num, obj, str, type Json, type ParseContext, type ResolvedAgent, type SpawnSpec } from '../types.js';

/**
 * Codex 兼容协议基类（codex 与 trae 实测同构）。
 * 事件：thread.started / turn.started / item.started|updated|completed / turn.completed / turn.failed / error。
 */
export abstract class CodexCompatibleProvider extends AbstractAgentProvider {
  /** exec 的固定前缀参数（如 ['exec','--json','--skip-git-repo-check']） */
  protected abstract execArgs(): string[];

  /** 续接时的固定参数（如 ['exec','resume'] 后接 sessionId） */
  protected abstract resumeHeadArgs(): string[];

  /** 续接时的固定尾参数（只放各家都验证过的参数，默认仅 --json） */
  protected resumeTailArgs(): string[] {
    return ['--json'];
  }

  /**
   * 续接时允许追加的参数。
   * 重要：`exec resume` 的参数集与 `exec` **不同**（实测 trae 不支持 -s / -C），
   * 默认什么都不加，由各 provider 按自己验证过的能力覆写。
   */
  protected resumeExtraArgs(_req: AgentTurnRequest, _env: ResolvedAgent): string[] {
    return [];
  }

  protected modelArgs(model: string): string[] {
    return ['-m', model];
  }

  protected cwdArgs(cwd: string): string[] {
    return ['-C', cwd];
  }

  buildChatSpawn(req: AgentTurnRequest, env: ResolvedAgent): SpawnSpec {
    // 提示词统一走 stdin（PROMPT 传 `-`）：Windows 上 traecli / codex 是 .cmd 入口，
    // 经 cmd.exe 启动时参数不能含换行，多行提示词或图片附加说明会触发
    // cross-spawn 报错「Arguments cannot contain line breaks when executed through cmd.exe」。
    // 两家 CLI 均支持「PROMPT 为 - 时从标准输入读取」，同时规避 argv 长度上限。
    if (req.resumeSessionId) {
      // 续接：沿用会话原有策略，不再重复传权限/目录，避免触发不支持的参数
      const args = [
        ...this.resumeHeadArgs(),
        req.resumeSessionId,
        ...this.resumeTailArgs(),
        ...this.resumeExtraArgs(req, env),
        '-',
      ];
      return { cmd: env.bin, args, cwd: req.cwd, env: env.settings.env, stdin: req.prompt };
    }

    const permission = this.permissionArgs(req.permissionMode);
    const common: string[] = [];
    if (req.cwd) common.push(...this.cwdArgs(req.cwd));
    if (req.model) common.push(...this.modelArgs(req.model));
    common.push(...permission.args);
    common.push(...(env.settings.extraArgs ?? []));

    const args = [...this.execArgs(), ...common, '-'];
    return { cmd: env.bin, args, cwd: req.cwd, env: permission.env, stdin: req.prompt };
  }

  parseLine(line: string, ctx: ParseContext): AgentChatEvent[] {
    const j = asJson(line);
    if (!j) return line.trim() ? [{ type: 'raw', line }] : [];

    const type = str(j.type);
    switch (type) {
      case 'thread.started':
        return [{ type: 'session.started', agentId: this.id, sessionId: str(j.thread_id) }];
      case 'turn.started':
        return [{ type: 'turn.started' }];
      case 'item.started':
      case 'item.updated':
      case 'item.completed':
        return this.parseItem(type, obj(j.item), line, ctx);
      case 'turn.completed': {
        const usage = this.mapUsage(j);
        return [
          { type: 'usage', usage },
          { type: 'turn.completed', usage },
        ];
      }
      case 'turn.failed':
        return [
          { type: 'usage', usage: this.mapUsage(j) },
          { type: 'turn.failed', message: str(obj(j.error)?.message) ?? '执行失败' },
        ];
      case 'error':
        return [{ type: 'error', message: str(j.message) ?? '未知错误' }];
      default:
        return [{ type: 'raw', line }];
    }
  }

  private parseItem(
    phase: string,
    item: Json | undefined,
    line: string,
    ctx: ParseContext,
  ): AgentChatEvent[] {
    if (!item) return [{ type: 'raw', line }];
    const itemType = str(item.type);
    const id = str(item.id) ?? `item-${Date.now()}`;
    const completed = phase === 'item.completed';

    switch (itemType) {
      case 'reasoning':
        return this.parseTextItem(id, item, ctx, 'thinking', completed);

      case 'agent_message':
        return this.parseTextItem(id, item, ctx, 'message', completed);

      case 'command_execution': {
        const command = str(item.command) ?? '';
        if (!completed) {
          return [{ type: 'command.started', id, command }];
        }
        const out: AgentChatEvent[] = [];
        const output = str(item.aggregated_output);
        if (output) out.push({ type: 'command.output', id, chunk: output });
        out.push({ type: 'command.finished', id, exitCode: num(item.exit_code) });
        return out;
      }

      case 'file_change': {
        const changes = arr(item.changes) ?? [];
        const out: AgentChatEvent[] = [];
        for (const c of changes) {
          const change = obj(c);
          const p = str(change?.path);
          if (!p) continue;
          const kind = str(change?.kind) ?? 'modify';
          out.push({
            type: 'file.change',
            id: `${id}-${out.length}`,
            path: p,
            change: kind === 'add' || kind === 'create' ? 'add' : kind === 'delete' ? 'delete' : 'modify',
          });
        }
        return out;
      }

      case 'mcp_tool_call': {
        const name = str(item.tool) ?? 'mcp';
        if (!completed) {
          return [
            {
              type: 'tool.call',
              id,
              name,
              kind: 'mcp',
              title: str(item.server),
              input: item.arguments,
            },
          ];
        }
        return [
          {
            type: 'tool.result',
            id,
            ok: item.error == null,
            output: typeof item.result === 'string' ? item.result : JSON.stringify(item.result ?? ''),
          },
        ];
      }

      case 'web_search':
        return completed
          ? [
              {
                type: 'tool.call',
                id,
                name: 'web_search',
                kind: 'web',
                title: str(item.query),
                input: { query: str(item.query) },
              },
            ]
          : [];

      case 'todo_list': {
        const items = (arr(item.items) ?? []).map((raw) => {
          const t = obj(raw);
          return { text: str(t?.text) ?? '', done: t?.completed === true };
        });
        return items.length ? [{ type: 'todo.updated', items }] : [];
      }

      case 'error':
        return [{ type: 'error', message: str(item.message) ?? '工具执行出错' }];

      default:
        return completed ? [{ type: 'raw', line }] : [];
    }
  }

  /**
   * codex/trae 的 reasoning / agent_message：item.updated 带的是累积文本。
   * 按 item id 算差量发 delta（实时上屏），completed 时用最终累积文本收口，
   * 前端 applyEvent 见到 completed 会把 streaming 块替换为完整文本，不会重复。
   */
  private parseTextItem(
    id: string,
    item: Json,
    ctx: ParseContext,
    kind: 'thinking' | 'message',
    completed: boolean,
  ): AgentChatEvent[] {
    if (typeof item.text !== 'string') return [];
    const text = item.text;
    const prev = ctx.stream.itemTexts.get(id) ?? '';
    const out: AgentChatEvent[] = [];

    if (text.length > prev.length) {
      const delta = text.slice(prev.length);
      ctx.stream.itemTexts.set(id, text);
      out.push(kind === 'thinking' ? { type: 'thinking.delta', text: delta } : { type: 'message.delta', text: delta });
    }

    if (completed) {
      ctx.stream.itemTexts.delete(id);
      out.push(
        kind === 'thinking'
          ? { type: 'thinking.completed', text }
          : { type: 'message.completed', text },
      );
    }
    return out;
  }

  /** codex/trae 的 usage：只有 token，没有费用 */
  protected mapUsage(j: Json): AgentUsage {
    const u = obj(j.usage) ?? {};
    const inputTokens = num(u.input_tokens);
    const outputTokens = num(u.output_tokens);
    return {
      inputTokens,
      outputTokens,
      cacheReadTokens: num(u.cached_input_tokens),
      cacheCreationTokens: num(u.cache_creation_input_tokens),
      reasoningTokens: num(u.reasoning_output_tokens),
      costBasis: undefined,
      source: inputTokens !== undefined || outputTokens !== undefined ? 'reported' : 'partial',
    };
  }
}
