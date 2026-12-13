import { useEffect, useRef, useState } from 'react';
import { MarkdownBlock } from './MarkdownBlock';

/**
 * 打字机渲染：文本渐进显现，运行中（delta 流式）持续跟手。
 * - animate=false（历史回放/静态块）：直接整段渲染，无动画
 * - 步进按剩余长度比例加速：短文本几十毫秒出完，长文本也不会拖太久
 * - 用切片文本走 markdown 渲染，代码块/表格在打字过程中也能正常呈现
 */
export function TypewriterMarkdown({
  text,
  streaming,
  animate = true,
}: {
  text: string;
  streaming?: boolean;
  animate?: boolean;
}) {
  const [shown, setShown] = useState(() => (animate ? 0 : text.length));
  const shownRef = useRef(shown);

  useEffect(() => {
    if (!animate) {
      shownRef.current = text.length;
      setShown(text.length);
      return;
    }
    // 起点从「已显示长度」出发：流式追加时从当前进度继续，不重头打字
    shownRef.current = Math.min(shownRef.current, text.length);
    setShown(shownRef.current);

    const timer = setInterval(() => {
      const remaining = text.length - shownRef.current;
      if (remaining <= 0) return;
      const step = Math.max(2, Math.ceil(remaining * 0.12));
      shownRef.current = Math.min(text.length, shownRef.current + step);
      setShown(shownRef.current);
    }, 32);
    return () => clearInterval(timer);
  }, [text, animate]);

  const done = shown >= text.length;
  const typing = animate && (!done || Boolean(streaming));

  return (
    <>
      <MarkdownBlock text={text.slice(0, shown)} />
      {typing && <span className="type-caret" aria-hidden="true" />}
    </>
  );
}
