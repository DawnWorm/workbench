/**
 * 增强 Markdown 围栏解析：把 `wb-tool` / `wb-pipeline` 围栏正文解析为嵌入声明。
 * 纯函数，无副作用；前后端共用唯一实现（由 web 原 embedParser 迁移下沉）。
 *
 * 双态：
 * - 引用态（默认）：`id` / `name` 指向实体，`---` 之后为本地自由 Markdown 覆盖（展示用）；
 * - 派生态（fork）：元数据含 `mode=fork` + `unit`，`---` 之后为结构化快照 JSON（执行走本地快照）。
 */

import type { PipelineSnapshot, ToolSnapshot } from './index';

/** 快照格式版本 */
export const EMBED_SNAPSHOT_VERSION = 1;

/** 笔记内派生的结构化快照（复用依赖转移的 ToolSnapshot / PipelineSnapshot） */
export interface EmbedSnapshot {
  v: number;
  kind: 'tool' | 'pipeline';
  tool?: ToolSnapshot;
  pipeline?: PipelineSnapshot;
}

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
  /** 派生标记：存在即派生态 */
  mode?: 'fork';
  /** 笔记内单元 id（fork 必填；避免同实体多个围栏被合并） */
  unit?: string;
  /** 派生来源实体 id / 名称（仅溯源、回源、提示用） */
  origin?: string;
  originName?: string;
  /** 派生时间戳（毫秒） */
  forkedAt?: number;
  /** 派生的结构化快照 */
  snapshot?: EmbedSnapshot;
  /** `mode=fork` 但快照损坏（不可解析 / 类型不匹配） */
  broken?: boolean;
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

/** 尝试把 `---` 之后的内容解析为结构化快照（校验版本、类型与主体） */
function parseSnapshot(text: string, kind: EmbedSpec['kind']): EmbedSnapshot | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const raw = data as Partial<EmbedSnapshot>;
  if (typeof raw.v !== 'number' || !Number.isFinite(raw.v) || raw.v <= 0) return undefined;
  if (raw.kind !== kind) return undefined;
  if (kind === 'tool') {
    if (!raw.tool || typeof raw.tool !== 'object') return undefined;
    return { v: raw.v, kind, tool: raw.tool };
  }
  if (!raw.pipeline || typeof raw.pipeline !== 'object') return undefined;
  return { v: raw.v, kind, pipeline: raw.pipeline };
}

/**
 * 解析嵌入围栏。
 *
 * @param language 围栏语言标识（不含 `language-` 前缀），如 `wb-tool`
 * @param raw 围栏原始正文（键值行，忽略空行与 `#` 注释行；`---` 后为本地内容/快照）
 * @returns 解析结果；非嵌入语言或 `id` / `name` / `origin` 均为空时返回 null
 */
export function parseEmbedFence(language: string, raw: string): EmbedSpec | null {
  const kind = KIND_BY_LANGUAGE[language.trim()];
  if (!kind) return null;

  let id = '';
  let name = '';
  let executable = false;
  let collapsed = false;
  let mode = '';
  let unit = '';
  let origin = '';
  let originName = '';
  let forkedAt = 0;

  const lines = raw.split(/\r?\n/);
  const delim = lines.findIndex((line) => line.trim() === CONTENT_DELIMITER);
  const metaLines = delim >= 0 ? lines.slice(0, delim) : lines;
  // 分隔符后的内容按原始 Markdown 保留（本地自定义正文）
  const after = delim >= 0 ? lines.slice(delim + 1).join('\n').trim() : '';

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
    else if (key === 'mode') mode = value.toLowerCase();
    else if (key === 'unit') unit = value;
    else if (key === 'origin') origin = value;
    else if (key === 'originname') originName = value;
    else if (key === 'forkedat') {
      const n = Number(value);
      if (Number.isFinite(n) && n > 0) forkedAt = n;
    }
  }

  if (!id && !name && !origin) return null;

  const spec: EmbedSpec = { kind, id: id || undefined, name: name || undefined, executable, collapsed };

  const wantsFork = mode === 'fork';
  if (after) {
    const snapshot = parseSnapshot(after, kind);
    if (snapshot) {
      // 快照可解析 → 派生态（无 mode 时宽松视为 fork）
      spec.mode = 'fork';
      spec.snapshot = snapshot;
    } else if (wantsFork) {
      // mode=fork 但快照损坏：不落 content，交由损坏态兜底
      spec.mode = 'fork';
      spec.broken = true;
    } else {
      spec.content = after;
    }
  } else if (wantsFork) {
    spec.mode = 'fork';
    spec.broken = true;
  } else if (mode) {
    // 未知 mode 值：忽略（按引用态处理）
  }

  if (spec.mode === 'fork') {
    if (unit) spec.unit = unit;
    if (origin) spec.origin = origin;
    if (originName) spec.originName = originName;
    if (forkedAt) spec.forkedAt = forkedAt;
  }
  return spec;
}

/** 名称类元数据的换行折叠，避免破坏键值行结构 */
function oneLine(value: string): string {
  return value.replace(/\s*\r?\n\s*/g, ' ');
}

/** 序列化嵌入围栏：自动选择足够长的反引号围栏，避免内容中的代码块提前闭合 */
export function serializeEmbedFence(spec: EmbedSpec, content?: string): string {
  const fork = spec.mode === 'fork' || Boolean(spec.snapshot) || Boolean(spec.broken);
  const meta: string[] = [];
  if (spec.id) meta.push(`id=${spec.id}`);
  if (spec.name) meta.push(`name=${oneLine(spec.name)}`);
  if (fork) {
    meta.push('mode=fork');
    if (spec.unit) meta.push(`unit=${spec.unit}`);
    if (spec.origin) meta.push(`origin=${spec.origin}`);
    if (spec.originName) meta.push(`originName=${oneLine(spec.originName)}`);
    if (spec.forkedAt) meta.push(`forkedAt=${spec.forkedAt}`);
  }
  if (spec.executable) meta.push('executable=true');
  if (spec.collapsed) meta.push('collapsed=true');

  // 显式 content 参数优先（自由文本覆盖，undefined 表示清除）；未传时写快照（fork）
  const body =
    content !== undefined ? content : spec.snapshot ? JSON.stringify(spec.snapshot, null, 2) : undefined;

  const innerLines = [meta.join('\n')];
  const trimmed = body?.replace(/\r\n/g, '\n').trim();
  if (trimmed) innerLines.push(CONTENT_DELIMITER, trimmed);
  const inner = innerLines.join('\n');
  let maxRun = 0;
  for (const match of inner.matchAll(/`+/g)) maxRun = Math.max(maxRun, match[0].length);
  const fence = '`'.repeat(Math.max(3, maxRun + 1));
  return `${fence}wb-${spec.kind}\n${inner}\n${fence}`;
}

/** 定位正文中内部原文等于 raw 的同语言围栏行区间；找不到返回 null */
function findEmbedFence(
  lines: string[],
  language: string,
  raw: string,
): { startLine: number; endLine: number } | null {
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
    if (inner === raw) return { startLine: i, endLine: j };
    i = j;
  }
  return null;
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
  const spec = parseEmbedFence(language, raw);
  if (!spec) return body;
  const lines = body.split('\n');
  const hit = findEmbedFence(lines, language, raw);
  if (!hit) return body;
  const next = serializeEmbedFence(spec, content).split('\n');
  return [...lines.slice(0, hit.startLine), ...next, ...lines.slice(hit.endLine + 1)].join('\n');
}

/**
 * 损坏 fork 围栏的残片范围：围栏被提前闭合后，原快照正文与闭合围栏会残留在后面。
 * 仅在残片开头明显是 JSON / 快照元信息行时返回原闭合围栏行号；否则返回 null。
 */
function findDamagedForkResidue(lines: string[], from: number): number | null {
  let i = from;
  while (i < lines.length && lines[i].trim() === '') i += 1;
  if (i >= lines.length) return null;
  const first = lines[i];
  if (
    !/^\s*(?:"|\{|\}|\[|\]|id=|name=|mode=|unit=|origin=|originName=|forkedAt=|executable=|collapsed=|---)/.test(
      first,
    )
  ) {
    return null;
  }
  for (let k = i; k < lines.length; k += 1) {
    const t = lines[k].trim();
    if (/^(`{3,}|~{3,})$/.test(t)) return k;
    if (/^#{1,6}\s/.test(t)) return null;
  }
  return null;
}

/**
 * 用完整的目标描述替换嵌入围栏（fork 保存、还原为引用、结构修改等）。
 * 与 `replaceEmbedFence` 的区别：不保留旧围栏的本地内容，而是按 `next` 全量重写。
 * 损坏的 fork 围栏（被插入内容提前闭合）会一并清理残留的快照正文与原闭合围栏。
 */
export function replaceEmbedSpec(body: string, language: string, raw: string, next: EmbedSpec): string {
  const lines = body.split('\n');
  const hit = findEmbedFence(lines, language, raw);
  if (!hit) return body;
  const out = serializeEmbedFence(next).split('\n');
  let endLine = hit.endLine;
  const old = parseEmbedFence(language, raw);
  if (old?.mode === 'fork' && old.broken) {
    const residueEnd = findDamagedForkResidue(lines, hit.endLine + 1);
    if (residueEnd !== null) endLine = residueEnd;
  }
  return [...lines.slice(0, hit.startLine), ...out, ...lines.slice(endLine + 1)].join('\n');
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

/**
 * 去除正文中派生（fork）嵌入围栏（整块含围栏行），用于检索片段与 RAG 分块时排除快照内容。
 * 引用态围栏与普通正文原样保留。
 */
export function stripForkFences(body: string): string {
  const blocks = scanEmbedFences(body).filter((block) => block.spec.mode === 'fork');
  if (blocks.length === 0) return body;
  const lines = body.split('\n');
  const drop = new Array<boolean>(lines.length).fill(false);
  for (const block of blocks) {
    for (let i = block.startLine; i <= block.endLine && i < lines.length; i += 1) drop[i] = true;
  }
  return lines.filter((_, i) => !drop[i]).join('\n');
}
