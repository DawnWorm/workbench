import { memo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/** 插件数组提到模块级：避免每次渲染都新建 processor（长会话/打字机会放大开销） */
const REMARK_PLUGINS = [remarkGfm];
/** 超长正文直接按纯文本渲染：markdown AST 可能是原文的数十倍，长会话里会撑爆内存 */
const MAX_MARKDOWN_CHARS = 200_000;

/** Markdown 渲染（GFM：表格 / 任务列表 / 删除线 / 自动链接） */
export const MarkdownBlock = memo(function MarkdownBlock({ text }: { text: string }) {
  if (!text.trim()) return null;
  if (text.length > MAX_MARKDOWN_CHARS) {
    return <pre className="agent-stream-plain">{text}</pre>;
  }
  return (
    <div className="md-body">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS}>{text}</ReactMarkdown>
    </div>
  );
});
