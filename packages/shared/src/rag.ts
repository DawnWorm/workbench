/**
 * RAG 检索共享契约（workbench-rag）。
 *
 * 设计依据：openspec/changes/workbench-rag/design.md（D1–D17）与 contracts.md §1–§2。
 * 只读：检索接口不写入索引或文件；本文件只放类型与默认参数常量，不含实现。
 */

import type { IndexStatus, SearchTypeGroup } from './search';

/** 分块来源：普通文件 / 工作台笔记 / OCR 文本 */
export type RagSource = 'file' | 'note' | 'ocr';

/** 结构化降级码（200 + degraded，不使用 5xx） */
export type RagDegradedCode =
  | 'index_not_ready'
  | 'content_disabled'
  | 'scope_empty'
  | 'no_effective_term'
  | 'ocr_pending'
  | 'extract_failed'
  | 'timed_out';

/** 默认参数（design D1 / D5 / D9） */
export const RAG_DEFAULT_TOP_K = 8;
export const RAG_DEFAULT_BUDGET_CHARS = 8000;
export const RAG_DEFAULT_MAX_PER_DOC = 3;
/** 默认总时间预算：大索引冷查询可能要 1–2s，留到 4.5s 再判超时 */
export const RAG_DEFAULT_TIME_BUDGET_MS = 4500;
/** 请求级时间预算范围（技能 --timeout 透传） */
export const RAG_MIN_TIME_BUDGET_MS = 1000;
export const RAG_MAX_TIME_BUDGET_MS = 30000;

/** 查询与关键词上限（contracts §1） */
export const RAG_MAX_QUERY_CHARS = 500;
export const RAG_MAX_KEYWORDS = 10;

/** 查询规划器版本（status 返回，便于排查参数变化） */
export const RAG_PLANNER_VERSION = 'v1';

export interface RagRetrieveRequest {
  /** 1–500 字符 */
  query: string;
  /** 技能侧关键词化结果（优先于 query 解析），≤10 项 */
  keywords?: string[];
  /** 1–50，默认 8 */
  topK?: number;
  /** 1000–32000，默认 8000 */
  budgetChars?: number;
  /** 1–5，默认 3 */
  maxPerDoc?: number;
  /** 本次总时间预算（毫秒，1000–30000），缺省用服务端默认 4500 */
  timeBudgetMs?: number;
  /** 绝对路径，默认目录子集 */
  dirs?: string[];
  /** 已启用类型子集 */
  types?: SearchTypeGroup[];
  /** 默认 true */
  includeNotes?: boolean;
  /** 默认 true */
  includeOcr?: boolean;
}

export interface RagChunk {
  /** `<source>:<docKey>#<index>` */
  id: string;
  source: RagSource;
  path?: string;
  noteId?: string;
  name: string;
  kind?: SearchTypeGroup;
  startOffset: number;
  endOffset: number;
  startLine?: number;
  endLine?: number;
  text: string;
  score: number;
  matchedTerms: string[];
  /** `path#L12-L48` / `note:<id>#L3-L9` / `path@120-460` */
  citation: string;
}

export interface RagDoc {
  path?: string;
  noteId?: string;
  name: string;
  mtime?: number;
  size?: number;
  chunkCount: number;
  bestScore: number;
}

export interface RagRetrieveStats {
  /** 文档级去重后的候选数 */
  candidates: number;
  /** 实际回读（抽取 / OCR 读取）的文件数 */
  readback: number;
  /** 返回的分块数 */
  chunks: number;
  /** 返回分块总字符数 */
  chars: number;
  elapsedMs: number;
  timedOut: boolean;
  cacheHits: number;
}

export interface RagDegraded {
  code: RagDegradedCode;
  message: string;
}

export interface RagRetrieveResponse {
  query: string;
  plan: { keywords: string[]; mode: 'any' | 'all' };
  chunks: RagChunk[];
  docs: RagDoc[];
  stats: RagRetrieveStats;
  degraded: RagDegraded | null;
}

export interface RagCacheStats {
  files: number;
  bytes: number;
  hits: number;
  misses: number;
}

/** GET /api/rag/status（contracts §2） */
export interface RagStatus {
  index: IndexStatus;
  contentEnabled: boolean;
  ocr: { available: boolean; pending: number; done: number; reason?: string };
  cache: RagCacheStats;
  plannerVersion: string;
}
