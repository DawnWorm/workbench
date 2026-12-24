import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AgentChatEvent,
  AgentImage,
  AgentImageInput,
  AgentSessionSummary,
  AgentTurnRequest,
  AgentUsage,
  AgentWsServerMessage,
} from '@workbench/shared';
import { agentsApi } from '../api/agents';
import { gt, translateSys } from '../i18n';
import { applyEvent, finalizeStreaming, pendingItem, pruneImages, userItem, type ChatItem } from './chatModel';

/** 把 data URL 拆成 { mediaType, data }，供本地缩略图展示 */
function dataUrlToImage(input: AgentImageInput): AgentImage | undefined {
  const match = /^data:([^;]+);base64,(.*)$/s.exec(input.dataUrl);
  if (!match) return undefined;
  return { mediaType: match[1], data: match[2] };
}

export type ChatPhase = 'idle' | 'connecting' | 'running' | 'ok' | 'error' | 'cancelled';

export interface ChatMeta {
  sessionId?: string;
  appSessionId?: string;
  agentId?: string;
  model?: string;
  permissionMode?: string;
  cliVersion?: string;
  reportedModel?: string;
  tools?: number;
  mcpServers?: number;
}

interface StoredMessage {
  seq: number;
  turn: number;
  kind: string;
  createdAt: number;
  event: AgentChatEvent;
}

function wsUrl(): string {
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${window.location.host}/ws/agent`;
}

/**
 * 聊天流 hook：WebSocket 只建一次，start 帧发起一轮，事件经 applyEvent 折叠为块。
 * 与具体智能体无关；模型/权限选择由调用方作为请求级覆盖传入。
 * 会话落盘：后端维护 appSessionId（工作台会话），前端只在首次发送后记住它，
 * 后续轮次自动续到同一会话；loadSession 可把历史会话回放进消息流并继续对话。
 */
export function useAgentChat() {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [phase, setPhase] = useState<ChatPhase>('idle');
  const [meta, setMeta] = useState<ChatMeta>({});
  const [usage, setUsage] = useState<AgentUsage | null>(null);
  const [error, setError] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const resumeRef = useRef<string | undefined>(undefined);
  const phaseRef = useRef<ChatPhase>('idle');
  const appSessionRef = useRef<string | undefined>(undefined);
  /** 本轮发起时间：用于客户端兜底计算总耗时（CLI 未上报时也能显示） */
  const turnStartedRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  const handleMessage = useCallback((raw: string) => {
    let msg: AgentWsServerMessage;
    try {
      msg = JSON.parse(raw) as AgentWsServerMessage;
    } catch {
      return;
    }

    switch (msg.type) {
      case 'session':
        // 后端为本次发送分配的工作台会话 id：记住它，下一轮继续追加到同一会话
        if (msg.appSessionId) {
          appSessionRef.current = msg.appSessionId;
        }
        setMeta((prev) => ({
          ...prev,
          sessionId: msg.sessionId,
          appSessionId: msg.appSessionId ?? prev.appSessionId,
          agentId: msg.agentId,
          model: msg.model ?? prev.model,
          permissionMode: msg.permissionMode ?? prev.permissionMode,
        }));
        break;

      case 'event': {
        const event = msg.event;
        if (event.type === 'env.info') {
          setMeta((prev) => ({
            ...prev,
            cliVersion: event.cliVersion ?? prev.cliVersion,
            reportedModel: event.model ?? prev.reportedModel,
            tools: event.tools?.length ?? prev.tools,
            mcpServers: event.mcpServers?.length ?? prev.mcpServers,
          }));
        }
        if (event.type === 'session.started' && event.sessionId) {
          // 记录 CLI 侧会话 id，下一轮续接用
          resumeRef.current = event.sessionId;
        }
        if (event.type === 'error') {
          setError(translateSys(event.message));
        }
        setItems((prev) => applyEvent(prev, event as AgentChatEvent));
        break;
      }

      case 'end': {
        const elapsed = turnStartedRef.current ? Date.now() - turnStartedRef.current : undefined;
        // CLI 上报 durationMs=0（如部分本地模型）视为无效，用客户端计时兜底，避免显示 0.0s
        const reportedDuration =
          msg.usage?.durationMs !== undefined && msg.usage.durationMs > 0
            ? msg.usage.durationMs
            : undefined;
        const usage: AgentUsage | undefined = msg.usage
          ? { ...msg.usage, durationMs: reportedDuration ?? elapsed }
          : elapsed !== undefined
            ? { durationMs: elapsed, source: 'partial' }
            : undefined;
        setPhase(msg.status);
        setUsage(usage ?? null);
        setItems((prev) => {
          const finalized = finalizeStreaming(prev).filter((item) => item.kind !== 'pending');
          // 无论成功/失败/取消，结束都补一条用量（含总耗时），保证失败也有 token/耗时可见
          return usage ? applyEvent(finalized, { type: 'usage', usage }) : finalized;
        });
        turnStartedRef.current = undefined;
        break;
      }

      case 'error': {
        const elapsed = turnStartedRef.current ? Date.now() - turnStartedRef.current : undefined;
        setPhase('error');
        setError(translateSys(msg.message));
        setItems((prev) => {
          const finalized = finalizeStreaming(prev).filter((item) => item.kind !== 'pending');
          const usage: AgentUsage | undefined =
            elapsed !== undefined ? { durationMs: elapsed, source: 'partial' } : undefined;
          return usage ? applyEvent(finalized, { type: 'usage', usage }) : finalized;
        });
        turnStartedRef.current = undefined;
        break;
      }

      default:
        break;
    }
  }, []);

  const ensureSocket = useCallback(async (): Promise<WebSocket> => {
    const existing = wsRef.current;
    if (existing && existing.readyState === WebSocket.OPEN) return existing;

    return new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(wsUrl());
      wsRef.current = ws;

      ws.onopen = () => resolve(ws);
      ws.onerror = () => reject(new Error(gt('sys.wsUnavailable')));
      ws.onmessage = (e) => handleMessage(String(e.data));
      ws.onclose = () => {
        wsRef.current = null;
        if (phaseRef.current === 'running' || phaseRef.current === 'connecting') {
          setPhase('error');
          setError(gt('sys.wsDisconnected'));
        }
      };
    });
  }, [handleMessage]);

  /** 发送一轮（appSessionId / resumeSessionId 自动带上，实现多轮续接） */
  const send = useCallback(
    async (request: AgentTurnRequest, opts: { appendUser?: boolean } = {}) => {
      const prompt = request.prompt.trim();
      if (!prompt) return;

      setError(null);
      setUsage(null);
      setPhase('connecting');
      turnStartedRef.current = Date.now();
      const localImages = (request.images ?? [])
        .map(dataUrlToImage)
        .filter((img): img is AgentImage => Boolean(img));
      // 只保留最近几条带图消息的图片，避免 base64 图片在长会话里无限堆积
      setItems((prev) => {
        // 重试时复用上一条用户消息，不重复插入
        const base = opts.appendUser === false ? prev : [...prev, userItem(prompt, localImages)];
        return pruneImages([...base, pendingItem()]);
      });

      try {
        const ws = await ensureSocket();
        setPhase('running');
        ws.send(
          JSON.stringify({
            type: 'start',
            request: {
              ...request,
              prompt,
              appSessionId: request.appSessionId ?? appSessionRef.current,
              resumeSessionId: request.resumeSessionId ?? resumeRef.current,
            },
          }),
        );
      } catch (err) {
        setPhase('error');
        setError((err as Error).message);
        setItems((prev) => prev.filter((item) => item.kind !== 'pending'));
      }
    },
    [ensureSocket],
  );

  const cancel = useCallback(() => {
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'cancel' }));
    }
  }, []);

  /** 失败重试：复用最后一条用户消息，清掉上一轮失败留下的尾部块后重新发起 */
  const retryLast = useCallback(
    async (extra: Omit<AgentTurnRequest, 'prompt'>) => {
      const lastUser = [...items].reverse().find((it) => it.kind === 'user');
      if (!lastUser || lastUser.kind !== 'user') return;
      // 重发时带上原消息附带的图片（data URL 形态还原）
      const images = lastUser.images?.map((img) => ({
        name: 'image',
        dataUrl: `data:${img.mediaType};base64,${img.data}`,
      }));
      setItems((prev) => {
        const idx = prev.findIndex((it) => it.id === lastUser.id);
        return idx >= 0 ? prev.slice(0, idx + 1) : prev;
      });
      await send({ ...extra, prompt: lastUser.text, images }, { appendUser: false });
    },
    [items, send],
  );

  /** 新会话：清空消息并断开续接 */
  const reset = useCallback(() => {
    resumeRef.current = undefined;
    appSessionRef.current = undefined;
    turnStartedRef.current = undefined;
    setItems([]);
    setMeta({});
    setUsage(null);
    setError(null);
    setPhase('idle');
  }, []);

  /**
   * 打开历史会话：拉取落盘事件 → applyEvent 重放 → 继续对话可续接（CLI 会话 id 已记录）。
   * 重放块标记 replay=true，不做打字机动画。
   */
  const loadSession = useCallback(
    async (summary: AgentSessionSummary): Promise<boolean> => {
      try {
        const res = await agentsApi.sessionMessages(summary.id);
        // 回放用落盘时间折叠事件（applyEvent 第三参），否则历史消息会全按“现在”打戳：
        // 时间分隔显示成今天、思考耗时算成「今天 - 昨天」的假长耗时。
        let replayed: ChatItem[] = [];
        for (const row of res.messages) {
          replayed = applyEvent(replayed, row.event, row.createdAt);
        }
        replayed = replayed.map((item) =>
          item.kind === 'message' || item.kind === 'thinking' ? { ...item, replay: true } : item,
        );

        resumeRef.current = summary.cliSessionId;
        appSessionRef.current = summary.id;
        setItems(replayed);
        setMeta({
          appSessionId: summary.id,
          agentId: summary.agentId,
          model: summary.model,
          permissionMode: summary.permissionMode,
        });
        setUsage(null);
        setError(null);
        setPhase('idle');
        return true;
      } catch (err) {
        setError((err as Error).message);
        return false;
      }
    },
    [],
  );

  useEffect(
    () => () => {
      wsRef.current?.close();
      wsRef.current = null;
    },
    [],
  );

  return { items, phase, meta, usage, error, send, cancel, retryLast, reset, loadSession };
}
