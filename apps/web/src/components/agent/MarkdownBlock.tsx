import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/** Markdown 渲染（GFM：表格 / 任务列表 / 删除线 / 自动链接） */
export function MarkdownBlock({ text }: { text: string }) {
  if (!text.trim()) return null;
  return (
    <div className="md-body">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
    </div>
  );
}
