import { ChatSession, type ChatSessionInit } from './chat.session.js';

/** 会话管理器：只负责生命周期与清理，不包含任何智能体特定逻辑。 */
export class SessionManager {
  private readonly sessions = new Map<string, ChatSession>();
  private readonly cleanupTimers = new Map<string, NodeJS.Timeout>();

  /** 用工厂创建（默认 new ChatSession，测试可注入） */
  create(
    init: ChatSessionInit,
    factory: (init: ChatSessionInit) => ChatSession = (i) => new ChatSession(i),
  ): ChatSession {
    const session = factory(init);
    this.sessions.set(session.id, session);
    session.once('end', () => {
      // 结束后保留 5 分钟供前端补拉信息，再清理
      const timer = setTimeout(() => {
        this.sessions.delete(session.id);
        this.cleanupTimers.delete(session.id);
      }, 5 * 60_000);
      timer.unref?.();
      this.cleanupTimers.set(session.id, timer);
    });
    return session;
  }

  get(id: string): ChatSession | undefined {
    return this.sessions.get(id);
  }

  cancel(id: string): boolean {
    const session = this.sessions.get(id);
    if (!session) return false;
    session.cancel('user');
    return true;
  }

  cancelAll(): void {
    for (const session of this.sessions.values()) session.cancel('user');
  }

  get size(): number {
    return this.sessions.size;
  }
}
