import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type {
  AgentTurnRequest,
  AgentWsClientMessage,
  AgentWsServerMessage,
} from '@workbench/shared';
import type { AgentService } from '../services/agent.service.js';
import type { AgentSessionHistoryService } from '../services/agent-session.service.js';
import type { Store } from '../store/store.js';
import type { ChatSession } from '../agents/session/chat.session.js';
import { ValidationError } from '../errors.js';

/** @ 引用文件：目录扫描上限（条数 / 深度）与缓存，避免每次输入都全量遍历 */
const FILE_SCAN_LIMIT = 4000;
const FILE_SCAN_DEPTH = 4;
const FILE_CACHE_TTL_MS = 30_000;
const FILE_SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'target',
  'vendor',
  '__pycache__',
  '.venv',
  'venv',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
]);
const fileCache = new Map<string, { at: number; files: string[] }>();

/** 扫描目录下的文件（深度与条数受限、跳过重目录），返回相对路径（统一 / 分隔） */
function scanFiles(root: string): string[] {
  const cached = fileCache.get(root);
  if (cached && Date.now() - cached.at < FILE_CACHE_TTL_MS) return cached.files;

  const out: string[] = [];
  const stack: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }];
  while (stack.length > 0 && out.length < FILE_SCAN_LIMIT) {
    const { dir, depth } = stack.pop() as { dir: string; depth: number };
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (out.length >= FILE_SCAN_LIMIT) break;
      if (entry.isDirectory()) {
        if (depth >= FILE_SCAN_DEPTH) continue;
        if (entry.name.startsWith('.') || FILE_SKIP_DIRS.has(entry.name)) continue;
        stack.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
      } else if (entry.isFile()) {
        out.push(path.relative(root, path.join(dir, entry.name)).split(path.sep).join('/'));
      }
    }
  }
  out.sort((a, b) => a.localeCompare(b));
  fileCache.set(root, { at: Date.now(), files: out });
  return out;
}

/**
 * 智能体路由：REST 用于探测/选项/统计/会话历史，WebSocket 用于聊天流。
 * 只做协议解析与转发，业务在 AgentService / AgentSessionHistoryService。
 */
export function registerAgentRoutes(
  app: FastifyInstance,
  agentService: AgentService,
  history: AgentSessionHistoryService,
  store: Store,
): void {
  app.get<{ Querystring: { refresh?: string } }>('/api/agents', async (req) => {
    const refresh = req.query.refresh === '1';
    const agents = await agentService.listAgents({ refresh });
    return { agents, refreshedAt: Date.now() };
  });

  app.get<{ Querystring: { refresh?: string }; Params: { id: string } }>(
    '/api/agents/:id/options',
    async (req) => {
      return agentService.getOptions(req.params.id, {
        refresh: req.query.refresh === '1',
      });
    },
  );

  app.get<{ Querystring: { from?: string; to?: string } }>('/api/usage/summary', async (req) => {
    const now = Date.now();
    const to = Number(req.query.to) || now;
    const from = Number(req.query.from) || to - 7 * 24 * 60 * 60 * 1000;
    return store.usageSummary(from, to);
  });

  // ---------- 会话历史 ----------

  /** 列表（keyset 分页：before = 上一页末条 updated_at；agentId 限定某个智能体的会话） */
  app.get<{ Querystring: { limit?: string; before?: string; agentId?: string } }>(
    '/api/agent-sessions',
    async (req) => {
      const limit = Number(req.query.limit) || 50;
      const before = req.query.before ? Number(req.query.before) : undefined;
      return { sessions: history.list({ limit, before, agentId: req.query.agentId }) };
    },
  );

  /** @ 引用文件：列出工作目录下的文件（相对路径），供输入框 @ 弹层检索 */
  app.get<{ Querystring: { dir?: string; q?: string; limit?: string } }>(
    '/api/agents/files',
    async (req) => {
      const dir = req.query.dir?.trim();
      if (!dir || !path.isAbsolute(dir)) throw new ValidationError('目录必须是绝对路径');
      let stat: fs.Stats;
      try {
        stat = fs.statSync(dir);
      } catch {
        throw new ValidationError(`目录不存在: ${dir}`);
      }
      if (!stat.isDirectory()) throw new ValidationError('不是文件夹');
      const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 50);
      const q = (req.query.q ?? '').trim().toLowerCase();
      const files = scanFiles(dir);
      const hits = (q ? files.filter((file) => file.toLowerCase().includes(q)) : files).slice(0, limit);
      return { dir, files: hits };
    },
  );

  /** 单会话消息（keyset：beforeSeq = 上一页首条 seq；缺省取最近一页） */
  app.get<{ Querystring: { limit?: string; beforeSeq?: string }; Params: { id: string } }>(
    '/api/agent-sessions/:id/messages',
    async (req) => {
      const limit = Number(req.query.limit) || 200;
      const beforeSeq = req.query.beforeSeq ? Number(req.query.beforeSeq) : undefined;
      return { messages: history.messages(req.params.id, { limit, beforeSeq }) };
    },
  );

  /** 重命名 */
  app.put<{ Body: { title?: string }; Params: { id: string } }>(
    '/api/agent-sessions/:id',
    async (req, reply) => {
      const title = (req.body as { title?: string } | undefined)?.title ?? '';
      if (!history.rename(req.params.id, title)) {
        return reply.status(400).send({ code: 'RENAME_FAILED', message: 'sys:renameFailed' });
      }
      return history.get(req.params.id);
    },
  );

  /** 删除（索引行 + 会话库文件） */
  app.delete<{ Params: { id: string } }>('/api/agent-sessions/:id', async (req) => {
    history.remove(req.params.id);
    return { ok: true };
  });

  app.get('/ws/agent', { websocket: true }, (socket) => {
    let current: ChatSession | undefined;
    let closed = false;

    const send = (msg: AgentWsServerMessage): void => {
      if (closed || socket.readyState !== socket.OPEN) return;
      try {
        socket.send(JSON.stringify(msg));
      } catch {
        /* 连接已断开 */
      }
    };

    socket.on('message', (raw: Buffer | string) => {
      let msg: AgentWsClientMessage;
      try {
        msg = JSON.parse(raw.toString()) as AgentWsClientMessage;
      } catch {
        send({ type: 'error', message: 'sys:badMessage' });
        return;
      }

      if (msg.type === 'cancel') {
        current?.cancel('user');
        return;
      }

      if (msg.type === 'start') {
        void handleStart(msg.request);
      }
    });

    async function handleStart(request: AgentTurnRequest): Promise<void> {
      if (!request?.prompt?.trim()) {
        send({ type: 'error', message: 'sys:promptRequired' });
        return;
      }

      // 同一连接同时只跑一轮，先终止上一轮
      if (current && current.status === 'running') {
        current.cancel('user');
      }

      try {
        const { session, agentId, appSessionId } = await agentService.startTurn(request);
        current = session;

        send({
          type: 'session',
          sessionId: session.id,
          appSessionId,
          agentId,
          model: session.model,
          permissionMode: session.permissionMode,
        });

        session.on('event', ({ seq, event }) => {
          send({ type: 'event', seq, event });
        });
        session.on('end', (payload) => {
          send({ type: 'end', status: payload.status, usage: payload.usage });
        });

        session.start();
      } catch (err) {
        send({ type: 'error', message: (err as Error).message });
      }
    }

    socket.on('close', () => {
      closed = true;
      // 页面关闭 → 终止正在跑的进程，避免僵尸
      current?.cancel('user');
    });
  });
}
