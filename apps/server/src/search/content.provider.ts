import path from 'node:path';
import {
  buildMatchExpr,
  buildPhraseExpr,
  type LocalFileHit,
  type SearchIndexConfig,
  type SearchQueryTerm,
  type SearchTypeGroup,
} from '@workbench/shared';
import { buildSnippet } from '../services/note.search.service.js';
import { extractByKind } from './extract/index.js';
import { openIndexDatabase } from './index/queries.js';

export interface ContentSearchContext {
  terms: SearchQueryTerm[];
  dirs: string[];
  types: SearchTypeGroup[];
  /** 扩展名收窄（小写、不含点）；空数组 = 不按后缀过滤 */
  exts?: string[];
  /** 期望文件结果上限，用于缩放候选数与回读数 */
  limit?: number;
  signal: AbortSignal;
}

export interface ContentSearchResult {
  hits: LocalFileHit[];
  timedOut?: boolean;
  reason?: string;
}

/** LIKE 前缀匹配转义（目录名可能含 % / _ / 反斜杠） */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

interface CandidateRow {
  id: number;
  path: string;
  name: string;
  kind: SearchTypeGroup;
  size: number;
  mtime: number;
  /** 文件索引状态：ocr_done 表示正文来自 OCR，无需再抽取 */
  state: string;
}

const MAX_SNIPPETS = 10;
/** 候选与回读配额随「本次结果上限」缩放：默认 30 时保持旧行为（200 候选 / 40 回读 / 300ms） */
const CANDIDATES_PER_RESULT = 10;
const MIN_CANDIDATES = 200;
const MAX_CANDIDATES = 1000;
const READBACK_PER_RESULT = 2;
const MIN_READBACK = 40;
const MAX_READBACK = 120;
const BASE_BUDGET_MS = 300;
const BUDGET_PER_READBACK_MS = 10;
const MAX_BUDGET_MS = 1500;

/** 按结果上限计算候选数 / 回读数 / 时间预算（深翻时多看结果、可接受变慢） */
function quotaOf(limit: number | undefined): { candidates: number; readback: number; budgetMs: number } {
  const want = Math.min(Math.max(limit ?? 30, 1), 300);
  // 默认档（30）保持旧配额；只有翻页放大时才加码
  if (want <= 30) return { candidates: MIN_CANDIDATES, readback: MIN_READBACK, budgetMs: BASE_BUDGET_MS };
  const candidates = Math.min(want * CANDIDATES_PER_RESULT, MAX_CANDIDATES);
  const readback = Math.min(want * READBACK_PER_RESULT, MAX_READBACK);
  const budgetMs = Math.min(
    BASE_BUDGET_MS + (readback - MIN_READBACK) * BUDGET_PER_READBACK_MS,
    MAX_BUDGET_MS,
  );
  return { candidates, readback, budgetMs };
}

/**
 * 内容 Provider（§7.3）：FTS5 短语查询 → 候选回读校验 → 片段生成。
 * 查询异常时上报给 IndexManager 做惰性降级，本次按仅文件名兜底。
 */
export class ContentProvider {
  constructor(
    private readonly deps: {
      dbPath: string;
      limits: () => SearchIndexConfig;
      onQueryError?: (err: Error) => void;
    },
  ) {}

  async search(ctx: ContentSearchContext): Promise<ContentSearchResult> {
    const exprs: string[] = [];
    let skippedCjk = false;
    for (const term of ctx.terms) {
      if (term.phrase) {
        const expr = buildPhraseExpr(term.text);
        if (!expr) {
          skippedCjk = true;
          continue;
        }
        exprs.push(expr);
      } else {
        const { expr, reason } = buildMatchExpr(term.text);
        if (!expr) {
          if (reason === 'cjk-single-char') skippedCjk = true;
          continue;
        }
        exprs.push(expr);
      }
    }
    if (exprs.length === 0) {
      return { hits: [], reason: skippedCjk ? '中文单字不参与内容检索' : undefined };
    }

    let rows: CandidateRow[];
    const quota = quotaOf(ctx.limit);
    try {
      rows = this.query(exprs.join(' AND '), ctx, quota.candidates);
    } catch (err) {
      this.deps.onQueryError?.(err as Error);
      return { hits: [], reason: '内容索引异常，已降级为仅文件名' };
    }
    if (rows.length === 0) return { hits: [] };

    const limits = this.deps.limits();
    const deadline = Date.now() + quota.budgetMs;
    const needles = ctx.terms
      .map((term) => term.text.trim().toLowerCase())
      .filter(Boolean);
    const hits: LocalFileHit[] = [];
    let timedOut = false;

    // OCR 文本回读：图片与扫描件没有文本层，命中来自 ocr_texts（D19）。
    // 与主查询共用同一只读连接，避免逐条开关库。
    const ocrDb = openIndexDatabase(this.deps.dbPath, true);
    const ocrStmt = ocrDb.prepare('SELECT text FROM ocr_texts WHERE file_id = ?');
    const readOcr = (id: number): string | undefined => {
      const row = ocrStmt.get(id) as { text: string } | undefined;
      return row?.text?.trim() ? row.text : undefined;
    };

    try {
      for (const row of rows.slice(0, quota.readback)) {
        if (ctx.signal.aborted) break;
        if (Date.now() > deadline) {
          timedOut = true;
          break;
        }

        // 优先用文本抽取回读；图片 / 扫描件没有文本层，退回 OCR 识别结果
        let text = '';
        let matchedBy: 'content' | 'ocr' = 'content';
        if (row.state === 'ocr_done' || row.kind === 'image') {
          const ocr = readOcr(row.id);
          if (!ocr) continue;
          text = ocr;
          matchedBy = 'ocr';
        } else {
          const extracted = await extractByKind(row.kind, row.path, limits);
          if (extracted.state === 'indexed') {
            text = extracted.text;
          } else {
            const ocr = readOcr(row.id);
            if (!ocr) continue;
            text = ocr;
            matchedBy = 'ocr';
          }
        }

        const lower = text.toLowerCase();
        // 回读字面校验：短语查询会因单字被丢弃产生相邻误命中，必须保留（§7.3）
        if (!needles.every((needle) => lower.includes(needle))) continue;

        const hit: LocalFileHit = {
          source: 'file',
          path: row.path,
          name: row.name,
          kind: 'file',
          group: row.kind,
          size: row.size,
          mtime: row.mtime,
          matchedBy,
          score: 0,
          actions: ['open', 'reveal', 'openWith'],
        };
        if (hits.length < MAX_SNIPPETS) {
          const needle = needles.find((item) => lower.includes(item));
          if (needle) hit.snippet = buildSnippet(text, lower, needle);
        }
        hits.push(hit);
      }
    } finally {
      ocrDb.close();
    }

    return { hits, timedOut };
  }

  private query(match: string, ctx: ContentSearchContext, candidates: number): CandidateRow[] {
    const db = openIndexDatabase(this.deps.dbPath, true);
    try {
      const params: unknown[] = [match];
      let sql = `SELECT f.id, f.path, f.name, f.kind, f.size, f.mtime, f.state
        FROM files_fts JOIN files f ON f.id = files_fts.rowid
        WHERE files_fts MATCH ?`;
      if (ctx.types.length > 0) {
        sql += ` AND f.kind IN (${ctx.types.map(() => '?').join(',')})`;
        params.push(...ctx.types);
      }
      // 扩展名收窄：直接下推到 SQL，避免候选被非目标后缀占满
      if (ctx.exts && ctx.exts.length > 0) {
        sql += ` AND f.ext IN (${ctx.exts.map(() => '?').join(',')})`;
        params.push(...ctx.exts);
      }
      if (ctx.dirs.length > 0) {
        const clauses = ctx.dirs.map(() => "(f.path = ? OR f.path LIKE ? ESCAPE '\\')");
        sql += ` AND (${clauses.join(' OR ')})`;
        for (const dir of ctx.dirs) {
          // 注意：分隔符必须一起转义。Windows 下 `${escapeLike(dir)}\\${'%'}` 会变成 `\%`，
          // 在 ESCAPE '\' 语义里是「字面百分号」，导致所有目录条件恒不命中（内容检索直接空结果）。
          params.push(dir, `${escapeLike(dir + path.sep)}%`);
        }
      }
      sql += ' ORDER BY bm25(files_fts), f.mtime DESC LIMIT ?';
      params.push(candidates);
      return db.prepare(sql).all(...params) as CandidateRow[];
    } finally {
      db.close();
    }
  }
}
