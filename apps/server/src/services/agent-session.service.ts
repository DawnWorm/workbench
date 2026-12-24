import { randomUUID } from 'node:crypto';
import type { AgentChatEvent, AgentSessionSummary } from '@workbench/shared';
import type { Store } from '../store/store.js';
import { AgentSessionStore, type AppendRow, type SessionMessageRow } from '../store/agent-session.store.js';
import type { ChatSession, SessionEndPayload } from '../agents/session/chat.session.js';

/**
 * 会话历史：主库索引（列表/标题/摘要）+ 每会话独立库文件（消息内容）。
 * 性能规则（方案 §8.3）：列表只查主库；会话内 keyset 分页；写入批量事务；大字段进 blobs。
 */
export class AgentSessionHistoryService {
  private readonly files: AgentSessionStore;

  constructor(private readonly index: Store, dataDir: string) {
    this.files = new AgentSessionStore(dataDir);
  }

  // ---------- 查询（给 REST 用） ----------

  list(opts: { limit?: number; before?: number; agentId?: string } = {}): AgentSessionSummary[] {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
    return this.index.listAgentSessions(limit, opts.before, opts.agentId);
  }

  get(id: string): AgentSessionSummary | undefined {
    return this.index.getAgentSession(id);
  }

  messages(
    id: string,
    opts: { limit?: number; beforeSeq?: number } = {},
  ): SessionMessageRow[] {
    if (!this.files.exists(id)) return [];
    return this.files.read(id, opts);
  }

  rename(id: string, title: string): boolean {
    const trimmed = title.trim();
    if (!trimmed) return false;
    return this.index.renameAgentSession(id, trimmed);
  }

  remove(id: string): boolean {
    const existed = Boolean(this.index.getAgentSession(id)) || this.files.exists(id);
    this.index.deleteAgentSession(id);
    this.files.remove(id);
    return existed;
  }

  // ---------- 写入（给聊天链路用） ----------

  /**
   * 确保会话索引行存在：appSessionId 缺省（或已删）时新建。
   * 返回实际使用的会话 id；续接用的 CLI 会话 id 也一并带回。
   */
  ensureSession(req: {
    appSessionId?: string;
    agentId: string;
    prompt: string;
    cwd?: string;
    model?: string;
    permissionMode?: string;
  }): { appSessionId: string; cliSessionId?: string; turn: number } {
    const existing = req.appSessionId ? this.index.getAgentSession(req.appSessionId) : undefined;

    if (existing) {
      const turn = this.files.exists(existing.id) ? this.files.lastTurn(existing.id) + 1 : 1;
      return { appSessionId: existing.id, cliSessionId: existing.cliSessionId, turn };
    }

    const appSessionId = req.appSessionId && /^[a-zA-Z0-9_-]+$/.test(req.appSessionId)
      ? req.appSessionId
      : randomUUID();
    this.index.createAgentSession({
      id: appSessionId,
      agentId: req.agentId,
      title: req.prompt,
      cwd: req.cwd,
      model: req.model,
      permissionMode: req.permissionMode,
      createdAt: Date.now(),
    });
    // 会话库文件与索引行同时创建，后续 recordUserMessage / attach 才能落盘
    this.files.ensure(appSessionId);
    return { appSessionId, turn: 1 };
  }

  /** 记录用户消息（每轮开头，不依赖 CLI 回显） */
  recordUserMessage(appSessionId: string, turn: number, text: string): void {
    if (!this.files.exists(appSessionId)) return;
    const event: AgentChatEvent = { type: 'user.message', text };
    this.files.append(appSessionId, [{ turn, kind: 'user', createdAt: Date.now(), event }]);
  }

  /**
   * 挂到一轮 ChatSession 上：归一化事件缓冲批量落盘，轮结束后刷新索引行。
   * delta / turn.* / 元信息事件不落盘（读取端重放 completed 即可还原最终内容）。
   */
  attach(
    session: ChatSession,
    ctx: { appSessionId: string; turn: number; agentId: string; cwd?: string },
  ): void {
    if (!this.files.exists(ctx.appSessionId)) return;

    let buffer: AppendRow[] = [];
    let lastMessageText = '';
    /** 已落库的 CLI 会话 id，避免每个事件都重复写索引 */
    let persistedCliId: string | undefined;

    const flush = (): void => {
      if (!buffer.length) return;
      const batch = buffer;
      buffer = [];
      try {
        this.files.append(ctx.appSessionId, batch);
      } catch {
        /* 落盘失败不影响聊天 */
      }
    };

    // 2s 定时兜底 + 50 条阈值 + 轮结束，三个触发点任一命中即批量写
    const timer = setInterval(flush, 2000);
    timer.unref?.();

    const PERSISTED = new Set([
      'message.completed',
      'thinking.completed',
      'tool.call',
      'tool.result',
      'command.started',
      'command.output',
      'command.finished',
      'file.change',
      'todo.updated',
      'subagent.status',
      'usage',
      'error',
    ]);

    const onEvent = ({ event }: { seq: number; event: AgentChatEvent }): void => {
      // CLI 一上报会话 id 就落索引：本轮即使随后被暂停/取消，下一轮也能 --resume 续接上下文
      if (event.type === 'session.started' && event.sessionId && event.sessionId !== persistedCliId) {
        persistedCliId = event.sessionId;
        try {
          this.index.touchAgentSession(ctx.appSessionId, { cliSessionId: event.sessionId });
        } catch {
          /* 索引刷新失败不影响聊天 */
        }
      }
      if (!PERSISTED.has(event.type)) return;
      // 图片 base64 体积大，不落盘（历史重放不含图片，避免会话库膨胀）
      const persisted: AgentChatEvent =
        event.type === 'tool.result' && event.images?.length
          ? { ...event, images: undefined }
          : event;
      if (persisted.type === 'message.completed' && persisted.text) {
        lastMessageText = persisted.text;
      }
      buffer.push({ turn: ctx.turn, kind: kindOf(persisted), createdAt: Date.now(), event: persisted });
      if (buffer.length >= 50) flush();
    };

    const onEnd = (payload: SessionEndPayload): void => {
      clearInterval(timer);
      // 轮结束补一条最终用量（含本轮总时长）：历史重放也能看到完整用量
      if (payload.usage) {
        buffer.push({
          turn: ctx.turn,
          kind: 'usage',
          createdAt: Date.now(),
          event: { type: 'usage', usage: payload.usage },
        });
      }
      flush();
      try {
        this.index.touchAgentSession(ctx.appSessionId, {
          preview: (lastMessageText || '').slice(0, 120),
          messageCount: this.files.count(ctx.appSessionId),
          cliSessionId: session.sessionIdFromCli,
          model: session.reportedModel ?? session.model,
          permissionMode: session.permissionMode,
          cwd: ctx.cwd,
          bytes: this.files.bytes(ctx.appSessionId),
        });
      } catch {
        /* 索引刷新失败不影响会话 */
      }
    };

    session.on('event', onEvent);
    session.once('end', onEnd);
  }
}

/** 会话文件里 kind 列：粗粒度即可，主要用于排查，重放以事件本身为准 */
function kindOf(event: AgentChatEvent): string {
  switch (event.type) {
    case 'message.completed':
      return 'text';
    case 'thinking.completed':
      return 'thinking';
    case 'tool.call':
    case 'tool.result':
      return 'tool';
    case 'command.started':
    case 'command.output':
    case 'command.finished':
      return 'command';
    case 'file.change':
      return 'file';
    case 'todo.updated':
      return 'todo';
    case 'usage':
      return 'usage';
    case 'error':
      return 'error';
    default:
      return 'other';
  }
}
