import { useEffect, useState } from 'react';
import type { AgentUsage } from '@workbench/shared';
import type { ChatItem } from '../../agent/chatModel';
import { useI18n } from '../../i18n';
import { TypewriterMarkdown } from './TypewriterMarkdown';

type ThinkingItem = Extract<ChatItem, { kind: 'thinking' }>;
type TodoItem = Extract<ChatItem, { kind: 'todo' }>;
type SubagentItem = Extract<ChatItem, { kind: 'subagent' }>;
type LogItem = Extract<ChatItem, { kind: 'log' }>;
type RawItem = Extract<ChatItem, { kind: 'raw' }>;

/** 思考过程：默认折叠，运行中显示实时耗时，完成后显示总耗时 */
export function ThinkingBlock({ item }: { item: ThinkingItem }) {
  const { t } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!item.streaming) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [item.streaming]);

  if (!item.text.trim()) return null;

  const start = item.startedAt ?? item.at;
  const end = item.endedAt ?? (item.streaming ? now : item.at);
  const seconds = Math.max(0, (end - start) / 1000);
  const timeLabel = item.streaming
    ? t('agent.block.thinkingRunning', { value: `${seconds.toFixed(0)}s` })
    : t('agent.block.thinkingTime', { value: `${seconds.toFixed(1)}s` });

  return (
    <details
      className="agent-block agent-thinking"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        {t('agent.block.thinking')}
        {item.streaming ? '…' : ''}
        <span className="agent-thinking-time">{timeLabel}</span>
      </summary>
      {/* 折叠时不渲染思考正文：历史会话里大段思考不占 DOM 与内存 */}
      {open && (
        <div className="agent-thinking-body">
          <TypewriterMarkdown text={item.text} streaming={item.streaming} animate={!item.replay} />
        </div>
      )}
    </details>
  );
}

/** 计划清单 */
export function TodoBlock({ item }: { item: TodoItem }) {
  const { t } = useI18n();
  if (!item.items.length) return null;
  return (
    <div className="agent-block agent-todo">
      <div className="agent-block-head">
        <span className="agent-tool-icon">☑</span>
        <span className="agent-block-name">{t('agent.block.todo')}</span>
      </div>
      <ul className="agent-todo-list">
        {item.items.map((todo, i) => (
          <li key={i} className={todo.done ? 'done' : ''}>
            <span className="agent-todo-mark">{todo.done ? '✓' : '○'}</span>
            {todo.text}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 子任务 / 后台任务状态 */
export function SubagentBlock({ item }: { item: SubagentItem }) {
  const { t } = useI18n();
  return (
    <div className="agent-block agent-subagent">
      <div className="agent-block-head">
        <span className="agent-tool-icon">⛭</span>
        <span className="agent-block-name">{item.name}</span>
        <span className="agent-chip">{item.status}</span>
      </div>
      {item.detail && <div className="agent-block-detail">{item.detail}</div>}
    </div>
  );
}

/** 诊断日志（stderr 等） */
export function LogBlock({ item }: { item: LogItem }) {
  const { t } = useI18n();
  return (
    <details className={`agent-block agent-log ${item.level}`}>
      <summary>{t('agent.block.log', { count: item.text.split('\n').length })}</summary>
      <pre className="agent-pre">{item.text}</pre>
    </details>
  );
}

/** 未能归类的原始事件：折叠保留，绝不丢数据 */
export function RawBlock({ item }: { item: RawItem }) {
  const { t } = useI18n();
  return (
    <details className="agent-block agent-raw">
      <summary>{t('agent.block.raw')}</summary>
      <pre className="agent-pre">{item.line}</pre>
    </details>
  );
}

/** 本轮用量（缺失字段不显示，绝不显示 0 冒充） */
export function UsageFooter({ usage }: { usage: AgentUsage }) {
  const { t } = useI18n();
  const fmt = (n: number): string => {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return String(n);
  };

  const parts: string[] = [];
  if (usage.inputTokens !== undefined) parts.push(t('agent.block.usageIn', { value: fmt(usage.inputTokens) }));
  if (usage.outputTokens !== undefined) parts.push(t('agent.block.usageOut', { value: fmt(usage.outputTokens) }));
  if (usage.cacheReadTokens) parts.push(t('agent.block.usageCache', { value: fmt(usage.cacheReadTokens) }));
  if (usage.reasoningTokens) parts.push(t('agent.block.usageThink', { value: fmt(usage.reasoningTokens) }));
  if (usage.durationMs !== undefined) {
    parts.push(t('agent.block.usageDuration', { value: `${(usage.durationMs / 1000).toFixed(1)}s` }));
  }
  if (usage.costUsd !== undefined) {
    parts.push(
      usage.costBasis === 'unknown'
        ? t('agent.block.usageCostUnknown', { value: usage.costUsd.toFixed(4) })
        : t('agent.block.usageCost', { value: usage.costUsd.toFixed(4) }),
    );
  }
  if (usage.credits !== undefined) parts.push(t('agent.block.usageCredits', { value: usage.credits }));
  if (!parts.length) return null;

  return (
    <div className="agent-usage">
      <span className="agent-usage-title">{t('agent.block.usage')}</span>
      {parts.map((part) => (
        <span key={part} className="agent-usage-item">
          {part}
        </span>
      ))}
    </div>
  );
}
