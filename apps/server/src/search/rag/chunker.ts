import type { SearchTypeGroup } from '@workbench/shared';

/**
 * 分块（design D2）：
 * - Markdown 按标题切节、节内按空行段落合并；
 * - 代码按 60 行窗口、10 行重叠；
 * - 其余按段落合并，超长段落按句号 / 换行回退切并保留重叠。
 * 不变量：`text === normalizeNewlines(原文).slice(startOffset, endOffset)`。
 */

export interface ChunkDraft {
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
  text: string;
}

const CHUNK_MIN_CHARS = 800;
const CHUNK_MAX_CHARS = 1200;
const CHUNK_OVERLAP_CHARS = 120;
const CODE_WINDOW_LINES = 60;
const CODE_OVERLAP_LINES = 10;

interface Range {
  start: number;
  end: number;
}

/** 统一换行：分块偏移以规范化后的文本为基准（CRLF / CR → LF） */
export function normalizeNewlines(raw: string): string {
  return raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function buildLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

/** 偏移 → 1 起始行号（二分查找行首表） */
function lineAt(starts: number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (starts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

function headingRanges(text: string): Range[] {
  const starts: number[] = [];
  const re = /^#{1,6}[ \t]+\S/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) starts.push(match.index);
  if (starts.length === 0) return [{ start: 0, end: text.length }];

  const ranges: Range[] = [];
  if (starts[0] > 0) ranges.push({ start: 0, end: starts[0] });
  for (let i = 0; i < starts.length; i++) {
    ranges.push({ start: starts[i], end: i + 1 < starts.length ? starts[i + 1] : text.length });
  }
  return ranges;
}

function paragraphRanges(text: string, start: number, end: number): Range[] {
  const slice = text.slice(start, end);
  const re = /\n[ \t]*\n/g;
  const ranges: Range[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(slice)) !== null) {
    if (match.index > cursor) ranges.push({ start: start + cursor, end: start + match.index });
    cursor = match.index + match[0].length;
  }
  if (cursor < slice.length) ranges.push({ start: start + cursor, end });
  return ranges.filter((range) => text.slice(range.start, range.end).trim().length > 0);
}

/** 超长段落回退切：优先句号 / 换行，切点落在目标区间后半段 */
function hardSplit(text: string, range: Range): Range[] {
  const ranges: Range[] = [];
  let pos = range.start;
  while (pos < range.end) {
    let end = Math.min(pos + CHUNK_MAX_CHARS, range.end);
    if (end < range.end) {
      const minCut = pos + Math.floor(CHUNK_MIN_CHARS / 2);
      const window = text.slice(minCut, end);
      const candidates = ['。', '！', '？', '\n', '. '].map((mark) => window.lastIndexOf(mark));
      const index = Math.max(...candidates);
      if (index >= 0) end = minCut + index + 1;
    }
    if (end <= pos) end = Math.min(pos + CHUNK_MAX_CHARS, range.end);
    ranges.push({ start: pos, end });
    if (end >= range.end) break;
    const next = end - CHUNK_OVERLAP_CHARS;
    pos = next > pos ? next : end;
  }
  return ranges;
}

function packParagraphs(text: string, paragraphs: Range[]): Range[] {
  const ranges: Range[] = [];
  let current: Range | null = null;
  const flush = (): void => {
    if (current) ranges.push(current);
    current = null;
  };
  for (const paragraph of paragraphs) {
    if (paragraph.end - paragraph.start > CHUNK_MAX_CHARS) {
      flush();
      ranges.push(...hardSplit(text, paragraph));
      continue;
    }
    if (!current) {
      current = { ...paragraph };
      continue;
    }
    if (paragraph.end - current.start <= CHUNK_MAX_CHARS) {
      current.end = paragraph.end;
      continue;
    }
    flush();
    current = { ...paragraph };
  }
  flush();
  return ranges;
}

function proseRanges(text: string): Range[] {
  const ranges: Range[] = [];
  for (const section of headingRanges(text)) {
    const paragraphs = paragraphRanges(text, section.start, section.end);
    ranges.push(...packParagraphs(text, paragraphs));
  }
  return ranges;
}

function codeRanges(text: string, lineStarts: number[]): Range[] {
  const totalLines = lineStarts.length;
  const ranges: Range[] = [];
  let startLine = 0;
  while (startLine < totalLines) {
    const endLine = Math.min(startLine + CODE_WINDOW_LINES, totalLines);
    const start = lineStarts[startLine];
    const end = endLine < totalLines ? lineStarts[endLine] : text.length;
    if (end > start) ranges.push({ start, end });
    if (endLine >= totalLines) break;
    const next = endLine - CODE_OVERLAP_LINES;
    startLine = next > startLine ? next : startLine + 1;
  }
  return ranges;
}

export function chunkText(kind: SearchTypeGroup | undefined, raw: string): ChunkDraft[] {
  const text = normalizeNewlines(raw);
  if (!text.trim()) return [];
  const lineStarts = buildLineStarts(text);
  const ranges = kind === 'code' ? codeRanges(text, lineStarts) : proseRanges(text);
  const chunks: ChunkDraft[] = [];
  for (const range of ranges) {
    const slice = text.slice(range.start, range.end);
    if (!slice.trim()) continue;
    chunks.push({
      startOffset: range.start,
      endOffset: range.end,
      startLine: lineAt(lineStarts, range.start),
      endLine: lineAt(lineStarts, range.end > range.start ? range.end - 1 : range.end),
      text: slice,
    });
  }
  return chunks;
}
