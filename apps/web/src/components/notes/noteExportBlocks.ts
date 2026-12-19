import { parseEmbedFence, type EmbedSpec } from '../markdown/embedParser';

export type ExportBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'code'; text: string }
  | { type: 'list'; text: string; ordered: boolean }
  /** 嵌入的工具 / 流水线引用：导出时解析为可读内容，而不是裸 id */
  | { type: 'embed'; spec: EmbedSpec }
  /** 可执行笔记的执行单元（工具 / 流水线）：保留正文可读描述，另补脚本代码 */
  | { type: 'exec-entity'; spec: EmbedSpec };

const WB_EXEC_COMMENT = /^\s*<!--\s*wb-exec\b([\s\S]*?)-->\s*$/;
const WB_ATTR = /([A-Za-z_][\w-]*)=("[^"]*"|\S+)/g;

function parseExecEntity(raw: string): EmbedSpec | null {
  const attrs: Record<string, string> = {};
  for (const match of raw.matchAll(WB_ATTR)) {
    attrs[match[1].toLowerCase()] = match[2].replace(/^"|"$/g, '');
  }
  const entity = attrs.entity;
  if (!entity) return null;
  const sep = entity.indexOf(':');
  if (sep < 0) return null;
  const kind = entity.slice(0, sep).trim();
  const id = entity.slice(sep + 1).trim();
  if ((kind !== 'tool' && kind !== 'pipeline') || !id) return null;
  return { kind, id, name: attrs.name || attrs.label, executable: false, collapsed: false };
}

export type ResolvedExportBlock = Exclude<ExportBlock, { type: 'embed' } | { type: 'exec-entity' }>;

/** 去除行内 Markdown 标记，保留可读文本（导出不追求富文本样式） */
export function stripInline(text: string): string {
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
 * Markdown → 语义块（标题 / 段落 / 代码 / 列表 / 嵌入引用 / 可执行单元）。
 * - wb-exec 注释不导出本身；实体单元（entity=tool/pipeline）在可读块之后
 *   追加 exec-entity 块，导出时解析并补脚本代码。
 * - wb-tool / wb-pipeline 围栏保留为 embed 块，在异步解析阶段替换为实体可读内容。
 */
export function parseMarkdownBlocks(body: string): ExportBlock[] {
  const lines = body.split('\n');
  const blocks: ExportBlock[] = [];
  // 实体执行单元注释：等紧随的可读块输出完后，再补一个 exec-entity 块（导出脚本代码）
  let pendingExec: EmbedSpec | null = null;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const execComment = WB_EXEC_COMMENT.exec(line);
    if (execComment) {
      if (pendingExec) {
        blocks.push({ type: 'exec-entity', spec: pendingExec });
        pendingExec = null;
      }
      const spec = parseExecEntity(execComment[1]);
      if (spec) pendingExec = spec;
      i += 1;
      continue;
    }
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
      const language = (fence[2] || '').trim();
      const spec = language === 'wb-tool' || language === 'wb-pipeline'
        ? parseEmbedFence(language, code)
        : null;
      if (spec) blocks.push({ type: 'embed', spec });
      else if (code.trim()) blocks.push({ type: 'code', text: code });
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
      if (pendingExec) {
        blocks.push({ type: 'exec-entity', spec: pendingExec });
        pendingExec = null;
      }
      i += 1;
      continue;
    }
    const text = stripInline(line);
    if (text) blocks.push({ type: 'paragraph', text });
    i += 1;
  }
  if (pendingExec) blocks.push({ type: 'exec-entity', spec: pendingExec });
  return blocks;
}
