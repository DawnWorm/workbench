/**
 * 笔记「超级模式」的块级编辑纯函数：
 * - 切块（围栏感知、缩进续行合并、引用式定义行抽取）
 * - 块替换（按偏移量拼接，其余字节不动）
 * - 点击位置 → 渲染文本偏移 → 源码偏移的近似映射（误差可接受）
 */

export type NoteBlockKind = 'text' | 'table' | 'fence';

export interface NoteBlock {
  /** 源码起始偏移（含） */
  start: number;
  /** 源码结束偏移（不含，且不含块末换行） */
  end: number;
  /** 块源码文本（不含首尾空行） */
  text: string;
  kind: NoteBlockKind;
}

export interface NoteBlockDoc {
  blocks: NoteBlock[];
  /** 全篇引用式链接 / 图片 / 脚注定义行（渲染单块时隐式前置，保证引用可解析） */
  definitions: string[];
}

const FENCE = /^(\s{0,3})(`{3,}|~{3,})(.*)$/;
const LINK_DEF = /^\s{0,3}\[(?!\^)[^\]]+\]:\s*\S/;
const FOOTNOTE_DEF = /^\s{0,3}\[\^[^\]]+\]:\s*/;

function fenceOf(line: string): { marker: string } | null {
  const m = FENCE.exec(line);
  if (!m) return null;
  return { marker: m[2] };
}

function isClosingFence(line: string, marker: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith(marker[0])) return false;
  const m = /^(`{3,}|~{3,})\s*$/.exec(trimmed);
  return Boolean(m) && m![1].length >= marker.length && m![1][0] === marker[0];
}

function isBlank(line: string): boolean {
  return line.trim().length === 0;
}

function isTableStart(lines: string[], index: number): boolean {
  if (!/^\s*\|/.test(lines[index] ?? '')) return false;
  const next = lines[index + 1] ?? '';
  return /^\s*\|?[\s:|-]+\|?\s*$/.test(next) && next.includes('-');
}

/** 把正文切成块；围栏内部空行不切块，缩进续行并入同一块 */
export function splitBlocks(md: string): NoteBlockDoc {
  const lines = md.split('\n');
  const offsets: number[] = [];
  let acc = 0;
  for (const line of lines) {
    offsets.push(acc);
    acc += line.length + 1;
  }

  const blocks: NoteBlock[] = [];
  const definitions: string[] = [];

  const push = (from: number, to: number, kind: NoteBlockKind) => {
    const start = offsets[from];
    const end = to < lines.length ? offsets[to] - 1 : md.length;
    const safeEnd = Math.max(start, end);
    const text = md.slice(start, safeEnd);
    blocks.push({ start, end: safeEnd, text, kind });
    if (kind === 'fence') return;
    for (const line of text.split('\n')) {
      if (LINK_DEF.test(line) || FOOTNOTE_DEF.test(line)) definitions.push(line.trim());
    }
  };

  let i = 0;
  while (i < lines.length) {
    if (isBlank(lines[i])) {
      i += 1;
      continue;
    }
    const from = i;
    const fence = fenceOf(lines[i]);
    if (fence) {
      i += 1;
      while (i < lines.length) {
        const closed = isClosingFence(lines[i], fence.marker);
        i += 1;
        if (closed) break;
      }
      push(from, i, 'fence');
      continue;
    }
    const kind: NoteBlockKind = isTableStart(lines, i) ? 'table' : 'text';
    i += 1;
    while (i < lines.length) {
      if (isBlank(lines[i])) {
        let next = i + 1;
        while (next < lines.length && isBlank(lines[next])) next += 1;
        // 松散列表 / 多段落列表项：空行后的缩进续行仍属同一块
        const continuation =
          next < lines.length && /^(?: {2,}|\t)/.test(lines[next]) && !fenceOf(lines[next]);
        if (continuation) {
          i = next;
          continue;
        }
        break;
      }
      if (fenceOf(lines[i])) break;
      i += 1;
    }
    push(from, i, kind);
  }

  return { blocks, definitions };
}

/** 用新文本替换某块（只改该块字节，其余原样保留） */
export function replaceBlock(md: string, block: NoteBlock, next: string): string {
  return md.slice(0, block.start) + next + md.slice(block.end);
}

/** 渲染单块时隐式前置全篇定义行，保证引用式链接 / 图片 / 脚注可解析 */
export function withDefinitions(text: string, definitions: string[]): string {
  return definitions.length === 0 ? text : `${definitions.join('\n')}\n\n${text}`;
}

/** 去掉行级与行内 Markdown 标记，得到渲染后的可见文本（近似） */
export function stripMarkdownMarkers(line: string): string {
  if (/^\s*(`{3,}|~{3,})/.test(line)) return '';
  let text = line;
  text = text.replace(/^\s{0,3}(?:>\s?)+/, '');
  text = text.replace(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/, '');
  text = text.replace(/^\s{0,3}\[[ xX]\]\s+/, '');
  text = text.replace(/^\s{0,3}#{1,6}\s+/, '');
  if (/^\s*\|?[\s:|-]+\|?\s*$/.test(text) && text.includes('-')) return '';
  text = text.replace(/\|/g, ' ');
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  text = text.replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1');
  text = text.replace(/`+/g, '');
  text = text.replace(/(\*\*|__|\*|_|~~)/g, '');
  text = text.replace(/<[^>]+>/g, '');
  return text.trim();
}

/**
 * 渲染文本偏移 → 块内源码偏移。
 * 按行去标记后逐行累加定位，行内按比例折算；误差只可能落在同一行内。
 */
export function renderedOffsetToSource(blockText: string, renderedOffset: number): number {
  const lines = blockText.split('\n');
  let acc = 0;
  let lineStart = 0;
  for (const line of lines) {
    const visible = stripMarkdownMarkers(line);
    const len = visible.length;
    if (renderedOffset < acc + len) {
      const ratio = len === 0 ? 0 : (renderedOffset - acc) / len;
      const col = Math.min(line.length, Math.max(0, Math.round(ratio * line.length)));
      return lineStart + col;
    }
    acc += len;
    lineStart += line.length + 1;
  }
  return blockText.length;
}
