import { pipelineFromSnapshot, toolFromSnapshot, type Note, type PipelineDef, type PipelineScript, type Tool } from '@workbench/shared';
import { gt } from '../../i18n';
import { stripStepMarkers } from '../../pipeline/step-markdown';
import {
  isNotFoundError,
  loadEmbedEntity,
  loadEntityById,
  type EmbedEntity,
} from '../markdown/embedLoader';
import type { EmbedSpec } from '../markdown/embedParser';
import {
  parseMarkdownBlocks,
  stripInline,
  type ExportBlock as Block,
  type ResolvedExportBlock as ResolvedBlock,
} from './noteExportBlocks';

// 兼容既有调用方：继续从 noteExport 暴露纯解析器
export { parseMarkdownBlocks } from './noteExportBlocks';

const BASE = import.meta.env?.VITE_API_BASE ?? '';

function labeled(label: string, value: string): string {
  return `${label}：${value}`;
}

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

/** 工具步骤 / 参数 → 可读块 */
function toolBlocks(tool: Tool): ResolvedBlock[] {
  const blocks: ResolvedBlock[] = [];
  if (tool.type === 'bookmark') {
    if (tool.bookmark?.url) blocks.push({ type: 'paragraph', text: labeled(gt('embed.url'), tool.bookmark.url) });
  } else if (tool.type === 'app') {
    if (tool.app?.appId) blocks.push({ type: 'paragraph', text: labeled(gt('embed.appPath'), tool.app.appId) });
  } else if (tool.type === 'file') {
    if (tool.file?.path) blocks.push({ type: 'paragraph', text: labeled(gt('embed.path'), tool.file.path) });
  } else {
    const steps = tool.command?.start.steps ?? [];
    blocks.push({ type: 'heading', level: 4, text: gt('embed.steps') });
    if (steps.length === 0) {
      blocks.push({ type: 'paragraph', text: gt('embed.noSteps') });
    } else {
      steps.forEach((step, index) => {
        blocks.push({ type: 'list', ordered: true, text: step.name || `${gt('embed.steps')} ${index + 1}` });
        if (step.command?.trim()) blocks.push({ type: 'code', text: step.command });
      });
    }
    const params = tool.command?.params ?? [];
    if (params.length > 0) {
      blocks.push({ type: 'heading', level: 4, text: gt('embed.params') });
      for (const p of params) {
        const label = p.label || p.name;
        blocks.push({ type: 'list', ordered: false, text: `${label} (${p.type})${p.required ? ' *' : ''}` });
      }
    }
  }
  return blocks;
}

/** 流水线脚本 → 可读块；引用工具解析为名称 + 首步命令，不输出裸 id */
async function scriptBlocks(script: PipelineScript): Promise<ResolvedBlock[]> {
  const blocks: ResolvedBlock[] = [];
  if (script.source === 'inline') {
    blocks.push({ type: 'paragraph', text: script.label || gt('embed.typePipeline') });
    const command = script.step?.command?.trim();
    if (command) blocks.push({ type: 'code', text: command });
    return blocks;
  }
  // source === 'tool'：按 id 解析最新工具内容
  blocks.push({ type: 'paragraph', text: labeled(gt('embed.referencedTool'), script.label || '') });
  if (!script.toolId) {
    blocks.push({ type: 'paragraph', text: gt('embed.toolMissing') });
    return blocks;
  }
  try {
    const entity = await loadEntityById('tool', script.toolId);
    const tool = entity.kind === 'tool' ? entity.tool : null;
    const command = tool?.command?.start.steps?.[0]?.command?.trim();
    if (tool) blocks.push({ type: 'paragraph', text: labeled(gt('embed.typeTool'), tool.name) });
    if (command) blocks.push({ type: 'code', text: command });
    else blocks.push({ type: 'paragraph', text: gt('embed.noScripts') });
  } catch (err) {
    blocks.push({
      type: 'paragraph',
      text: isNotFoundError(err) ? gt('embed.toolMissing') : gt('embed.loadFailed'),
    });
  }
  return blocks;
}

async function pipelineBlocks(pipeline: PipelineDef): Promise<ResolvedBlock[]> {
  const blocks: ResolvedBlock[] = [];
  const steps = pipeline.steps ?? [];
  blocks.push({ type: 'heading', level: 4, text: gt('embed.steps') });
  if (steps.length === 0) {
    blocks.push({ type: 'paragraph', text: gt('embed.noSteps') });
    return blocks;
  }
  for (const [index, step] of steps.entries()) {
    blocks.push({
      type: 'list',
      ordered: true,
      text: step.name || `${gt('embed.steps')} ${index + 1}`,
    });
    for (const script of step.scripts ?? []) {
      blocks.push(...await scriptBlocks(script));
    }
  }
  return blocks;
}

/** 嵌入引用 → 可读块；解析失败时给出明确文案，绝不输出裸 id */
/** 嵌入引用 → 可读块（导出 Word / PDF 共用；fork 按快照物化，不请求来源实体）—— 导出以便单测 */
export async function embedBlocks(spec: EmbedSpec): Promise<ResolvedBlock[]> {
  const kindLabel = spec.kind === 'tool' ? gt('embed.typeTool') : gt('embed.typePipeline');
  const displayName = spec.name?.trim() || spec.id || gt('embed.notFound');
  // 派生（fork）本地副本：按快照物化导出（不请求来源实体，来源已删也可导出；标注本地副本）
  if (spec.mode === 'fork') {
    const localLabel = gt('embed.localCopyBadge', { source: spec.originName ?? spec.origin ?? '' });
    const snap = spec.snapshot;
    const brokenHint: ResolvedBlock[] = [
      { type: 'heading', level: 3, text: `${kindLabel} · ${displayName}` },
      { type: 'paragraph', text: localLabel },
      { type: 'paragraph', text: gt('embed.localBroken') },
    ];
    if (spec.broken || !snap || (snap.kind === 'tool' && !snap.tool) || (snap.kind === 'pipeline' && !snap.pipeline)) {
      return brokenHint;
    }
    if (snap.kind === 'tool' && snap.tool) {
      const tool = toolFromSnapshot(snap.tool, { id: spec.unit ?? `fork:${spec.origin ?? displayName}` });
      const blocks: ResolvedBlock[] = [
        { type: 'heading', level: 3, text: `${kindLabel} · ${tool.name}` },
        { type: 'paragraph', text: localLabel },
      ];
      if (tool.description?.trim()) blocks.push({ type: 'paragraph', text: stripInline(tool.description) });
      blocks.push(...toolBlocks(tool));
      return blocks;
    }
    if (snap.kind === 'pipeline' && snap.pipeline) {
      const pipeline = pipelineFromSnapshot(snap.pipeline, {
        id: spec.unit ?? `fork:${spec.origin ?? displayName}`,
      });
      const blocks: ResolvedBlock[] = [
        { type: 'heading', level: 3, text: `${kindLabel} · ${pipeline.name}` },
        { type: 'paragraph', text: localLabel },
      ];
      const readableDescription = stripInline(stripStepMarkers(pipeline.description ?? ''));
      if (readableDescription) blocks.push({ type: 'paragraph', text: readableDescription });
      blocks.push(...(await pipelineBlocks(pipeline)));
      return blocks;
    }
    return brokenHint;
  }
  // 笔记内本地编辑过的内容：按本地内容导出，不读取实体
  if (spec.content?.trim()) {
    return [
      { type: 'heading', level: 3, text: `${kindLabel} · ${displayName}` },
      ...await resolveExportBlocks(parseMarkdownBlocks(spec.content)),
    ];
  }
  let entity: EmbedEntity | null = null;
  try {
    entity = await loadEmbedEntity(spec);
  } catch (err) {
    if (!isNotFoundError(err)) {
      return [
        { type: 'heading', level: 3, text: `${kindLabel} · ${displayName}` },
        { type: 'paragraph', text: gt('embed.loadFailed') },
      ];
    }
  }
  if (!entity) {
    return [
      { type: 'heading', level: 3, text: `${kindLabel} · ${displayName}` },
      { type: 'paragraph', text: gt('embed.notFound') },
    ];
  }

  const name = entity.kind === 'tool' ? entity.tool.name : entity.pipeline.name;
  const description = entity.kind === 'tool' ? entity.tool.description : entity.pipeline.description;
  const blocks: ResolvedBlock[] = [{ type: 'heading', level: 3, text: `${kindLabel} · ${name}` }];
  const readableDescription = stripInline(
    entity.kind === 'pipeline' ? stripStepMarkers(description ?? '') : description ?? '',
  );
  if (readableDescription) blocks.push({ type: 'paragraph', text: readableDescription });
  if (entity.kind === 'tool') blocks.push(...toolBlocks(entity.tool));
  else blocks.push(...await pipelineBlocks(entity.pipeline));
  return blocks;
}

/**
 * 可执行单元的实体（tool / pipeline）→ 仅补脚本代码块。
 * 正文里已有物化的可读描述（标题 / 描述 / 步骤名），这里补对应命令与脚本，避免重复标题描述。
 */
async function execEntityScriptBlocks(spec: EmbedSpec): Promise<ResolvedBlock[]> {
  if (!spec.id) return [];
  try {
    const entity = await loadEntityById(spec.kind, spec.id);
    const blocks: ResolvedBlock[] = [];
    if (entity.kind === 'tool') {
      const steps = (entity.tool.command?.start.steps ?? []).filter((s) => s.command?.trim());
      if (steps.length === 0) return [];
      blocks.push({ type: 'heading', level: 4, text: gt('embed.scripts') });
      for (const step of steps) {
        if (steps.length > 1 && step.name) blocks.push({ type: 'paragraph', text: step.name });
        blocks.push({ type: 'code', text: step.command!.trim() });
      }
      return blocks;
    }
    const pipeline = entity.pipeline;
    let headingAdded = false;
    for (const step of pipeline.steps ?? []) {
      const stepBlocks: ResolvedBlock[] = [];
      for (const script of step.scripts ?? []) {
        stepBlocks.push(...await scriptBlocks(script));
      }
      if (stepBlocks.length === 0) continue;
      if (!headingAdded) {
        blocks.push({ type: 'heading', level: 4, text: gt('embed.scripts') });
        headingAdded = true;
      }
      if (step.name) blocks.push({ type: 'paragraph', text: step.name });
      blocks.push(...stepBlocks);
    }
    return blocks;
  } catch {
    return [];
  }
}

/** 将嵌入引用异步解析为可读内容后再渲染（导出 Word / PDF 共用） */
async function resolveExportBlocks(blocks: Block[]): Promise<ResolvedBlock[]> {
  const resolved: ResolvedBlock[] = [];
  // 多平台变体可能重复同一实体单元，只补一次脚本
  const seenExec = new Set<string>();
  for (const block of blocks) {
    if (block.type === 'embed') {
      resolved.push(...await embedBlocks(block.spec));
    } else if (block.type === 'exec-entity') {
      const key = `${block.spec.kind}:${block.spec.id ?? ''}`;
      if (seenExec.has(key)) continue;
      seenExec.add(key);
      resolved.push(...await execEntityScriptBlocks(block.spec));
    } else {
      resolved.push(block);
    }
  }
  return resolved;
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
  const blocks = await resolveExportBlocks(parseMarkdownBlocks(note.body));
  const children: InstanceType<typeof Paragraph>[] = [];
  // 文章标题：笔记名称，放在描述之前
  const title = note.name?.trim();
  if (title) {
    children.push(new Paragraph({ text: title, heading: HeadingLevel.TITLE }));
  }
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
  const doc = new Document({ title: title || note.name, sections: [{ children }] });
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
  const blocks = await resolveExportBlocks(parseMarkdownBlocks(note.body));
  // 文章标题：笔记名称，放在描述之前
  const title = note.name?.trim();
  const doc = await PDFDocument.create();
  if (title) doc.setTitle(title);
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

  if (title) writeBlock(title, 22, 8);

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
