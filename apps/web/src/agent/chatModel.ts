import type { AgentChatEvent, AgentImage, AgentUsage, ToolKind } from '@workbench/shared';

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

/** 单个文本字段上限：终端输出/工具结果超长时保留尾部，避免长会话内存无上限增长 */
const MAX_OUTPUT_CHARS = 120_000;
/** 工具入参里单个字符串上限（Write 类工具会带整份文件内容） */
const MAX_INPUT_STRING = 20_000;
/** 最多保留多少条带图片的消息（图片是 base64，单张可达数 MB） */
const MAX_IMAGE_ITEMS = 6;

function clipText(text: string, limit = MAX_OUTPUT_CHARS): string {
  if (text.length <= limit) return text;
  return `…（已截断，仅保留最后 ${limit} 字符）\n${text.slice(-limit)}`;
}

/** 递归裁剪工具入参里的大字符串，避免把整份文件内容常驻内存 */
function clipInput(value: unknown, depth = 0): unknown {
  if (depth > 6) return value;
  if (typeof value === 'string') {
    return value.length > MAX_INPUT_STRING
      ? `${value.slice(0, MAX_INPUT_STRING)}…（已截断 ${value.length - MAX_INPUT_STRING} 字符）`
      : value;
  }
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => clipInput(item, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out[key] = clipInput(val, depth + 1);
    }
    return out;
  }
  return value;
}

/** 只保留最近 N 条带图消息的图片，其余剥离（base64 图片是主要的内存放大来源） */
export function pruneImages(items: ChatItem[]): ChatItem[] {
  const holders: number[] = [];
  items.forEach((item, index) => {
    if ((item.kind === 'user' || item.kind === 'tool') && item.images?.length) holders.push(index);
  });
  if (holders.length <= MAX_IMAGE_ITEMS) return items;
  const drop = new Set(holders.slice(0, holders.length - MAX_IMAGE_ITEMS));
  return items.map((item, index) => (drop.has(index) ? { ...item, images: undefined } : item));
}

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

/** 用户消息（本地先插一条，避免等后端回显）；`at` 供历史回放传入落盘时间 */
export function userItem(text: string, images?: AgentImage[], at = Date.now()): ChatItem {
  return {
    kind: 'user',
    id: nextId('user'),
    text,
    images: images && images.length ? images : undefined,
    at,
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

/** 把一条事件折叠进列表；找不到对应目标时降级追加，绝不丢信息。
 *  `at` 默认取当前时刻；历史回放时传入落盘时间，保证时间戳与耗时计算一致。 */
export function applyEvent(items: ChatItem[], event: AgentChatEvent, at = Date.now()): ChatItem[] {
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
      return [...base, userItem(event.text, undefined, at)];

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

    case 'tool.call': {
      // CLI 可能对同一 id 重复下发（item.started + item.completed）：更新而不是追加，避免重复 key
      const exists = base.some((item) => item.kind === 'tool' && item.id === event.id);
      if (exists) {
        return base.map((item) =>
          item.kind === 'tool' && item.id === event.id
            ? { ...item, name: event.name, toolKind: event.kind, input: event.input }
            : item,
        );
      }
      return [
        ...base,
        {
          kind: 'tool',
          id: event.id,
          name: event.name,
          toolKind: event.kind,
          input: clipInput(event.input),
          at,
        },
      ];
    }

    case 'tool.result': {
      const updated = base.map((item) =>
        item.kind === 'tool' && item.id === event.id
          ? {
              ...item,
              ok: event.ok,
              output: event.output === undefined ? item.output : clipText(event.output),
              images: event.images ?? item.images,
            }
          : item,
      );
      return event.images?.length ? pruneImages(updated) : updated;
    }

    case 'command.started': {
      const exists = base.some((item) => item.kind === 'command' && item.id === event.id);
      if (exists) {
        return base.map((item) =>
          item.kind === 'command' && item.id === event.id
            ? { ...item, command: event.command, running: true }
            : item,
        );
      }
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
    }

    case 'command.output':
      return base.map((item) =>
        item.kind === 'command' && item.id === event.id
          ? { ...item, output: clipText(`${item.output}${event.chunk}`) }
          : item,
      );

    case 'command.finished':
      return base.map((item) =>
        item.kind === 'command' && item.id === event.id
          ? { ...item, exitCode: event.exitCode, running: false }
          : item,
      );

    case 'file.change': {
      // 同一路径只保留一条（CLI 会按 started/completed 重复上报同一改动）
      const existing = base.find((item) => item.kind === 'file' && item.path === event.path);
      if (existing && existing.kind === 'file') {
        return base.map((item) =>
          item.kind === 'file' && item.id === existing.id
            ? { ...item, change: event.change, at }
            : item,
        );
      }
      // 用自增 id 而非 CLI 的 item 索引，避免不同改动撞 key
      return [...base, { kind: 'file', id: nextId('file'), path: event.path, change: event.change, at }];
    }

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
      // 每轮一个用量块：只更新「最后一条用户消息之后」的用量块，
      // 否则多轮会互相覆盖，只剩第一轮位置上的一个块。
      let lastUser = -1;
      let lastUsage = -1;
      for (let i = base.length - 1; i >= 0; i -= 1) {
        if (lastUser < 0 && base[i].kind === 'user') lastUser = i;
        if (lastUsage < 0 && base[i].kind === 'usage') lastUsage = i;
        if (lastUser >= 0 && lastUsage >= 0) break;
      }
      if (lastUsage > lastUser) {
        return base.map((item, index) =>
          index === lastUsage && item.kind === 'usage' ? { ...item, usage: event.usage, at } : item,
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
