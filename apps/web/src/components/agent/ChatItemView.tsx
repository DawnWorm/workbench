import { memo } from 'react';
import type { ChatItem } from '../../agent/chatModel';
import { useI18n } from '../../i18n';
import { TypewriterMarkdown } from './TypewriterMarkdown';
import { ChatImages } from './ChatImages';
import { CommandLogBlock, FileChangeBlock, ToolCallBlock } from './ToolBlocks';
import { LogBlock, RawBlock, SubagentBlock, ThinkingBlock, TodoBlock, UsageFooter } from './MetaBlocks';

/** 按块类型分发渲染；新增块类型只改这里，不影响数据层 */
export const ChatItemView = memo(function ChatItemView({ item }: { item: ChatItem }) {
  const { t } = useI18n();
  switch (item.kind) {
    case 'pending':
      return (
        <div className="agent-row assistant" aria-live="polite">
          <div className="agent-bubble assistant agent-pending">
            <span className="agent-pending-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span>{t('agent.pending')}</span>
          </div>
        </div>
      );

    case 'user':
      return (
        <div className="agent-row user" id={`msg-${item.id}`}>
          <div className="agent-bubble user">
            {item.images && item.images.length > 0 && <ChatImages images={item.images} compact />}
            {item.text && <span className="agent-bubble-text">{item.text}</span>}
          </div>
        </div>
      );

    case 'message':
      return (
        <div className="agent-row assistant">
          <div className="agent-bubble assistant">
            <TypewriterMarkdown text={item.text} streaming={item.streaming} animate={!item.replay} />
          </div>
        </div>
      );

    case 'thinking':
      return <ThinkingBlock item={item} />;

    case 'tool':
      return <ToolCallBlock item={item} />;

    case 'command':
      return <CommandLogBlock item={item} />;

    case 'file':
      return <FileChangeBlock item={item} />;

    case 'todo':
      return <TodoBlock item={item} />;

    case 'subagent':
      return <SubagentBlock item={item} />;

    case 'usage':
      return <UsageFooter usage={item.usage} />;

    case 'log':
      return <LogBlock item={item} />;

    case 'error':
      return (
        <div className="agent-block agent-error">
          <div className="agent-block-head">
            <span className="agent-tool-icon">!</span>
            <span className="agent-block-name">{t('agent.block.error')}</span>
          </div>
          <div className="agent-block-detail">{item.text}</div>
        </div>
      );

    case 'raw':
      return <RawBlock item={item} />;

    default:
      return null;
  }
});
