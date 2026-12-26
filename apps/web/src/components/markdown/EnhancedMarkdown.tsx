import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { CodeBlock } from './CodeBlock';
import { EmbedFallback } from './EmbedFallback';
import { EmbeddedEntityCard } from './EmbeddedEntityCard';
import { parseEmbedFence } from './embedParser';

export interface EnhancedMarkdownProps {
  text: string;
  /** 嵌入卡片是否允许执行；默认 false */
  allowExecute?: boolean;
  className?: string;
  /** 可选：渲染前重写 URL（如笔记图片 assets/ → /api/notes/assets/）；不传保持默认行为 */
  resolveUrl?: (url: string) => string;
  /** 嵌入卡片是否允许本地编辑内容（笔记编辑态开启） */
  editableEmbeds?: boolean;
  /** 保存嵌入卡片的本地内容；content 为 undefined 表示恢复实体原内容 */
  onUpdateEmbed?: (language: string, raw: string, content: string | undefined) => void;
  /** 写回完整嵌入描述（fork 保存 / 还原为引用） */
  onUpdateEmbedSpec?: (language: string, raw: string, next: import('./embedParser').EmbedSpec) => void;
}

/**
 * 增强 Markdown 渲染：非嵌入内容与既有 `.md-body` 渲染一致；
 * `wb-tool` / `wb-pipeline` 围栏渲染为只读实体卡片。
 */
export function EnhancedMarkdown({
  text,
  allowExecute = false,
  className,
  resolveUrl,
  editableEmbeds = false,
  onUpdateEmbed,
  onUpdateEmbedSpec,
}: EnhancedMarkdownProps) {
  if (!text.trim()) return null;

  // 仅拦截 pre>code[class*=language-wb-*]；其余代码块统一带行号渲染，行内 code 不覆盖
  const pre = (props: { children?: ReactNode }) => {
    const child = Children.toArray(props.children)[0];
    if (isValidElement(child)) {
      const code = child as ReactElement<{ className?: string; children?: ReactNode }>;
      const raw = String(code.props.children ?? '').replace(/\n$/, '');
      const match = /language-(wb-tool|wb-pipeline)/.exec(code.props.className ?? '');
      if (match) {
        const spec = parseEmbedFence(match[1], raw);
        if (!spec) return <EmbedFallback kind="missing-id" />;
        return (
          <EmbeddedEntityCard
            spec={spec}
            allowExecute={allowExecute}
            editable={editableEmbeds && Boolean(onUpdateEmbed || onUpdateEmbedSpec)}
            onSaveContent={onUpdateEmbed ? (content) => onUpdateEmbed(match[1], raw, content) : undefined}
            onSaveSpec={onUpdateEmbedSpec ? (next) => onUpdateEmbedSpec(match[1], raw, next) : undefined}
          />
        );
      }
      return <CodeBlock text={raw} className={code.props.className} />;
    }
    return <pre>{props.children}</pre>;
  };

  const components: Components = { pre };

  return (
    <div className={className ? `md-body ${className}` : 'md-body'}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={components}
        urlTransform={resolveUrl ? (url) => resolveUrl(url) : undefined}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
