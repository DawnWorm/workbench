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
}

const MAX_CANDIDATES = 200;
const MAX_READBACK = 40;
const MAX_SNIPPETS = 10;
const TIME_BUDGET_MS = 300;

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
    try {
      rows = this.query(exprs.join(' AND '), ctx);
    } catch (err) {
      this.deps.onQueryError?.(err as Error);
      return { hits: [], reason: '内容索引异常，已降级为仅文件名' };
    }
    if (rows.length === 0) return { hits: [] };

    const limits = this.deps.limits();
    const deadline = Date.now() + TIME_BUDGET_MS;
    const needles = ctx.terms
      .map((term) => term.text.trim().toLowerCase())
      .filter(Boolean);
    const hits: LocalFileHit[] = [];
    let timedOut = false;

    for (const row of rows.slice(0, MAX_READBACK)) {
      if (ctx.signal.aborted) break;
      if (Date.now() > deadline) {
        timedOut = true;
        break;
      }
      const extracted = await extractByKind(row.kind, row.path, limits);
      if (extracted.state !== 'indexed') continue;
      const lower = extracted.text.toLowerCase();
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
        matchedBy: 'content',
        score: 0,
        actions: ['open', 'reveal', 'openWith'],
      };
      if (hits.length < MAX_SNIPPETS) {
        const needle = needles.find((item) => lower.includes(item));
        if (needle) hit.snippet = buildSnippet(extracted.text, lower, needle);
      }
      hits.push(hit);
    }

    return { hits, timedOut };
  }

  private query(match: string, ctx: ContentSearchContext): CandidateRow[] {
    const db = openIndexDatabase(this.deps.dbPath, true);
    try {
      const params: unknown[] = [match];
      let sql = `SELECT f.id, f.path, f.name, f.kind, f.size, f.mtime
        FROM files_fts JOIN files f ON f.id = files_fts.rowid
        WHERE files_fts MATCH ?`;
      if (ctx.types.length > 0) {
        sql += ` AND f.kind IN (${ctx.types.map(() => '?').join(',')})`;
        params.push(...ctx.types);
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
      params.push(MAX_CANDIDATES);
      return db.prepare(sql).all(...params) as CandidateRow[];
    } finally {
      db.close();
    }
  }
}
