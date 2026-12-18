import type { Note } from '@workbench/shared';

const BASE = import.meta.env?.VITE_API_BASE ?? '';

type Block =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'code'; text: string }
  | { type: 'list'; text: string; ordered: boolean };

function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function safeName(name: string): string {
  return (name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'note').slice(0, 80);
}

/** 去除行内 Markdown 标记，保留可读文本（导出不追求富文本样式） */
function stripInline(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^>\s?/, '')
    .trim();
}

/**
 * Markdown → 语义块（标题 / 段落 / 代码 / 列表）。
 * 跳过 wb-exec 注释（不可见元信息），代码围栏（含 wb-tool / wb-pipeline）作为代码块导出。
 */
export function parseMarkdownBlocks(body: string): Block[] {
  const lines = body.split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*<!--/.test(line)) {
      i += 1;
      continue;
    }
    const fence = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/.exec(line);
    if (fence) {
      const marker = fence[1];
      const codeLines: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const close = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(lines[j]);
        if (close && close[1][0] === marker[0] && close[1].length >= marker.length) break;
        codeLines.push(lines[j]);
        j += 1;
      }
      const code = codeLines.join('\n');
      if (code.trim()) blocks.push({ type: 'code', text: code });
      i = j + 1;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: stripInline(heading[2]) });
      i += 1;
      continue;
    }
    const list = /^\s*([-*+]|\d+\.)\s+(.*)$/.exec(line);
    if (list) {
      blocks.push({ type: 'list', ordered: /\d/.test(list[1]), text: stripInline(list[2]) });
      i += 1;
      continue;
    }
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    const text = stripInline(line);
    if (text) blocks.push({ type: 'paragraph', text });
    i += 1;
  }
  return blocks;
}

/** 可执行超级笔记：直接导出含执行块的 Markdown（可再次导入/执行） */
export function exportNoteMarkdown(note: Note): void {
  downloadBlob(`${safeName(note.name)}.md`, new Blob([note.body], { type: 'text/markdown;charset=utf-8' }));
}

/** 导出 Word（docx）：标题 / 段落 / 代码（等宽）/ 列表 */
export async function exportNoteWord(note: Note): Promise<void> {
  // 动态加载：仅在真正导出 Word 时引入 docx，避免拖慢首屏
  const { Document, HeadingLevel, Packer, Paragraph, TextRun } = await import('docx');
  const headings = [
    HeadingLevel.HEADING_1,
    HeadingLevel.HEADING_2,
    HeadingLevel.HEADING_3,
    HeadingLevel.HEADING_4,
    HeadingLevel.HEADING_5,
    HeadingLevel.HEADING_6,
  ];
  const blocks = parseMarkdownBlocks(note.body);
  const children: InstanceType<typeof Paragraph>[] = [];
  if (note.description?.trim()) {
    children.push(new Paragraph({ children: [new TextRun({ text: note.description, italics: true })] }));
  }
  for (const block of blocks) {
    if (block.type === 'heading') {
      children.push(
        new Paragraph({ text: block.text, heading: headings[Math.min(block.level, 6) - 1] }),
      );
    } else if (block.type === 'code') {
      for (const line of block.text.split('\n')) {
        children.push(
          new Paragraph({
            children: [new TextRun({ text: line || ' ', font: 'Consolas', size: 20 })],
            spacing: { after: 0 },
          }),
        );
      }
    } else if (block.type === 'list') {
      children.push(
        new Paragraph(
          block.ordered
            ? { children: [new TextRun(`1. ${block.text}`)] }
            : { children: [new TextRun(block.text)], bullet: { level: 0 } },
        ),
      );
    } else {
      children.push(new Paragraph({ children: [new TextRun(block.text)] }));
    }
  }
  const doc = new Document({ sections: [{ children }] });
  const blob = await Packer.toBlob(doc);
  downloadBlob(`${safeName(note.name)}.docx`, blob);
}

/** 逐字符换行（中文按字宽精确排布） */
function wrapLines(text: string, font: { widthOfTextAtSize: (t: string, s: number) => number }, size: number, maxWidth: number): string[] {
  const out: string[] = [];
  for (const raw of text.split('\n')) {
    if (raw === '') {
      out.push('');
      continue;
    }
    let line = '';
    for (const ch of raw) {
      const next = line + ch;
      if (line && font.widthOfTextAtSize(next, size) > maxWidth) {
        out.push(line);
        line = ch;
      } else {
        line = next;
      }
    }
    out.push(line);
  }
  return out;
}

async function loadCjkFont(): Promise<ArrayBuffer> {
  const res = await fetch(`${BASE}/api/fonts/cjk`);
  if (!res.ok) throw new Error('sys:pdfFontUnavailable');
  return res.arrayBuffer();
}

/** 导出 PDF（pdf-lib + 内嵌本机中文字体；直接下载 .pdf） */
export async function exportNotePdf(note: Note): Promise<void> {
  // 动态加载：仅在真正导出 PDF 时引入 pdf-lib / fontkit
  const { PDFDocument, rgb } = await import('pdf-lib');
  const fontkit = (await import('@pdf-lib/fontkit')).default;
  const blocks = parseMarkdownBlocks(note.body);
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(await loadCjkFont(), { subset: false });

  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const margin = 50;
  const maxWidth = pageWidth - margin * 2;

  let page = doc.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;
  const ensure = (needed: number) => {
    if (y - needed < margin) {
      page = doc.addPage([pageWidth, pageHeight]);
      y = pageHeight - margin;
    }
  };

  const writeBlock = (text: string, size: number, gapAfter: number) => {
    const lineHeight = size * 1.5;
    for (const line of wrapLines(text, font, size, maxWidth)) {
      ensure(lineHeight);
      if (line) {
        page.drawText(line, { x: margin, y: y - size, size, font, color: rgb(0.1, 0.1, 0.1) });
      }
      y -= lineHeight;
    }
    y -= gapAfter;
  };

  if (note.description?.trim()) writeBlock(note.description, 11, 6);

  for (const block of blocks) {
    if (block.type === 'heading') {
      const size = block.level <= 1 ? 20 : block.level === 2 ? 17 : 14;
      writeBlock(block.text, size, 6);
    } else if (block.type === 'code') {
      writeBlock(block.text, 10, 8);
    } else if (block.type === 'list') {
      writeBlock(`${block.ordered ? '1.' : '•'} ${block.text}`, 12, 2);
    } else {
      writeBlock(block.text, 12, 6);
    }
  }

  const bytes = await doc.save();
  // 复制到独立 ArrayBuffer，满足 BlobPart 的 ArrayBuffer 约束
  const part = new Uint8Array(bytes);
  downloadBlob(`${safeName(note.name)}.pdf`, new Blob([part], { type: 'application/pdf' }));
}
