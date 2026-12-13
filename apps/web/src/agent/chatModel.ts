import type { AgentChatEvent, AgentImage, AgentUsage, ToolKind } from '@workbeach/shared';

/**
 * 聊天区状态模型：把统一事件折叠成可渲染的块。
 * 纯函数（applyEvent）便于单测，也与 React 解耦。
 */
export type ChatItem =
  | { kind: 'user'; id: string; text: string; images?: AgentImage[]; at: number }
  /** 发送后、首个内容事件到达前的等待指示（跳点动画） */
  | { kind: 'pending'; id: string; at: number }
  | {
      kind: 'message';
      id: string;
      text: string;
      at: number;
      streaming?: boolean;
      replay?: boolean;
      startedAt?: number;
      endedAt?: number;
    }
  | {
      kind: 'thinking';
      id: string;
      text: string;
      at: number;
      streaming?: boolean;
      replay?: boolean;
      startedAt?: number;
      endedAt?: number;
    }
  | {
      kind: 'tool';
      id: string;
      name: string;
      toolKind: ToolKind;
      input?: unknown;
      output?: string;
      images?: AgentImage[];
      ok?: boolean;
      at: number;
    }
  | {
      kind: 'command';
      id: string;
      command: string;
      output: string;
      exitCode?: number;
      running: boolean;
      at: number;
    }
  | { kind: 'file'; id: string; path: string; change: 'add' | 'modify' | 'delete'; at: number }
  | { kind: 'todo'; id: string; items: { text: string; done: boolean }[]; at: number }
  | { kind: 'subagent'; id: string; name: string; status: string; detail?: string; at: number }
  | { kind: 'usage'; id: string; usage: AgentUsage; at: number }
  | { kind: 'log'; id: string; level: 'info' | 'warn' | 'error'; text: string; at: number }
  | { kind: 'error'; id: string; text: string; at: number }
  | { kind: 'raw'; id: string; line: string; at: number };

let counter = 0;
function nextId(prefix: string): string {
  counter += 1;
  return `${prefix}-${counter}`;
}

const PENDING_ID = 'pending-current';

/** 发送后插入等待指示；有 content 事件时移除 */
export function pendingItem(): ChatItem {
  return { kind: 'pending', id: PENDING_ID, at: Date.now() };
}

/** 首个可见内容块（message/thinking/tool/command/usage/error）到达 → 撤掉等待指示 */
function dropPending(items: ChatItem[]): ChatItem[] {
  return items.some((item) => item.kind === 'pending')
    ? items.filter((item) => item.kind !== 'pending')
    : items;
}

/** 用户消息（本地先插一条，避免等后端回显） */
export function userItem(text: string, images?: AgentImage[]): ChatItem {
  return {
    kind: 'user',
    id: nextId('user'),
    text,
    images: images && images.length ? images : undefined,
    at: Date.now(),
  };
}

/** 收口流式块：轮结束/出错时把仍在 streaming 的消息与思考标记为完成，避免光标常亮 */
export function finalizeStreaming(items: ChatItem[], at = Date.now()): ChatItem[] {
  let changed = false;
  const next = items.map((item) => {
    if ((item.kind === 'message' || item.kind === 'thinking') && item.streaming) {
      changed = true;
      return { ...item, streaming: false, endedAt: item.endedAt ?? at };
    }
    return item;
  });
  return changed ? next : items;
}

/** 把一条事件折叠进列表；找不到对应目标时降级追加，绝不丢信息 */
export function applyEvent(items: ChatItem[], event: AgentChatEvent): ChatItem[] {
  const at = Date.now();

  // 首个可见内容到达 → 撤掉等待动画（raw/log/session 等元信息不算）
  const contentEvent =
    event.type.startsWith('message.') ||
    event.type.startsWith('thinking.') ||
    [
      'tool.call',
      'command.started',
      'file.change',
      'todo.updated',
      'subagent.status',
      'usage',
      'error',
      'turn.failed',
    ].includes(event.type);
  const base: ChatItem[] = contentEvent ? dropPending(items) : items;

  switch (event.type) {
    case 'user.message':
      return [...base, userItem(event.text)];

    case 'message.delta':
    case 'message.completed': {
      const last = base[base.length - 1];
      const isDelta = event.type === 'message.delta';
      if (last?.kind === 'message' && last.streaming) {
        const text = isDelta ? last.text + event.text : event.text;
        return [
          ...base.slice(0, -1),
          { ...last, text, streaming: isDelta, endedAt: isDelta ? undefined : at },
        ];
      }
      return [
        ...base,
        {
          kind: 'message',
          id: nextId('msg'),
          text: event.text,
          at,
          streaming: isDelta,
          startedAt: at,
          endedAt: isDelta ? undefined : at,
        },
      ];
    }

    case 'thinking.delta':
    case 'thinking.completed': {
      const last = base[base.length - 1];
      const isDelta = event.type === 'thinking.delta';
      if (last?.kind === 'thinking' && last.streaming) {
        const text = isDelta ? last.text + event.text : event.text;
        return [
          ...base.slice(0, -1),
          { ...last, text, streaming: isDelta, endedAt: isDelta ? undefined : at },
        ];
      }
      // CLI 常在思考完成后才一次性吐出，startedAt 回退到本轮用户提问时间，
      // 让「耗时」反映真实等待时长而不是 0.0s
      const lastUser = [...base].reverse().find((item) => item.kind === 'user');
      return [
        ...base,
        {
          kind: 'thinking',
          id: nextId('think'),
          text: event.text,
          at,
          streaming: isDelta,
          startedAt: lastUser?.at ?? at,
          endedAt: isDelta ? undefined : at,
        },
      ];
    }

    case 'tool.call':
      return [
        ...base,
        {
          kind: 'tool',
          id: event.id,
          name: event.name,
          toolKind: event.kind,
          input: event.input,
          at,
        },
      ];

    case 'tool.result':
      return base.map((item) =>
        item.kind === 'tool' && item.id === event.id
          ? { ...item, ok: event.ok, output: event.output, images: event.images ?? item.images }
          : item,
      );

    case 'command.started':
      return [
        ...base,
        {
          kind: 'command',
          id: event.id,
          command: event.command,
          output: '',
          running: true,
          at,
        },
      ];

    case 'command.output':
      return base.map((item) =>
        item.kind === 'command' && item.id === event.id
          ? { ...item, output: `${item.output}${event.chunk}` }
          : item,
      );

    case 'command.finished':
      return base.map((item) =>
        item.kind === 'command' && item.id === event.id
          ? { ...item, exitCode: event.exitCode, running: false }
          : item,
      );

    case 'file.change':
      return [
        ...base,
        { kind: 'file', id: event.id, path: event.path, change: event.change, at },
      ];

    case 'todo.updated': {
      const last = [...base].reverse().find((item) => item.kind === 'todo');
      if (last) {
        const rest = base.slice(0, base.indexOf(last));
        return [...rest, { ...last, items: event.items, at }];
      }
      return [...base, { kind: 'todo', id: nextId('todo'), items: event.items, at }];
    }

    case 'subagent.status': {
      const existing = base.find((item) => item.kind === 'subagent' && item.id === event.id);
      if (existing) {
        return base.map((item) =>
          item.kind === 'subagent' && item.id === event.id
            ? { ...item, status: event.status, detail: event.detail, at }
            : item,
        );
      }
      return [
        ...base,
        {
          kind: 'subagent',
          id: event.id,
          name: event.name,
          status: event.status,
          detail: event.detail,
          at,
        },
      ];
    }

    case 'usage': {
      const last = [...base].reverse().find((item) => item.kind === 'usage');
      if (last) {
        return base.map((item) =>
          item.kind === 'usage' && item.id === last.id ? { ...item, usage: event.usage, at } : item,
        );
      }
      return [...base, { kind: 'usage', id: nextId('usage'), usage: event.usage, at }];
    }

    case 'error':
      return [...base, { kind: 'error', id: nextId('err'), text: event.message, at }];

    case 'turn.failed':
      return [...base, { kind: 'error', id: nextId('err'), text: event.message, at }];

    case 'log':
    case 'raw':
      // 原始事件与诊断输出不展示，也不进消息流（仍由后端落盘，需要时另行查看）
      return base;

    // 会话元信息由上层单独维护，不进消息流
    case 'session.started':
    case 'env.info':
    case 'turn.started':
    case 'turn.completed':
      return base;

    default:
      return items;
  }
}
