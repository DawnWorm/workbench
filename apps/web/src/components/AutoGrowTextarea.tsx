import { useEffect, useRef, type MutableRefObject, type TextareaHTMLAttributes } from 'react';

/**
 * 自适应高度的 textarea：高度跟随内容增长，不出现滚动条。
 * - 通过 scrollHeight 实时调整 height
 * - 高度固定在 [minRows, maxPx] 区间；超高后回落到内部滚动，避免撑破弹窗
 * - `textareaRef` 可把内部节点暴露给调用方（快捷工具栏需要读写选区）
 */
export function AutoGrowTextarea({
  value,
  minRows = 2,
  maxHeight = 220,
  textareaRef,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & {
  value: string;
  minRows?: number;
  maxHeight?: number;
  textareaRef?: MutableRefObject<HTMLTextAreaElement | null>;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    // 先归零，才能拿到真实 scrollHeight
    el.style.height = 'auto';
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight || '20') || 20;
    const minHeight = lineHeight * minRows + 24; // padding 上下各 12
    const next = Math.min(Math.max(el.scrollHeight, minHeight), maxHeight);
    el.style.height = `${next}px`;
    // 未超过上限时隐藏滚动条，超过后才允许滚动
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden';
  }, [value, minRows, maxHeight]);

  return (
    <textarea
      ref={(el) => {
        ref.current = el;
        if (textareaRef) textareaRef.current = el;
      }}
      value={value}
      {...rest}
    />
  );
}
