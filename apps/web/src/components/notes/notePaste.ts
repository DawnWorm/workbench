/** 剪贴板项的最小结构（DataTransferItem 的结构子集，便于单测） */
export interface ClipboardItemLike {
  kind: string;
  type: string;
  getAsFile(): File | null;
}

/**
 * 从剪贴板项中筛出图片文件。
 * 无图片时返回空数组，调用方应保持默认文本粘贴行为。
 */
export function pickImageFiles(
  items: ArrayLike<ClipboardItemLike> | undefined | null,
): File[] {
  if (!items) return [];
  return Array.from(items)
    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
    .map((item) => item.getAsFile())
    .filter((file): file is File => Boolean(file));
}
