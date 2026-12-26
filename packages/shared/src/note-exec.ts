/**
 * 可执行笔记（super-notes-exec）共享类型与解析器。
 *
 * 设计要点（design §6 / contracts §2、§4）：
 * - 执行块以 HTML 注释承载机器标识（`<!-- wb-exec ... -->`），紧随可读 Markdown；
 * - 解析器是前后端共用的唯一实现，纯函数、不抛错、不依赖 DOM / Node 专属 API；
 * - 平台条件独立于既有 `PlatformKey`（win | posix）。
 */

import type { ToolParam } from './index';
import { parseEmbedFence, type EmbedSnapshot } from './note-embed';

// ============================================================
// 执行域类型
// ============================================================

export type ExecPlatform = 'win' | 'mac' | 'linux';
export type ExecConditionType = 'platform';
export type ExecConditionValue = 'any' | ExecPlatform;

export interface ExecCondition {
  type: ExecConditionType;
  value: ExecConditionValue;
}

export type ExecLanguage = 'python' | 'js' | 'java' | 'shell';
export type ExecUnitKind = 'code' | 'tool' | 'pipeline';

/** 支持执行的代码语言（顺序用于编辑器下拉） */
export const EXEC_LANGUAGES: readonly ExecLanguage[] = ['python', 'js', 'java', 'shell'];

export interface NoteExecUnit {
  id: string;
  kind: ExecUnitKind;
  condition: ExecCondition;
  language?: ExecLanguage;
  code?: string;
  entityId?: string;
  entityName?: string;
  /** 单元起始行号（0 基），用于排序与定位 */
  line: number;
  label?: string;
  /** 围栏 unit= 指定的笔记内单元 id（fork 必填；缺省沿用 id / name） */
  unitKey?: string;
  /** 派生快照：存在时执行走本地快照，不再查实体 */
  local?: EmbedSnapshot;
  /** 派生来源实体 id / 名称（溯源与 secret 回源；不参与依赖解析） */
  origin?: string;
  originName?: string;
  /** 来源为裸 `wb-tool` / `wb-pipeline` 嵌入围栏（引用态或派生态；非 wb-exec 注释块） */
  viaFence?: boolean;
}

export interface NoteExecParseResult {
  units: NoteExecUnit[];
  selected: NoteExecUnit[];
  skipped: Array<{ id: string; reason: 'platform-missing' | 'unknown-condition' | 'invalid' }>;
  segments: NoteExecSegment[];
}

export type NoteExecSegment =
  | { type: 'markdown'; text: string }
  | { type: 'unit'; unit: NoteExecUnit; state: 'selected' | 'skipped'; reason?: string };

// ============================================================
// 会话与事件类型
// ============================================================

export type NoteExecUnitStatus =
  | 'pending'
  | 'running'
  | 'done'
  | 'failed'
  | 'skipped'
  | 'cancelled';

export type NoteExecSessionStatus = 'running' | 'done' | 'failed' | 'cancelled';

export interface NoteExecUnitState {
  unitId: string;
  kind: ExecUnitKind;
  label: string;
  language?: ExecLanguage;
  entityId?: string;
  status: NoteExecUnitStatus;
  output: string;
  truncated?: boolean;
  exitCode: number | null;
  error?: string;
  startedAt?: number;
  endedAt?: number;
}

export interface NoteExecSession {
  id: string;
  noteId: string;
  noteName: string;
  mode: 'all' | 'single';
  status: NoteExecSessionStatus;
  onFail: 'abort' | 'continue';
  platform: ExecPlatform;
  startedAt: number;
  endedAt?: number;
  units: NoteExecUnitState[];
  error?: string;
}

export type NoteExecEvent =
  | {
      type: 'unit.start';
      sessionId: string;
      noteId: string;
      unitId: string;
      index: number;
      total: number;
    }
  | { type: 'unit.log'; sessionId: string; noteId: string; unitId: string; chunk: string }
  | {
      type: 'unit.end';
      sessionId: string;
      noteId: string;
      unitId: string;
      status: 'done' | 'failed' | 'skipped' | 'cancelled';
      exitCode?: number | null;
      error?: string;
    }
  | {
      type: 'session.end';
      sessionId: string;
      noteId: string;
      status: 'done' | 'failed' | 'cancelled';
    };

/**
 * 执行参数：统一参数 + 分表参数两种模式。
 * - unified：按参数名应用到所有单元（工具按参数名；流水线按参数名匹配同名的 scriptId.param）；
 * - perUnit：按单元精确赋值（优先级高于 unified）。key 约定：
 *   - 工具单元：`paramName`
 *   - 流水线单元：`scriptId.paramName`
 */
export interface NoteExecArgs {
  unified?: Record<string, string>;
  perUnit?: Record<string, Record<string, string>>;
}

/** 执行前需用户填写的参数（按单元归组） */
export interface NoteExecRequiredParam {
  /** 单元内唯一键：工具=paramName；流水线=scriptId.paramName */
  key: string;
  unitId: string;
  kind: 'tool' | 'pipeline';
  entityId: string;
  /** 单元展示名（工具/流水线名，或可读块标签） */
  unitLabel: string;
  param: ToolParam;
}

export interface NoteExecStartInput {
  /** 指定则单块执行；省略则整篇串行 */
  unitId?: string;
  /**
   * 整篇执行时仅执行选中的单元（当前平台可执行单元 id）；未知/非当前平台 id 静默忽略，
   * 过滤后为空报 `sys:noteExecNoUnits`；省略则执行全部可执行单元（兼容旧调用与 autoRun）。
   */
  unitIds?: string[];
  onFail?: 'abort' | 'continue';
  /** 工具 / 流水线单元的用户参数（统一参数 + 分表参数） */
  args?: NoteExecArgs;
}

// ============================================================
// 执行历史（contracts §2.1）
// ============================================================

export interface NoteExecRunSummary {
  id: string;
  noteId: string;
  noteName: string;
  mode: 'all' | 'single';
  status: NoteExecSessionStatus;
  onFail: 'abort' | 'continue';
  platform: ExecPlatform;
  startedAt: number;
  endedAt?: number;
  unitCount: number;
  failedCount: number;
  error?: string;
}

export interface NoteExecRunDetail extends NoteExecRunSummary {
  units: Array<{
    unitId: string;
    kind: ExecUnitKind;
    label: string;
    language?: ExecLanguage;
    entityId?: string;
    status: NoteExecUnitStatus;
    exitCode?: number | null;
    error?: string;
    output: string;
    truncated: boolean;
    startedAt?: number;
    endedAt?: number;
  }>;
}

// ============================================================
// 解析器
// ============================================================

const COMMENT = /^\s*<!--\s*wb-exec\b([\s\S]*?)-->\s*$/;
const ATTR = /([A-Za-z_][\w-]*)=("[^"]*"|\S+)/g;
const FENCE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;

const LANG_SET = new Set<string>(EXEC_LANGUAGES);
const PLATFORM_VALUES = new Set<string>(['any', 'win', 'mac', 'linux']);

interface Attrs {
  [key: string]: string;
}

function parseAttrs(raw: string): Attrs {
  const attrs: Attrs = {};
  for (const match of raw.matchAll(ATTR)) {
    attrs[match[1].toLowerCase()] = match[2].replace(/^"|"$/g, '');
  }
  return attrs;
}

function fenceStart(line: string): { marker: string; lang: string } | null {
  const m = FENCE.exec(line);
  if (!m) return null;
  return { marker: m[1], lang: m[2].trim() };
}

function isFenceClose(line: string, marker: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith(marker[0])) return false;
  const m = /^(`{3,}|~{3,})\s*$/.exec(trimmed);
  return Boolean(m) && m![1].length >= marker.length && m![1][0] === marker[0];
}

/** 解析 `platform:<value>`；非法返回 undefined */
function parseCondition(raw: string | undefined): ExecConditionValue | undefined {
  if (!raw) return undefined;
  const idx = raw.indexOf(':');
  if (idx < 0) return undefined;
  if (raw.slice(0, idx).trim().toLowerCase() !== 'platform') return undefined;
  const value = raw.slice(idx + 1).trim().toLowerCase();
  return PLATFORM_VALUES.has(value) ? (value as ExecConditionValue) : undefined;
}

/** 解析 `tool:<id>` / `pipeline:<id>` */
function parseEntity(raw: string | undefined): { kind: 'tool' | 'pipeline'; id: string } | undefined {
  if (!raw) return undefined;
  const idx = raw.indexOf(':');
  if (idx < 0) return undefined;
  const kind = raw.slice(0, idx).trim().toLowerCase();
  const id = raw.slice(idx + 1).trim();
  if ((kind !== 'tool' && kind !== 'pipeline') || !id) return undefined;
  return { kind, id };
}

/** 单个平台变体（编辑态需要按平台读取/写回内容） */
export interface NoteExecVariant {
  id: string;
  condition: ExecConditionValue;
  kind: ExecUnitKind;
  language?: ExecLanguage;
  code?: string;
  entityId?: string;
  entityName?: string;
  /**
   * 实体引用方式（仅实体单元有值）：
   * 注释 `entity=<kind>:<id>` → 'id'；裸围栏仅有 name → 'name'；两者都有按 'id'。
   */
  refBy?: 'id' | 'name';
  label?: string;
  line: number;
  startLine: number;
  endLine: number;
  /** 围栏 unit= 指定的笔记内单元 id */
  unitKey?: string;
  /** 派生快照（存在时执行走本地快照） */
  local?: EmbedSnapshot;
  /** 派生来源实体 id / 名称 */
  origin?: string;
  originName?: string;
  /** `mode=fork` 但快照损坏（不产出可执行单元） */
  broken?: boolean;
  /** 来源为裸 `wb-tool` / `wb-pipeline` 嵌入围栏（非 wb-exec 注释块） */
  viaFence?: boolean;
}

export interface NoteExecVariantScan {
  variants: NoteExecVariant[];
  skipped: Array<{ id: string; reason: 'unknown-condition' | 'invalid' }>;
}

/**
 * 扫描正文中的执行块变体（不按平台筛选，供编辑器读取各平台内容）。
 * 纯函数、不抛错；非法注释只进 skipped，不影响其他块。
 */
export function parseNoteExecVariants(body: string): NoteExecVariantScan {
  const lines = body.split('\n');
  const variants: NoteExecVariant[] = [];
  const skipped: NoteExecVariantScan['skipped'] = [];

  let i = 0;
  while (i < lines.length) {
    const comment = COMMENT.exec(lines[i]);
    if (comment) {
      const attrs = parseAttrs(comment[1]);
      const id = (attrs.id ?? '').trim();
      const startLine = i;
      let endLine = i + 1;
      const condition = parseCondition(attrs.condition);
      const lang = attrs.lang?.trim().toLowerCase();
      const entity = parseEntity(attrs.entity);

      if (!id) {
        skipped.push({ id: `#${i + 1}`, reason: 'invalid' });
        i += 1;
        continue;
      }
      if (!condition) {
        skipped.push({ id, reason: 'unknown-condition' });
        i += 1;
        continue;
      }
      if (!entity && !lang) {
        skipped.push({ id, reason: 'invalid' });
        i += 1;
        continue;
      }
      if (lang && !LANG_SET.has(lang)) {
        skipped.push({ id, reason: 'invalid' });
        i += 1;
        continue;
      }

      if (entity) {
        // 实体单元：注释 + 紧随的连续可读块（到空行为止）
        let j = i + 1;
        while (j < lines.length && lines[j].trim() !== '' && !COMMENT.test(lines[j])) j += 1;
        endLine = j;
        variants.push({
          id,
          condition,
          kind: entity.kind,
          entityId: entity.id,
          entityName: attrs.name,
          refBy: 'id',
          label: attrs.label,
          line: startLine,
          startLine,
          endLine,
        });
      } else {
        // 代码单元：注释之后第一个围栏
        let j = i + 1;
        while (j < lines.length && !fenceStart(lines[j])) j += 1;
        let code: string | undefined;
        if (j < lines.length) {
          const fence = fenceStart(lines[j])!;
          const codeLines: string[] = [];
          j += 1;
          while (j < lines.length && !isFenceClose(lines[j], fence.marker)) {
            codeLines.push(lines[j]);
            j += 1;
          }
          if (j < lines.length) j += 1;
          code = codeLines.join('\n');
          endLine = j;
        }
        variants.push({
          id,
          condition,
          kind: 'code',
          language: lang as ExecLanguage,
          code: code ?? '',
          label: attrs.label,
          line: startLine,
          startLine,
          endLine,
        });
      }
      i = endLine;
      continue;
    }

    // 兼容：无注释的 wb-tool / wb-pipeline 围栏 → 通用实体单元（含 fork 快照）
    const fence = fenceStart(lines[i]);
    if (fence) {
      const kind = fence.lang === 'wb-tool' ? 'tool' : fence.lang === 'wb-pipeline' ? 'pipeline' : undefined;
      const startLine = i;
      const bodyLines: string[] = [];
      let j = i + 1;
      while (j < lines.length && !isFenceClose(lines[j], fence.marker)) {
        bodyLines.push(lines[j]);
        j += 1;
      }
      if (j < lines.length) j += 1;
      if (kind) {
        const spec = parseEmbedFence(fence.lang, bodyLines.join('\n'));
        if (spec) {
          // 单元 id 取值顺序：unit（fork 指定）→ id → name；避免同实体多围栏被合并
          const unitKey = spec.unit?.trim() || undefined;
          const id = unitKey || spec.id || spec.name || '';
          const isFork = spec.mode === 'fork';
          const origin = spec.origin || spec.id || '';
          const originName = spec.originName || spec.name || '';
          variants.push({
            id,
            ...(unitKey ? { unitKey } : {}),
            condition: 'any',
            kind,
            entityId: spec.id || spec.name,
            entityName: spec.name,
            refBy: spec.id ? 'id' : 'name',
            ...(isFork && origin ? { origin } : {}),
            ...(isFork && originName ? { originName } : {}),
            ...(spec.snapshot ? { local: spec.snapshot } : {}),
            ...(spec.broken ? { broken: true } : {}),
            viaFence: true,
            line: startLine,
            startLine,
            endLine: j,
          });
        }
      }
      i = j;
      continue;
    }

    i += 1;
  }

  return { variants, skipped };
}

/**
 * 解析正文中的执行单元（按目标平台筛选）。
 *
 * @param body 笔记正文
 * @param platform 目标平台（由调用方传入，便于前后端与服务端测试一致）
 */
export function parseNoteExecUnits(body: string, platform: ExecPlatform): NoteExecParseResult {
  const lines = body.split('\n');
  const scan = parseNoteExecVariants(body);
  const variants = scan.variants;
  const skipped: NoteExecParseResult['skipped'] = [...scan.skipped];

  // 按 id 合并多平台变体（保持首次出现顺序）
  const groups = new Map<string, NoteExecVariant[]>();
  for (const variant of variants) {
    const list = groups.get(variant.id);
    if (list) list.push(variant);
    else groups.set(variant.id, [variant]);
  }

  const ordered = [...groups.values()].sort((a, b) => a[0].line - b[0].line);

  const units: NoteExecUnit[] = [];
  const selected: NoteExecUnit[] = [];
  const chosenByLine = new Map<number, { unit: NoteExecUnit; state: 'selected' | 'skipped'; reason?: string }>();

  for (const group of ordered) {
    const live = group.filter((v) => !v.broken);
    if (live.length === 0) {
      // 整组损坏（fork 快照不可解析）：不产出执行单元，仅记 skipped；对应行仍被消费不进 markdown
      skipped.push({ id: group[0].id, reason: 'invalid' });
      continue;
    }
    const platformHit = live.find((v) => v.condition === platform);
    const anyHit = live.find((v) => v.condition === 'any');
    const chosen = platformHit ?? anyHit ?? live[0];
    const available = Boolean(platformHit ?? anyHit);

    const unit: NoteExecUnit = {
      id: chosen.id,
      kind: chosen.kind,
      condition: { type: 'platform', value: chosen.condition },
      language: chosen.language,
      code: chosen.code,
      entityId: chosen.entityId,
      entityName: chosen.entityName,
      line: chosen.line,
      label: chosen.label,
      ...(chosen.unitKey ? { unitKey: chosen.unitKey } : {}),
      ...(chosen.local ? { local: chosen.local } : {}),
      ...(chosen.origin ? { origin: chosen.origin } : {}),
      ...(chosen.originName ? { originName: chosen.originName } : {}),
      ...(chosen.viaFence ? { viaFence: true } : {}),
    };
    units.push(unit);
    if (available) selected.push(unit);
    else skipped.push({ id: chosen.id, reason: 'platform-missing' });

    chosenByLine.set(chosen.startLine, {
      unit,
      state: available ? 'selected' : 'skipped',
      reason: available ? undefined : 'platform-missing',
    });
  }

  // 分段：所有变体块（含未选中的平台变体）都不进入 markdown 段
  const consumed = new Array<boolean>(lines.length).fill(false);
  for (const variant of variants) {
    for (let k = variant.startLine; k < variant.endLine && k < lines.length; k += 1) consumed[k] = true;
  }

  const segments: NoteExecSegment[] = [];
  let buffer: string[] = [];
  const flush = () => {
    const text = buffer.join('\n').trim();
    if (text) segments.push({ type: 'markdown', text });
    buffer = [];
  };
  for (let k = 0; k < lines.length; k += 1) {
    const hit = chosenByLine.get(k);
    if (hit) {
      flush();
      segments.push({ type: 'unit', unit: hit.unit, state: hit.state, reason: hit.reason });
      continue;
    }
    if (consumed[k]) continue;
    buffer.push(lines[k]);
  }
  flush();

  return { units, selected, skipped, segments };
}

/** 会话内定位键 */
export function execUnitKey(unit: NoteExecUnit): string {
  return `${unit.kind}:${unit.id}`;
}

/** 当前执行平台（win32→win、darwin→mac、其余 linux） */
export function currentExecPlatform(platform?: string): ExecPlatform {
  const globalProcess = (globalThis as { process?: { platform?: string } }).process;
  const value = platform ?? globalProcess?.platform ?? 'linux';
  if (value === 'win32' || value === 'win') return 'win';
  if (value === 'darwin' || value === 'mac') return 'mac';
  return 'linux';
}

// ============================================================
// 插入位置保护（拖拽 / 点击插入工具、流水线、执行块时避免劈开既有块）
// ============================================================

/**
 * 计算安全的插入偏移：
 * - 若提供了选区结束位置（`selectionEnd > offset`），以选区结束处为基准（选中区域后追加）；
 * - 若落点在执行块（`wb-exec` 注释块 / `wb-tool` / `wb-pipeline` 围栏）或普通代码围栏内部，
 *   自动后移到该块结束之后（块后第一行行首），避免插入内容劈开围栏 / 快照 JSON；
 * - 多个块嵌套时取最外层块的结束位置。
 */
export function safeNoteInsertOffset(body: string, offset: number, selectionEnd?: number): number {
  const clamp = (value: number): number => Math.max(0, Math.min(value, body.length));
  let pos = clamp(offset);
  if (selectionEnd !== undefined) {
    const end = clamp(selectionEnd);
    if (end > pos) pos = end;
  }

  const lines = body.split('\n');
  const lineStart: number[] = [];
  let acc = 0;
  for (const line of lines) {
    lineStart.push(acc);
    acc += line.length + 1;
  }
  const blockStart = (line: number): number => lineStart[line] ?? body.length;
  const blockEnd = (endLine: number): number =>
    endLine < lines.length ? (lineStart[endLine] ?? body.length) : body.length;

  const ranges: Array<{ start: number; end: number }> = [];
  const addRange = (startLine: number, endLine: number): void => {
    const start = blockStart(startLine);
    const end = blockEnd(endLine);
    if (end > start) ranges.push({ start, end });
  };

  // 1) 执行块：wb-exec 注释块（含可读正文 / 代码围栏）与裸 wb-tool / wb-pipeline 围栏
  for (const variant of parseNoteExecVariants(body).variants) {
    addRange(variant.startLine, variant.endLine);
  }

  // 2) 普通 Markdown 围栏（任意语言 / 未闭合围栏）：按开闭围栏行配对
  let i = 0;
  while (i < lines.length) {
    const open = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (!open) {
      i += 1;
      continue;
    }
    const marker = open[1];
    let j = i + 1;
    while (j < lines.length) {
      const trimmed = lines[j].trim();
      if (trimmed.startsWith(marker[0])) {
        const close = /^(`{3,}|~{3,})\s*$/.exec(trimmed);
        if (close && close[1][0] === marker[0] && close[1].length >= marker.length) {
          j += 1;
          break;
        }
      }
      j += 1;
    }
    addRange(i, j);
    i = j;
  }

  // 落点在块内部（非块首）→ 后移到块尾；循环处理嵌套
  for (let guard = 0; guard < 8; guard += 1) {
    let moved = -1;
    for (const range of ranges) {
      if (pos > range.start && pos < range.end) moved = Math.max(moved, range.end);
    }
    if (moved < 0 || moved === pos) break;
    pos = moved;
  }
  return pos;
}
