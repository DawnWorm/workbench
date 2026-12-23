import { useEffect, useRef, useState } from 'react';
import { MarkdownBlock } from './MarkdownBlock';

/** 超过这个长度不再逐字动画：长文本每帧重新解析 markdown 会造成明显卡顿与内存抖动 */
const MAX_ANIMATE_LENGTH = 4000;
/** 流式长文本先按纯文本渲染，结束后再一次性渲染 markdown（避免高频重解析整段 AST） */
const PLAIN_STREAM_LENGTH = 8000;

/**
 * 打字机渲染：文本渐进显现，运行中（delta 流式）持续跟手。
 * - animate=false（历史回放/静态块）：直接整段渲染，无动画
 * - 文本超过阈值：不逐字动画；流式中超过更大阈值时用纯文本占位，结束后再渲染 markdown
 * - 显示完成后立刻清掉定时器，避免每条历史消息都留下一个常驻 40ms 定时器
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
  const shouldAnimate = animate && text.length <= MAX_ANIMATE_LENGTH;
  const [shown, setShown] = useState(() => (shouldAnimate ? 0 : text.length));
  const shownRef = useRef(shown);

  useEffect(() => {
    if (!shouldAnimate) {
      shownRef.current = text.length;
      setShown(text.length);
      return;
    }
    // 起点从「已显示长度」出发：流式追加时从当前进度继续，不重头打字
    shownRef.current = Math.min(shownRef.current, text.length);
    setShown(shownRef.current);
    // 已经显示完：不再创建定时器（等新文本到达时再重新开始）
    if (shownRef.current >= text.length) return;

    let timer: ReturnType<typeof setInterval> | undefined;
    timer = setInterval(() => {
      const remaining = text.length - shownRef.current;
      if (remaining <= 0) {
        if (timer) clearInterval(timer);
        return;
      }
      const step = Math.max(2, Math.ceil(remaining * 0.12));
      shownRef.current = Math.min(text.length, shownRef.current + step);
      setShown(shownRef.current);
    }, 40);
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [text, shouldAnimate]);

  const done = shown >= text.length;
  const typing = shouldAnimate && (!done || Boolean(streaming));
  const plain = Boolean(streaming) && text.length > PLAIN_STREAM_LENGTH;

  return (
    <>
      {plain ? (
        <pre className="agent-stream-plain">{text}</pre>
      ) : (
        <MarkdownBlock text={shouldAnimate ? text.slice(0, shown) : text} />
      )}
      {typing && <span className="type-caret" aria-hidden="true" />}
    </>
  );
}
