/**
 * 查找功能（工作台内容 + 本机文件统一检索）共享契约。
 *
 * 设计依据：docs/查找功能设计.md §4、§5、§9。
 * 本文件是前后端唯一实现：类型 + 纯函数（分词 / 查询语法 / 清单指纹 / 门禁 / 状态机）。
 * 约束：纯函数、不依赖 DOM / Node 专属 API、不抛错，便于单测与前端复用。
 */

import type { RiskLevel } from './index';

// ============================================================
// 1. 设置（§4.1）
// ============================================================

/** 索引类型组；`image` 与 OCR 开关联动 */
export type SearchTypeGroup = 'text' | 'code' | 'pdf' | 'office' | 'image';

/** 类型组的固定顺序（UI 与指纹都以此为准，避免顺序漂移） */
export const SEARCH_TYPE_GROUPS: readonly SearchTypeGroup[] = ['text', 'code', 'pdf', 'office', 'image'];

export interface SearchIndexConfig {
  /** 启用并建索引的类型组；默认前四项 */
  typeGroups: SearchTypeGroup[];
  /** 扫描件 / 图片文字 OCR；默认 false */
  ocr: boolean;
  /** 追加排除规则（目录名或相对 glob） */
  excludes: string[];
  /** 单个文本/代码文件上限（字节） */
  maxTextBytes: number;
  /** 单个 PDF / Office 文件上限（字节） */
  maxDocBytes: number;
  /** OCR 单份文档最大页数 */
  ocrMaxPages: number;
  /** 索引文件总数上限 */
  maxFiles: number;
}

export interface SearchSettings {
  /** 默认检索目录（绝对路径，去重、去嵌套）；默认 [] */
  defaultDirs: string[];
  /** 本机内容检索总开关；默认 false */
  contentEnabled: boolean;
  /** 周期性扫描（自动增量）；默认 false，关闭时仅手动「立即更新」触发 */
  autoRefresh: boolean;
  /** 手动关联的 Everything CLI（es.exe）绝对路径；仅 Windows 使用，用于自动探测失败时兜底 */
  everythingPath?: string;
  index: SearchIndexConfig;
}

export const DEFAULT_SEARCH_INDEX_CONFIG: Readonly<SearchIndexConfig> = Object.freeze({
  typeGroups: ['text', 'code', 'pdf', 'office'] as SearchTypeGroup[],
  ocr: false,
  excludes: [],
  maxTextBytes: 2 * 1024 * 1024,
  maxDocBytes: 50 * 1024 * 1024,
  ocrMaxPages: 30,
  maxFiles: 200_000,
});

export const DEFAULT_SEARCH_SETTINGS: Readonly<SearchSettings> = Object.freeze({
  defaultDirs: [],
  contentEnabled: false,
  autoRefresh: false,
  index: DEFAULT_SEARCH_INDEX_CONFIG,
});

/** 索引清单的 schema / 分词器版本，参与指纹（任一升级都会触发 stale） */
export const SEARCH_SCHEMA_VERSION = 1;
export const SEARCH_TOKENIZER_VERSION = 1;

/** 高级选项（只收窄，§4.2） */
export interface SearchFilter {
  /** 省略 = 全部默认目录；否则必须为某个默认目录或其子目录 */
  dirs?: string[];
  /** 省略 = 全部已启用类型；否则必须是 index.typeGroups 的子集 */
  types?: SearchTypeGroup[];
  /** 默认 name+content；内容不可用时前端按 name 请求 */
  mode?: 'name' | 'name+content';
}

// ============================================================
// 2. 命中模型（§4.3）
// ============================================================

export interface Snippet {
  text: string;
  /** 片段内命中区间，[start, end) 字符下标 */
  ranges: Array<[number, number]>;
}

export type SearchActionKind =
  | 'open'
  | 'openUrl'
  | 'preview'
  | 'execute'
  | 'reveal'
  | 'openWith'
  | 'copyPath';

export interface WorkbenchHit {
  source: 'workbench';
  entity: 'module' | 'tool' | 'pipeline' | 'note';
  id: string;
  name: string;
  description: string;
  category?: string;
  matchedFields: Array<'name' | 'description' | 'alias' | 'category' | 'content'>;
  snippet?: Snippet;
  score: number;
  actions: SearchActionKind[];
  /** 执行前风险确认用（§6.1 全局规范）；未设置视为低风险 */
  risk?: RiskLevel;
}

export interface AppHit {
  source: 'app';
  appId: string;
  name: string;
  path?: string;
  score: number;
  actions: Array<'open' | 'reveal'>;
}

export interface LocalFileHit {
  source: 'file';
  /** 规范化绝对路径 */
  path: string;
  name: string;
  kind: 'file' | 'dir';
  /** 文件所属类型组；dir 无 */
  group?: SearchTypeGroup;
  size?: number;
  mtime?: number;
  matchedBy: 'name' | 'content' | 'ocr';
  snippet?: Snippet;
  score: number;
  /** dir 无 openWith */
  actions: Array<'open' | 'reveal' | 'openWith'>;
}

export type SearchHit = WorkbenchHit | AppHit | LocalFileHit;

// ============================================================
// 3. 索引状态（§4.4 / §9.1）
// ============================================================

export type IndexState =
  | 'disabled'
  | 'unconfigured'
  | 'not_built'
  | 'building'
  | 'ready'
  | 'stale'
  | 'rebuilding'
  | 'paused'
  | 'failed';

export interface IndexProgress {
  phase: 'scan' | 'extract' | 'write' | 'finalize';
  done: number;
  total: number;
}

export interface OcrStatus {
  available: boolean;
  /** 如 '未检测到中文 OCR 语言包' / '未安装 tesseract' */
  reason?: string;
  /** 内置攻略笔记 id，供 ? 点击跳转 */
  guideNoteId?: string;
  pending: number;
  done: number;
  /** 后台排空是否运行中（D16） */
  running?: boolean;
}

export interface IndexStatus {
  state: IndexState;
  /** 当前是否有可服务索引 */
  serving: boolean;
  servingVersion: 'current' | 'previous' | null;
  progress?: IndexProgress;
  filesTotal?: number;
  filesIndexed: number;
  sizeBytes: number;
  /** 建库时的基准体积，用于墓碑膨胀比（§7.3 Spike 结论） */
  baselineSizeBytes?: number;
  manifestFingerprint: string | null;
  builtAt?: number;
  lastScanAt?: number;
  /** 失败原因（state=failed 时展示） */
  error?: string;
  ocr: OcrStatus;
}

/** 单项能力检测结果（§10.5） */
export interface SearchCapabilityCheck {
  key: string;
  ok: boolean;
  detail?: string;
  /** 缺失时的内置攻略笔记 id（点击跳转） */
  guideNoteId?: string;
}

/** 平台能力检测（§10.5）：PDF 抽取 / 原生文件名 / OCR 环境 */
export interface SearchCapabilities {
  platform: 'mac' | 'win' | 'linux';
  pdf: { available: boolean; reason?: string };
  nativeName: {
    available: boolean;
    backend?: string;
    /** 不可用原因（available=false 时展示） */
    reason?: string;
    /** 缺失时的内置攻略笔记 id（点击跳转） */
    guideNoteId?: string;
  };
  ocr: {
    /** OCR 引擎是否可用 */
    available: boolean;
    reason?: string;
    checks: SearchCapabilityCheck[];
  };
}

// ============================================================
// 4. 分词（§7.3）
// ============================================================

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const WORD_CHAR_RE = /[0-9A-Za-z_]/;

export function isCjkChar(ch: string): boolean {
  return CJK_RE.test(ch);
}

/** CJK 连续段 → 重叠二元组；单字不产生词项 */
export function cjkBigrams(segment: string): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < segment.length; i++) out.push(segment.slice(i, i + 2));
  return out;
}

/**
 * 标识符细分：整词 + snake/kebab/dot 分段 + camelCase 分段。
 * `BiliNote` → `bilinote`、`bili`、`note`；`read_file` → `read_file`、`read`、`file`。
 * 长度 < 2 的片段不产生词项（避免单字母噪声）。
 */
export function identifierParts(word: string): string[] {
  const parts = new Set<string>();
  const lower = word.toLowerCase();
  parts.add(lower);
  for (const seg of lower.split(/[_\-.]/)) {
    if (seg.length >= 2) parts.add(seg);
  }
  const camel = word
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/\s+/)
    .map((x) => x.toLowerCase())
    .filter((x) => x.length >= 2);
  for (const seg of camel) parts.add(seg);
  return [...parts];
}

/** 写入侧分词：CJK bigram + 英文/数字按词与标识符细分，小写 */
export function tokenizeForIndex(text: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (isCjkChar(ch)) {
      let j = i;
      while (j < n && isCjkChar(text[j])) j++;
      tokens.push(...cjkBigrams(text.slice(i, j)));
      i = j;
    } else if (WORD_CHAR_RE.test(ch)) {
      let j = i;
      while (j < n && WORD_CHAR_RE.test(text[j])) j++;
      tokens.push(...identifierParts(text.slice(i, j)));
      i = j;
    } else {
      i++;
    }
  }
  return tokens;
}

/**
 * 查询侧：把一个关键词转成 FTS5 MATCH 表达式。
 * - CJK 连续段 → 一个短语查询（bigram 位置连续且有序，依赖 `detail='full'`）；
 * - 英文/数字 → 词与词段前缀，按 AND 组合。
 * 返回 `null` 表示该词不参与内容检索（中文单字 / 无有效词项）。
 */
export function buildMatchExpr(keyword: string): { expr: string | null; reason?: 'cjk-single-char' | 'no-term' } {
  const terms: string[] = [];
  let sawCjk = false;
  let i = 0;
  const n = keyword.length;
  while (i < n) {
    const ch = keyword[i];
    if (isCjkChar(ch)) {
      sawCjk = true;
      let j = i;
      while (j < n && isCjkChar(keyword[j])) j++;
      const grams = cjkBigrams(keyword.slice(i, j));
      if (grams.length > 0) terms.push(`"${grams.join(' ')}"`);
      i = j;
    } else if (WORD_CHAR_RE.test(ch)) {
      let j = i;
      while (j < n && WORD_CHAR_RE.test(keyword[j])) j++;
      for (const part of identifierParts(keyword.slice(i, j))) terms.push(`${part}*`);
      i = j;
    } else {
      i++;
    }
  }
  if (terms.length === 0) return { expr: null, reason: sawCjk ? 'cjk-single-char' : 'no-term' };
  return { expr: terms.join(' AND ') };
}

/**
 * 精确短语的 FTS 表达式：把整段文本按分词器切成 token 序列，组成一个短语查询。
 * 短语查询不区分原词之间的空格/标点数量，严格字面匹配由回读校验保证（§7.3）。
 */
export function buildPhraseExpr(text: string): string | null {
  const tokens = tokenizeForIndex(text);
  if (tokens.length === 0) return null;
  return `"${tokens.join(' ')}"`;
}

// ============================================================
// 5. 查询语法（§5.1）：空格 = AND，双引号 = 精确短语
// ============================================================

export interface SearchQueryTerm {
  /** 原始文本（已去引号） */
  text: string;
  /** 双引号包裹 = 精确连续子串，不拆词、不触发拼音 */
  phrase: boolean;
}

/**
 * 解析查询串。
 * - 空白分隔多个关键词（AND 语义）；
 * - `"..."` 内整体作为一个原子短语，内部空格/标点不拆分；
 * - 未闭合的引号按「从引号到结尾都是短语」处理（容错，不抛错）。
 */
export function parseSearchQuery(q: string): SearchQueryTerm[] {
  const terms: SearchQueryTerm[] = [];
  let buf = '';
  let phrase = false;
  let inQuote = false;
  const flush = () => {
    const text = buf.trim();
    if (text) terms.push({ text, phrase });
    buf = '';
    phrase = false;
  };
  for (let i = 0; i < q.length; i++) {
    const ch = q[i];
    if (ch === '"') {
      if (inQuote) {
        flush();
        inQuote = false;
      } else {
        flush();
        inQuote = true;
        phrase = true;
      }
      continue;
    }
    if (!inQuote && /\s/.test(ch)) {
      flush();
      continue;
    }
    buf += ch;
  }
  // 未闭合引号：buf 保留为短语
  flush();
  return terms;
}

/** 是否含双引号精确短语（检索日志字段 `quoted`） */
export function hasQuotedPhrase(q: string): boolean {
  return parseSearchQuery(q).some((t) => t.phrase);
}

/**
 * 把解析后的查询词组装成完整的 FTS5 MATCH 表达式（多词 AND）。
 * 短语词走 `buildPhraseExpr`，普通词走 `buildMatchExpr`；被跳过的词（中文单字等）单独返回，供页面提示原因。
 */
export function buildFtsQuery(terms: SearchQueryTerm[]): {
  expr: string | null;
  skipped: Array<{ text: string; reason: 'cjk-single-char' | 'no-term' }>;
} {
  const parts: string[] = [];
  const skipped: Array<{ text: string; reason: 'cjk-single-char' | 'no-term' }> = [];
  for (const term of terms) {
    if (term.phrase) {
      const expr = buildPhraseExpr(term.text);
      if (expr) parts.push(expr);
      else skipped.push({ text: term.text, reason: 'no-term' });
      continue;
    }
    const res = buildMatchExpr(term.text);
    if (res.expr) parts.push(res.expr);
    else skipped.push({ text: term.text, reason: res.reason ?? 'no-term' });
  }
  return { expr: parts.length > 0 ? parts.join(' AND ') : null, skipped };
}

// ============================================================
// 6. 清单指纹（§9.2）
// ============================================================

export interface ManifestInput {
  dirs: string[];
  typeGroups: SearchTypeGroup[];
  excludes: string[];
  ocr: boolean;
  maxTextBytes: number;
  maxDocBytes: number;
  ocrMaxPages: number;
  maxFiles: number;
  tokenizerVersion?: number;
  schemaVersion?: number;
}

/**
 * 规范化清单：排序 + 固定类型组顺序 + 显式字段顺序。
 * 顺序无关（同一清单不同输入顺序得到同一字符串），任一语义字段变化都会改变结果。
 */
export function buildManifestCanonical(input: ManifestInput): string {
  const typeSet = new Set(input.typeGroups);
  const typeGroups = SEARCH_TYPE_GROUPS.filter((g) => typeSet.has(g));
  return JSON.stringify({
    schemaVersion: input.schemaVersion ?? SEARCH_SCHEMA_VERSION,
    tokenizerVersion: input.tokenizerVersion ?? SEARCH_TOKENIZER_VERSION,
    dirs: [...new Set(input.dirs)].sort(),
    typeGroups,
    excludes: [...new Set(input.excludes)].sort(),
    ocr: input.ocr,
    maxTextBytes: input.maxTextBytes,
    maxDocBytes: input.maxDocBytes,
    ocrMaxPages: input.ocrMaxPages,
    maxFiles: input.maxFiles,
  });
}

/** `manifest_fingerprint = sha256(规范化清单)` */
export function manifestFingerprint(input: ManifestInput): string {
  return sha256Hex(buildManifestCanonical(input));
}

// ---- 纯 TS SHA-256（shared 需同时跑在浏览器与 Node，不能依赖 node:crypto） ----

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

/** 同步 SHA-256（十六进制小写）。仅用于清单指纹，不用于安全场景。 */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x1_0000_0000));
  view.setUint32(paddedLen - 4, bitLen >>> 0);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => x.toString(16).padStart(8, '0')).join('');
}

// ============================================================
// 7. 门禁与状态机（§9.1）
// ============================================================

export type IndexEvent =
  | 'enable'
  | 'disable'
  | 'configure'
  | 'unconfigure'
  | 'build'
  | 'buildDone'
  | 'buildFail'
  | 'configChanged'
  | 'rebuild'
  | 'pause'
  | 'resume'
  | 'cancel'
  | 'clear'
  | 'indexError';

const TRANSITIONS: Record<IndexState, Partial<Record<IndexEvent, IndexState>>> = {
  disabled: { enable: 'unconfigured' },
  unconfigured: { configure: 'not_built', disable: 'disabled' },
  not_built: { build: 'building', unconfigure: 'unconfigured', disable: 'disabled', clear: 'not_built' },
  building: {
    buildDone: 'ready',
    buildFail: 'failed',
    pause: 'paused',
    cancel: 'not_built',
    disable: 'disabled',
  },
  ready: {
    configChanged: 'stale',
    rebuild: 'rebuilding',
    clear: 'not_built',
    disable: 'disabled',
    // 索引异常：惰性降级为未建立（状态卡给「建立索引」；错误原因另由 manager 记录）
    indexError: 'not_built',
  },
  stale: {
    rebuild: 'rebuilding',
    clear: 'not_built',
    disable: 'disabled',
    indexError: 'not_built',
  },
  rebuilding: {
    buildDone: 'ready',
    buildFail: 'failed',
    pause: 'paused',
    cancel: 'stale',
    disable: 'disabled',
  },
  paused: { resume: 'rebuilding', disable: 'disabled' },
  failed: { rebuild: 'rebuilding', clear: 'not_built', disable: 'disabled' },
};

/**
 * 状态迁移。返回 `null` 表示该事件在当前状态非法（调用方应忽略并记录）。
 * `hasPreviousIndex` 影响两处：`failed` 上重试是 `building` 还是 `rebuilding`；
 * `paused` 上取消回 `not_built` 还是 `stale`。
 */
export function transitionIndexState(
  from: IndexState,
  event: IndexEvent,
  opts: { hasPreviousIndex?: boolean } = {},
): IndexState | null {
  if (from === 'paused' && event === 'cancel') {
    return opts.hasPreviousIndex ? 'stale' : 'not_built';
  }
  if (from === 'failed' && event === 'build') {
    return opts.hasPreviousIndex ? 'rebuilding' : 'building';
  }
  return TRANSITIONS[from][event] ?? null;
}

/** 是否有可服务索引（§9.1 表格） */
export function indexServing(state: IndexState, hasPreviousIndex = false): boolean {
  if (state === 'ready' || state === 'stale') return true;
  if (state === 'rebuilding' || state === 'paused' || state === 'failed') return hasPreviousIndex;
  return false;
}

/** 服务版本：ready/stale 为 current，重建/暂停/失败且有旧版为 previous */
export function servingVersionOf(
  state: IndexState,
  hasPreviousIndex = false,
): 'current' | 'previous' | null {
  if (state === 'ready' || state === 'stale') return 'current';
  if ((state === 'rebuilding' || state === 'paused' || state === 'failed') && hasPreviousIndex) return 'previous';
  return null;
}

/** 内容检索门禁：服务端与前端共用（§9.1） */
export function contentAvailable(
  contentEnabled: boolean,
  status: Pick<IndexStatus, 'serving'>,
): boolean {
  return contentEnabled && status.serving;
}

/** 墓碑膨胀比（§7.3 Spike 结论：> 1.5 提示重建；无基准时返回 null） */
export function tombstoneRatio(status: Pick<IndexStatus, 'sizeBytes' | 'baselineSizeBytes'>): number | null {
  const base = status.baselineSizeBytes;
  if (!base || base <= 0) return null;
  return status.sizeBytes / base;
}
