/** 把正文里的 assets/<filename> 重写为 /api/notes/assets/<filename>；其它 URL 原样返回 */
export function resolveNoteAssetUrl(url: string): string {
  const match = /^assets\/([A-Za-z0-9._-]+)$/.exec(url);
  return match ? `/api/notes/assets/${match[1]}` : url;
}

/** 计算关键词在文本中的全部命中区间（大小写不敏感） */
export function matchRanges(text: string, keyword: string): Array<[number, number]> {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return [];
  const lower = text.toLowerCase();
  const ranges: Array<[number, number]> = [];
  let from = 0;
  for (;;) {
    const index = lower.indexOf(needle, from);
    if (index < 0) break;
    ranges.push([index, index + needle.length]);
    from = index + needle.length;
  }
  return ranges;
}

/**
 * 在纯文本中按命中区间切分，产出 [{text, hit}] 供高亮渲染。
 * 区间先排序并合并重叠，越界裁剪，空区间忽略。
 */
export function splitByRanges(
  text: string,
  ranges: Array<[number, number]>,
): Array<{ text: string; hit: boolean }> {
  const normalized = ranges
    .map(([start, end]) => [Math.max(0, start), Math.min(text.length, end)] as [number, number])
    .filter(([start, end]) => start < end)
    .sort((a, b) => a[0] - b[0]);

  const merged: Array<[number, number]> = [];
  for (const [start, end] of normalized) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }

  const parts: Array<{ text: string; hit: boolean }> = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) parts.push({ text: text.slice(cursor, start), hit: false });
    parts.push({ text: text.slice(start, end), hit: true });
    cursor = end;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), hit: false });
  return parts;
}
