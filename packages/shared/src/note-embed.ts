/**
 * 增强 Markdown 围栏解析：把 `wb-tool` / `wb-pipeline` 围栏正文解析为嵌入声明。
 * 纯函数，无副作用；前后端共用唯一实现（由 web 原 embedParser 迁移下沉）。
 */

export interface EmbedSpec {
  kind: 'tool' | 'pipeline';
  /** 实体 id（与 name 至少一个；两者都有时以 id 为准） */
  id?: string;
  /** 实体名称（按名称精确匹配） */
  name?: string;
  /** 是否在卡片上提供执行入口 */
  executable: boolean;
  /** 是否默认折叠 */
  collapsed: boolean;
  /** 笔记内本地编辑后的 Markdown 内容；存在时优先于实体原始内容展示（不影响原实体） */
  content?: string;
}

/** 围栏内元数据与本地内容的分隔行 */
const CONTENT_DELIMITER = '---';

const KIND_BY_LANGUAGE: Record<string, EmbedSpec['kind']> = {
  'wb-tool': 'tool',
  'wb-pipeline': 'pipeline',
};

/** 正文中扫描到的嵌入围栏块（供服务端引用扫描/改写定位） */
export interface EmbedFenceBlock {
  language: 'wb-tool' | 'wb-pipeline';
  /** 围栏内部原始正文（不含围栏行） */
  raw: string;
  spec: EmbedSpec;
  /** 开围栏所在行号（0 基） */
  startLine: number;
  /** 闭围栏所在行号（0 基，含）；未闭合时为末行 */
  endLine: number;
}

/**
 * 解析嵌入围栏。
 *
 * @param language 围栏语言标识（不含 `language-` 前缀），如 `wb-tool`
 * @param raw 围栏原始正文（键值行，忽略空行与 `#` 注释行）
 * @returns 解析结果；非嵌入语言或 `id` / `name` 均为空时返回 null
 */
export function parseEmbedFence(language: string, raw: string): EmbedSpec | null {
  const kind = KIND_BY_LANGUAGE[language.trim()];
  if (!kind) return null;

  let id = '';
  let name = '';
  let executable = false;
  let collapsed = false;

  const lines = raw.split(/\r?\n/);
  const delim = lines.findIndex((line) => line.trim() === CONTENT_DELIMITER);
  const metaLines = delim >= 0 ? lines.slice(0, delim) : lines;
  // 分隔符后的内容按原始 Markdown 保留（本地自定义正文）
  const content = delim >= 0 ? lines.slice(delim + 1).join('\n').trim() : '';

  for (const line of metaLines) {
    const text = line.trim();
    if (!text || text.startsWith('#')) continue;
    const eq = text.indexOf('=');
    if (eq < 0) continue;
    const key = text.slice(0, eq).trim().toLowerCase();
    const value = text.slice(eq + 1).trim();
    if (key === 'id') id = value;
    else if (key === 'name') name = value;
    else if (key === 'executable') executable = value === 'true';
    else if (key === 'collapsed') collapsed = value === 'true';
  }

  if (!id && !name) return null;
  const spec: EmbedSpec = { kind, id: id || undefined, name: name || undefined, executable, collapsed };
  if (content) spec.content = content;
  return spec;
}

/** 序列化嵌入围栏：自动选择足够长的反引号围栏，避免内容中的代码块提前闭合 */
export function serializeEmbedFence(spec: EmbedSpec, content?: string): string {
  const meta: string[] = [];
  if (spec.id) meta.push(`id=${spec.id}`);
  if (spec.name) meta.push(`name=${spec.name.replace(/\s*\r?\n\s*/g, ' ')}`);
  if (spec.executable) meta.push('executable=true');
  if (spec.collapsed) meta.push('collapsed=true');
  const innerLines = [meta.join('\n')];
  const trimmed = content?.replace(/\r\n/g, '\n').trim();
  if (trimmed) innerLines.push(CONTENT_DELIMITER, trimmed);
  const inner = innerLines.join('\n');
  let maxRun = 0;
  for (const match of inner.matchAll(/`+/g)) maxRun = Math.max(maxRun, match[0].length);
  const fence = '`'.repeat(Math.max(3, maxRun + 1));
  return `${fence}wb-${spec.kind}\n${inner}\n${fence}`;
}

/**
 * 在笔记正文中定位 `language` 围栏（内部原文等于 raw）并替换为新的嵌入围栏。
 * content 为 undefined 时清除本地内容，恢复为引用实体原内容。
 */
export function replaceEmbedFence(
  body: string,
  language: string,
  raw: string,
  content: string | undefined,
): string {
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const open = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)\s*$/.exec(lines[i]);
    if (!open || open[2] !== language) continue;
    const marker = open[1];
    let j = i + 1;
    while (j < lines.length) {
      const close = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(lines[j]);
      if (close && close[1][0] === marker[0] && close[1].length >= marker.length) break;
      j += 1;
    }
    const inner = lines.slice(i + 1, j).join('\n');
    if (inner === raw) {
      const spec = parseEmbedFence(language, raw);
      if (!spec) return body;
      const next = serializeEmbedFence(spec, content).split('\n');
      return [...lines.slice(0, i), ...next, ...lines.slice(j + 1)].join('\n');
    }
    i = j;
  }
  return body;
}

const EMBED_OPEN = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)\s*$/;
const EMBED_CLOSE = /^\s{0,3}(`{3,}|~{3,})\s*$/;

/**
 * 扫描正文中所有 `wb-tool` / `wb-pipeline` 嵌入围栏块。
 * 仅返回 `parseEmbedFence` 解析成功的块（缺 id/name 的围栏忽略）。
 */
export function scanEmbedFences(body: string): EmbedFenceBlock[] {
  const lines = body.split('\n');
  const blocks: EmbedFenceBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const open = EMBED_OPEN.exec(lines[i]);
    if (!open) {
      i += 1;
      continue;
    }
    const marker = open[1];
    const language = open[2];
    let j = i + 1;
    while (j < lines.length) {
      const close = EMBED_CLOSE.exec(lines[j]);
      if (close && close[1][0] === marker[0] && close[1].length >= marker.length) break;
      j += 1;
    }
    const closed = j < lines.length;
    const endLine = closed ? j : Math.max(i, lines.length - 1);
    const raw = lines.slice(i + 1, closed ? j : lines.length).join('\n');
    if (language === 'wb-tool' || language === 'wb-pipeline') {
      const spec = parseEmbedFence(language, raw);
      if (spec) {
        blocks.push({ language: language as 'wb-tool' | 'wb-pipeline', raw, spec, startLine: i, endLine });
      }
    }
    i = closed ? j + 1 : lines.length;
  }
  return blocks;
}
