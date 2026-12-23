import { useEffect, useRef, useState } from 'react';
import type { ChatItem } from '../../agent/chatModel';
import { useI18n } from '../../i18n';
import { ChatImages } from './ChatImages';

const TOOL_ICON: Record<string, string> = {
  bash: '⌘',
  read: '📄',
  write: '✎',
  edit: '✎',
  search: '🔍',
  mcp: '⚙',
  task: '⛭',
  web: '🌐',
  other: '•',
};

type ToolItem = Extract<ChatItem, { kind: 'tool' }>;
type CommandItem = Extract<ChatItem, { kind: 'command' }>;
type FileItem = Extract<ChatItem, { kind: 'file' }>;

/**
 * 折叠容器：头部（图标 + 名称 + 状态）始终可见，明细默认收起；
 * 运行中自动展开，结束后自动收起；用户可随时手动开合。
 */
function CollapsibleBlock({
  className,
  summary,
  running,
  children,
}: {
  className: string;
  summary: React.ReactNode;
  running: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(running);
  const wasRunning = useRef(running);

  useEffect(() => {
    // 运行中保持展开；结束瞬间自动收起（用户之后仍可手动展开）
    if (wasRunning.current && !running) setOpen(false);
    if (running) setOpen(true);
    wasRunning.current = running;
  }, [running]);

  return (
    <details
      className={`${className} collapsible ${open ? 'is-open' : ''}`}
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="agent-block-head">{summary}</summary>
      {/* 折叠时不渲染明细：长会话里大量工具输出/终端日志不占 DOM 与内存 */}
      {open && children}
    </details>
  );
}

/** 工具明细：只在展开时挂载，避免大入参/长输出在折叠状态下反复序列化与占内存 */
function ToolDetail({ item }: { item: ToolItem }) {
  const { t } = useI18n();
  const inputText = item.input === undefined ? '' : JSON.stringify(item.input, null, 2);
  return (
    <>
      {item.images && item.images.length > 0 && (
        <div className="agent-detail-section">
          <ChatImages images={item.images} />
        </div>
      )}
      {inputText && (
        <div className="agent-detail-section">
          <div className="agent-detail-label">{t('agent.block.input')}</div>
          <pre className="agent-pre">{inputText}</pre>
        </div>
      )}
      {item.output !== undefined && (
        <div className="agent-detail-section">
          <div className="agent-detail-label">{t('agent.block.result')}</div>
          <pre className="agent-pre">{item.output || '( )'}</pre>
        </div>
      )}
    </>
  );
}

/** 工具调用 / 结果（整卡可折叠：头部是摘要，入参+结果收进明细） */
export function ToolCallBlock({ item }: { item: ToolItem }) {
  const { t } = useI18n();
  const running = item.ok === undefined;
  const status = running
    ? t('agent.block.running')
    : item.ok
      ? t('agent.block.success')
      : t('agent.block.fail');
  const hasDetail =
    item.input !== undefined || item.output !== undefined || Boolean(item.images?.length);

  if (!hasDetail) {
    return (
      <div className={`agent-block agent-tool ${item.ok === false ? 'is-fail' : ''}`}>
        <div className="agent-block-head">
          <span className="agent-tool-icon">{TOOL_ICON[item.toolKind] ?? '•'}</span>
          <span className="agent-block-name">{item.name}</span>
          <span className={`agent-chip ${item.ok === false ? 'danger' : item.ok ? 'ok' : ''}`}>{status}</span>
        </div>
      </div>
    );
  }

  return (
    <CollapsibleBlock
      className={`agent-block agent-tool ${item.ok === false ? 'is-fail' : ''}`}
      running={running}
      summary={
        <>
          <span className="agent-tool-icon">{TOOL_ICON[item.toolKind] ?? '•'}</span>
          <span className="agent-block-name">{item.name}</span>
          <span className={`agent-chip ${item.ok === false ? 'danger' : item.ok ? 'ok' : ''}`}>{status}</span>
        </>
      }
    >
      <ToolDetail item={item} />
    </CollapsibleBlock>
  );
}

/** 命令执行日志（等宽 + 退出码；输出明细可折叠） */
export function CommandLogBlock({ item }: { item: CommandItem }) {
  const { t } = useI18n();
  const failed = typeof item.exitCode === 'number' && item.exitCode !== 0;
  const running = Boolean(item.running);
  const head = (
    <>
      <span className="agent-tool-icon">$</span>
      <code className="agent-cmd">{item.command}</code>
      {item.running ? (
        <span className="agent-chip">{t('agent.block.running')}</span>
      ) : item.exitCode === undefined ? (
        <span className="agent-chip">{t('agent.block.finished')}</span>
      ) : (
        <span className={`agent-chip ${failed ? 'danger' : 'ok'}`}>exit {item.exitCode}</span>
      )}
    </>
  );

  if (!item.output) {
    return (
      <div className={`agent-block agent-command ${failed ? 'is-fail' : ''}`}>
        <div className="agent-block-head">{head}</div>
      </div>
    );
  }

  return (
    <CollapsibleBlock
      className={`agent-block agent-command ${failed ? 'is-fail' : ''}`}
      running={running}
      summary={head}
    >
      <pre className="agent-pre agent-pre-terminal">{item.output}</pre>
    </CollapsibleBlock>
  );
}

/** 文件改动 */
export function FileChangeBlock({ item }: { item: FileItem }) {
  const { t } = useI18n();
  const label =
    item.change === 'add'
      ? t('agent.file.add')
      : item.change === 'delete'
        ? t('agent.file.delete')
        : t('agent.file.modify');
  return (
    <div className="agent-block agent-file">
      <div className="agent-block-head">
        <span className="agent-tool-icon">✎</span>
        <span className="agent-block-name">{item.path}</span>
        <span className="agent-chip">{label}</span>
      </div>
    </div>
  );
}
