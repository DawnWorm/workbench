/** 只读代码块：逐行显示行号；长行按容器宽度换行，不横向滚动 */
export function CodeBlock({ text, className }: { text: string; className?: string }) {
  const lines = text.replace(/\n$/, '').split('\n');
  return (
    <pre className={className ? `embed-script ${className}` : 'embed-script'}>
      <code>
        {lines.map((line, i) => (
          <span className="embed-code-line" key={i}>
            <span className="embed-code-no">{i + 1}</span>
            <span className="embed-code-text">{line === '' ? ' ' : line}</span>
          </span>
        ))}
      </code>
    </pre>
  );
}
