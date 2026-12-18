import type { NoteColorKey } from '@workbench/shared';

/** 颜色小圆点；`color` 为 undefined 时不渲染 */
export function NoteColorDot({ color, size = 8 }: { color?: NoteColorKey; size?: number }) {
  if (!color) return null;
  return (
    <span
      className={`note-color-dot note-color-${color}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    />
  );
}
