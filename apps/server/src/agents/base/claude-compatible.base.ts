import type { AgentChatEvent, AgentTurnRequest, AgentUsage } from '@workbench/shared';
import { AbstractAgentProvider } from './agent-provider.base.js';
import { contentToText, extractImages, toolKindFor } from './tool-kind.js';
import { arr, asJson, num, obj, str, type Json, type ParseContext, type ResolvedAgent, type SpawnSpec } from '../types.js';
/**
 * Claude Code 系（claude / workbuddy-code / qoder）的 stream-json 协议基类。
 * 三者事件形状相同，差异只在「打印参数 / 模型参数 / 续接参数 / 版本回显字段」。
 */
export abstract class ClaudeCompatibleProvider extends AbstractAgentProvider {
  /** 进入 print + stream-json 的参数（各家不同） */
  protected abstract printArgs(): string[];

  /** 模型参数（claude 系用 --model，qoder 用 -m） */
  protected modelArgs(model: string): string[] {
    return ['--model', model];
  }

  /** 续接参数（claude 用 --resume，qoder 用 -r） */
  protected resumeArgs(sessionId: string): string[] {
    return ['--resume', sessionId];
  }

  /**
   * 增量输出参数（如 claude 的 --include-partial-messages）。
   * 默认关闭：各家 CLI 对该参数的支持需要逐一实测，支持的 provider 单独覆写。
   * 开启后 CLI 会在 assistant 消息前先吐 stream_event（text_delta / thinking_delta），
   * 前端即可打字机式渐进渲染，不再等整段消息返回。
   */
  protected partialMessagesArgs(): string[] {
    return [];
  }

  /** 工作目录参数（claude 用 cwd 直接传，qoder 用 -w） */
  protected cwdArgs(_cwd: string): string[] {
    return [];
  }

  buildChatSpawn(req: AgentTurnRequest, env: ResolvedAgent): SpawnSpec {
    const args = [...this.printArgs(), ...this.partialMessagesArgs()];
    if (req.model) args.push(...this.modelArgs(req.model));
    if (req.reasoningEffort) args.push(...this.reasoningArgs(req.reasoningEffort));
    if (req.permissionMode) args.push(...this.permissionArgs(req.permissionMode).args);
    if (req.resumeSessionId) args.push(...this.resumeArgs(req.resumeSessionId));
    if (req.cwd) args.push(...this.cwdArgs(req.cwd));
    args.push(...(env.settings.extraArgs ?? []));
    // claude 系 -p 模式不带提示词参数时从 stdin 读取
    const placed = this.placePrompt(env.bin, args, req.prompt, null);

    return {
      cmd: env.bin,
      args: placed.args,
      cwd: req.cwd,
      env: this.permissionArgs(req.permissionMode).env,
      stdin: placed.stdin,
    };
  }

  protected reasoningArgs(_effort: string): string[] {
    return [];
  }

  parseLine(line: string, ctx: ParseContext): AgentChatEvent[] {
    const j = asJson(line);
    if (!j) return line.trim() ? [{ type: 'raw', line }] : [];

    const type = str(j.type);
    switch (type) {
      case 'system':
        return this.parseSystem(j, line);
      case 'assistant':
        return this.parseAssistant(j, ctx);
      case 'user':
        return this.parseUser(j);
      case 'result':
        return this.parseResult(j);
      case 'stream_event':
        return this.parseStreamEvent(j, ctx);
      case 'error':
        return [
          {
            type: 'error',
            message: str(j.message) ?? str(obj(j.error)?.message) ?? '未知错误',
            code: str(j.code),
          },
        ];
      default:
        return [{ type: 'raw', line }];
    }
  }

  private parseSystem(j: Json, line: string): AgentChatEvent[] {
    const sub = str(j.subtype);
    if (sub === 'init') {
      const sessionId = str(j.session_id);
      const mcp = arr(j.mcp_servers)
        ?.map((s) => obj(s))
        .filter((s): s is Json => Boolean(s))
        .map((s) => ({ name: str(s.name) ?? 'unknown', status: str(s.status) ?? 'unknown' }));

      const out: AgentChatEvent[] = [];
      // init 里就带 session_id，先发一条 session.started，续接才能拿到 CLI 侧会话 id
      if (sessionId) {
        out.push({ type: 'session.started', agentId: this.id, sessionId });
      }
      out.push({
        type: 'env.info',
        cliVersion: str(j.claude_code_version) ?? str(j.version),
        model: str(j.model),
        permissionMode: str(j.permissionMode),
        cwd: str(j.cwd),
        tools: arr(j.tools)?.filter((t): t is string => typeof t === 'string'),
        mcpServers: mcp,
      });
      return out;
    }
    // 思考 token 估算流、hook 生命周期：对 UI 无意义，直接丢弃（保留在原始日志里）
    if (sub === 'thinking_tokens' || sub?.startsWith('hook_')) return [];
    if (sub?.startsWith('task_')) {
      return [
        {
          type: 'subagent.status',
          id: str(j.task_id) ?? `task-${Date.now()}`,
          name: str(j.description) ?? str(j.task_type) ?? '后台任务',
          status: sub.replace('task_', ''),
          detail: str(j.patch) ?? str(j.description),
        },
      ];
    }
    return [{ type: 'raw', line }];
  }

  private parseAssistant(j: Json, ctx: ParseContext): AgentChatEvent[] {
    const msg = obj(j.message);
    const blocks = arr(msg?.content) ?? [];
    const out: AgentChatEvent[] = [];

    for (const raw of blocks) {
      const block = obj(raw);
      if (!block) continue;
      const bt = str(block.type);
      if (bt === 'thinking') {
        // 已经用 thinking_delta 流过：用 completed 收口（文本 = 已累积内容），不再整段重发
        if (ctx.stream.sawThinkingDelta) {
          out.push({ type: 'thinking.completed', text: ctx.stream.thinking });
          ctx.stream.sawThinkingDelta = false;
          ctx.stream.thinking = '';
        } else {
          out.push({ type: 'thinking.completed', text: str(block.thinking) ?? '' });
        }
      } else if (bt === 'redacted_thinking') {
        ctx.stream.sawThinkingDelta = false;
        ctx.stream.thinking = '';
        out.push({ type: 'thinking.completed', text: '[该段思考已加密，无法展示]' });
      } else if (bt === 'text') {
        if (ctx.stream.sawTextDelta) {
          out.push({ type: 'message.completed', text: ctx.stream.text });
          ctx.stream.sawTextDelta = false;
          ctx.stream.text = '';
        } else {
          out.push({ type: 'message.completed', text: str(block.text) ?? '' });
        }
      } else if (bt === 'tool_use') {
        const name = str(block.name) ?? 'unknown';
        out.push({
          type: 'tool.call',
          id: str(block.id) ?? `tool-${ctx.seq}-${out.length}`,
          name,
          kind: toolKindFor(name),
          input: block.input,
        });
      } else {
        out.push({ type: 'raw', line: JSON.stringify(block) });
      }
    }
    return out;
  }

  private parseUser(j: Json): AgentChatEvent[] {
    const blocks = arr(obj(j.message)?.content) ?? [];
    const out: AgentChatEvent[] = [];
    for (const raw of blocks) {
      const block = obj(raw);
      if (!block) continue;
      if (str(block.type) === 'tool_result') {
        const images = extractImages(block.content);
        out.push({
          type: 'tool.result',
          id: str(block.tool_use_id) ?? 'unknown',
          ok: block.is_error !== true,
          output: contentToText(block.content).slice(0, 20000),
          images: images.length ? images : undefined,
        });
      }
    }
    return out;
  }

  private parseResult(j: Json): AgentChatEvent[] {
    const usage = this.mapUsage(j);
    const isError = j.is_error === true || str(j.subtype) === 'error';
    const message = str(j.result) ?? str(j.api_error_status) ?? str(j.subtype) ?? '执行失败';
    if (isError) {
      return [
        { type: 'usage', usage },
        { type: 'turn.failed', message: message || '执行失败' },
      ];
    }
    return [
      { type: 'usage', usage },
      { type: 'turn.completed', usage },
    ];
  }

  /** 兼容部分增量事件（--include-partial-messages 开启时到达）
   *  形如 {"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"..."}}}
   */
  private parseStreamEvent(j: Json, ctx: ParseContext): AgentChatEvent[] {
    const event = obj(j.event) ?? j;
    const delta = obj(event.delta);
    if (!delta) return [];
    const dType = str(delta.type);
    if (dType === 'text_delta' && typeof delta.text === 'string') {
      ctx.stream.sawTextDelta = true;
      ctx.stream.text += delta.text;
      return [{ type: 'message.delta', text: delta.text }];
    }
    if (dType === 'thinking_delta' && typeof delta.thinking === 'string') {
      ctx.stream.sawThinkingDelta = true;
      ctx.stream.thinking += delta.thinking;
      return [{ type: 'thinking.delta', text: delta.thinking }];
    }
    return [];
  }

  /** claude 形状的 usage 映射（含 modelUsage / costBasis / credits 兜底） */
  protected mapUsage(j: Json): AgentUsage {
    const u = obj(j.usage) ?? {};
    const modelUsageRaw = obj(j.modelUsage);
    const modelUsage: NonNullable<AgentUsage['modelUsage']> = {};
    let hasModelUsage = false;
    let costBasis: AgentUsage['costBasis'];

    if (modelUsageRaw) {
      for (const [key, value] of Object.entries(modelUsageRaw)) {
        const m = obj(value);
        if (!m) continue;
        modelUsage[key] = {
          inputTokens: num(m.inputTokens),
          outputTokens: num(m.outputTokens),
          cacheReadTokens: num(m.cacheReadInputTokens),
          cacheCreationTokens: num(m.cacheCreationInputTokens),
          costUsd: num(m.costUSD),
          credits: num(m.credits),
          contextWindow: num(m.contextWindow),
          maxOutputTokens: num(m.maxOutputTokens),
        };
        hasModelUsage = true;
        const basis = str(m.costBasis);
        if (basis === 'reported' || basis === 'estimated' || basis === 'unknown') costBasis = basis;
      }
    }

    const inputTokens = num(u.input_tokens);
    const outputTokens = num(u.output_tokens);
    const costUsd = num(j.total_cost_usd);
    const credits = num(j.total_credits);

    return {
      inputTokens,
      outputTokens,
      cacheReadTokens: num(u.cache_read_input_tokens),
      cacheCreationTokens: num(u.cache_creation_input_tokens),
      reasoningTokens: num(obj(u.output_tokens_details)?.thinking_tokens),
      costUsd,
      credits,
      costBasis: costBasis ?? (costUsd !== undefined ? 'reported' : undefined),
      durationMs: num(j.duration_ms),
      apiDurationMs: num(j.duration_api_ms),
      ttftMs: num(j.ttft_ms),
      numTurns: num(j.num_turns),
      modelUsage: hasModelUsage ? modelUsage : undefined,
      source: inputTokens !== undefined || outputTokens !== undefined ? 'reported' : 'partial',
    };
  }
}
