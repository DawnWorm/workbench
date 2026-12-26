import fs from 'node:fs';
import path from 'node:path';
import {
  RAG_DEFAULT_BUDGET_CHARS,
  RAG_DEFAULT_MAX_PER_DOC,
  RAG_DEFAULT_TIME_BUDGET_MS,
  RAG_DEFAULT_TOP_K,
  RAG_PLANNER_VERSION,
  contentAvailable,
  type IndexStatus,
  type Note,
  type NoteSummary,
  type RagChunk,
  type RagDegraded,
  type RagDoc,
  type RagRetrieveRequest,
  type RagRetrieveResponse,
  type RagRetrieveStats,
  type RagSource,
  type RagStatus,
  type SearchTypeGroup,
  type Settings,
  stripForkFences,
} from '@workbench/shared';
import { withSearchDefaults } from '../../services/search.settings.js';
import { openIndexDatabase } from '../index/queries.js';
import { chunkText } from './chunker.js';
import { ChunkCache, chunkCacheKey } from './chunk-cache.js';
import { planQuery } from './query-planner.js';
import { readbackFile, type RagFileRow } from './readback.js';
import { coverageOf, normalizeBm25, packBudget, scoreChunk, type PackItem } from './scoring.js';

/** 候选上限（design D1：实测 500 仅覆盖 AND 集合 59%） */
const MAX_CANDIDATES = 2000;
const READBACK_CONCURRENCY = 4;
/** 按类型限流（design D9） */
const MAX_TEXT_CODE_FILES = 60;
const MAX_DOC_FILES = 5;
const MAX_OCR_FILES = 10;
const MAX_NOTES = 500;
const MAX_NOTE_BODY_CHARS = 200_000;
/** 查询本身耗尽预算时，为回读保留的最小时间（毫秒） */
const MIN_READBACK_MS = 1200;

export interface RagScope {
  dirs: string[];
  types: SearchTypeGroup[];
}

export interface RagServiceDeps {
  dbPath: string;
  settings: { get(): Settings };
  indexStatus: () => IndexStatus;
  notes?: { list(): NoteSummary[]; get(id: string): Note };
  /** 测试注入：单请求时间预算 */
  timeBudgetMs?: number;
}

interface CandidateRow extends RagFileRow {
  /** FTS5 bm25（越小越相关） */
  rank: number;
}

/** LIKE 前缀匹配转义（目录名可能含 % / _ / 反斜杠） */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

/**
 * RAG 检索服务（design D11）：自建「FTS 召回 + 回读 + 分块 + 打分 + 预算打包」管线，
 * 不调用 SearchOrchestrator / ContentProvider / NativeNameProvider / WalkNameProvider。
 */
export class RagService {
  private readonly cache = new ChunkCache();

  constructor(private readonly deps: RagServiceDeps) {}

  getStatus(): RagStatus {
    const settings = withSearchDefaults(this.deps.settings.get());
    const index = this.deps.indexStatus();
    return {
      index,
      contentEnabled: Boolean(settings.contentEnabled),
      ocr: {
        available: index.ocr.available,
        pending: index.ocr.pending,
        done: index.ocr.done,
        reason: index.ocr.reason,
      },
      cache: this.cache.stats(),
      plannerVersion: RAG_PLANNER_VERSION,
    };
  }

  async retrieve(req: RagRetrieveRequest, scope: RagScope): Promise<RagRetrieveResponse> {
    const started = Date.now();
    const timeBudgetMs = req.timeBudgetMs ?? this.deps.timeBudgetMs ?? RAG_DEFAULT_TIME_BUDGET_MS;
    const deadline = started + timeBudgetMs;
    const settings = withSearchDefaults(this.deps.settings.get());
    const topK = req.topK ?? RAG_DEFAULT_TOP_K;
    const budgetChars = req.budgetChars ?? RAG_DEFAULT_BUDGET_CHARS;
    const maxPerDoc = req.maxPerDoc ?? RAG_DEFAULT_MAX_PER_DOC;
    const includeNotes = req.includeNotes ?? true;
    const includeOcr = req.includeOcr ?? true;
    const plan = planQuery(req.query, req.keywords);
    const hitsBefore = this.cache.stats().hits;

    const empty = (degraded: RagDegraded | null): RagRetrieveResponse => ({
      query: req.query,
      plan: { keywords: plan.keywords, mode: plan.mode },
      chunks: [],
      docs: [],
      stats: {
        candidates: 0,
        readback: 0,
        chunks: 0,
        chars: 0,
        elapsedMs: Date.now() - started,
        timedOut: false,
        cacheHits: 0,
      },
      degraded,
    });

    const status = this.deps.indexStatus();
    if (!settings.contentEnabled) {
      return empty({ code: 'content_disabled', message: '本机内容检索已关闭' });
    }
    if (!contentAvailable(settings.contentEnabled, status)) {
      return empty({ code: 'index_not_ready', message: `内容索引不可用（${status.state}）` });
    }
    if (scope.types.length === 0) {
      return empty({ code: 'scope_empty', message: '没有可检索的文件类型' });
    }
    if (plan.exprs.length === 0) {
      return empty({ code: 'no_effective_term', message: '查询没有有效词项（中文单字不参与检索）' });
    }
    if (!fs.existsSync(this.deps.dbPath)) {
      return empty({ code: 'index_not_ready', message: '内容索引尚未建立' });
    }

    const db = openIndexDatabase(this.deps.dbPath, true);
    try {
      let rows = this.queryRows(db, plan.andExpr as string, scope, MAX_CANDIDATES);
      let usedFallback = false;
      // 严格 AND 优先；结果不足 topK × 2 时 OR 兜底（design D1）
      if (rows.length < topK * 2 && plan.exprs.length > 1) {
        const fallback = this.queryRows(db, plan.orExpr as string, scope, MAX_CANDIDATES);
        rows = this.mergeRows(rows, fallback);
        usedFallback = true;
      }
      plan.mode = usedFallback ? 'any' : 'all';

      // FTS 查询（大索引冷启动）可能吃掉整个时间预算：至少留出最小回读时间，
      // 避免出现「候选很多但 0 分块 + timed_out」的假空结果。
      // 预算非正（测试哨兵）时不延长，保持超时语义。
      const readDeadline =
        deadline > started ? Math.max(deadline, Date.now() + MIN_READBACK_MS) : deadline;

      // 覆盖度门槛：严格 AND 时要求命中过半子词；OR 兜底（mode=any）时只要求命中任意一个。
      // 否则多概念关键词（如 电子/协议/条款）会把「只含条款」的文档全部滤掉，
      // 与检索页按单关键词能查到的结果不一致。
      const minCoverage = plan.mode === 'any' ? 1 / plan.subterms.length : 0.5;
      const passCoverage = (coverage: number): boolean =>
        plan.subterms.length <= 1 || coverage + 1e-9 >= minCoverage;

      const deduped = this.dedupeByDoc(rows);
      const normalize = normalizeBm25(deduped.map((row) => row.rank));
      const selected = this.selectReadbackRows(deduped, includeOcr);
      const rowByPath = new Map(deduped.map((row) => [row.path, row]));
      const noteSummaries = new Map<string, NoteSummary>();

      const items: PackItem<RagChunk>[] = [];
      let readbackCount = 0;
      let ocrPending = 0;
      let extractFailed = 0;
      let timedOut = false;

      const processRow = async (row: CandidateRow): Promise<void> => {
        if (Date.now() > readDeadline) {
          timedOut = true;
          return;
        }
        const outcome = await readbackFile(db, row, settings.index, includeOcr);
        readbackCount += 1;
        if (outcome.state === 'ocr_pending') {
          ocrPending += 1;
          return;
        }
        if (outcome.state === 'failed') {
          extractFailed += 1;
          return;
        }
        if (outcome.state !== 'indexed' && outcome.state !== 'ocr_done') return;
        if (!outcome.text.trim()) return;

        const key = chunkCacheKey(row.path, row.mtime, row.size);
        let drafts = this.cache.get(key);
        if (!drafts) {
          drafts = chunkText(row.kind, outcome.text);
          this.cache.set(key, drafts);
        }

        const bm25Norm = normalize(row.rank);
        const source: RagSource = outcome.source;
        drafts.forEach((draft, index) => {
          const scored = scoreChunk({
            text: draft.text,
            name: row.name,
            bm25Norm,
            subterms: plan.subterms,
          });
          if (!passCoverage(scored.coverage)) return;
          items.push({
            docKey: row.path,
            score: scored.score,
            chunk: {
              id: `${source}:${row.path}#${index}`,
              source,
              path: row.path,
              name: row.name,
              kind: row.kind,
              startOffset: draft.startOffset,
              endOffset: draft.endOffset,
              startLine: draft.startLine,
              endLine: draft.endLine,
              text: draft.text,
              score: scored.score,
              matchedTerms: scored.matchedTerms,
              citation: `${row.path}#L${draft.startLine}-L${draft.endLine}`,
            },
          });
        });
      };

      let cursor = 0;
      const workers = Array.from({ length: Math.min(READBACK_CONCURRENCY, selected.length) }, async () => {
        for (;;) {
          const index = cursor++;
          if (index >= selected.length) return;
          await processRow(selected[index]);
        }
      });
      await Promise.all(workers);

      // 笔记纳入（design D10）：元数据 list + 正文 get，来源 note
      if (includeNotes && this.deps.notes) {
        const summaries = this.deps.notes.list().slice(0, MAX_NOTES);
        for (const summary of summaries) {
          if (Date.now() > readDeadline) {
            timedOut = true;
            break;
          }
          let note: Note;
          try {
            note = this.deps.notes.get(summary.id);
          } catch {
            continue;
          }
          // 派生（fork）快照不进 RAG 分块（避免命令 / 路径污染检索）
          const body = stripForkFences(note.body ?? '').slice(0, MAX_NOTE_BODY_CHARS);
          if (!body.trim()) continue;
          const bodyCoverage = coverageOf(body.toLowerCase(), plan.subterms);
          if (bodyCoverage === 0) continue;
          if (!passCoverage(bodyCoverage)) continue;
          noteSummaries.set(summary.id, summary);
          const docKey = `note:${summary.id}`;
          chunkText('text', body).forEach((draft, index) => {
            const scored = scoreChunk({
              text: draft.text,
              name: summary.name,
              bm25Norm: 0.5,
              subterms: plan.subterms,
            });
            if (!passCoverage(scored.coverage)) return;
            items.push({
              docKey,
              score: scored.score,
              chunk: {
                id: `${docKey}#${index}`,
                source: 'note',
                noteId: summary.id,
                name: summary.name,
                startOffset: draft.startOffset,
                endOffset: draft.endOffset,
                startLine: draft.startLine,
                endLine: draft.endLine,
                text: draft.text,
                score: scored.score,
                matchedTerms: scored.matchedTerms,
                citation: `note:${summary.id}#L${draft.startLine}-L${draft.endLine}`,
              },
            });
          });
        }
      }

      const packed = packBudget(items, { topK, budgetChars, maxPerDoc });
      const chunks = packed.map((item) => ({ ...item.chunk, score: item.score }));

      const docs = new Map<string, RagDoc>();
      for (const item of packed) {
        const chunk = item.chunk;
        const existing = docs.get(item.docKey);
        if (existing) {
          existing.chunkCount += 1;
          existing.bestScore = Math.max(existing.bestScore, item.score);
          continue;
        }
        if (chunk.noteId) {
          const summary = noteSummaries.get(chunk.noteId);
          docs.set(item.docKey, {
            noteId: chunk.noteId,
            name: chunk.name,
            mtime: summary?.updatedAt,
            chunkCount: 1,
            bestScore: item.score,
          });
        } else {
          const row = chunk.path ? rowByPath.get(chunk.path) : undefined;
          docs.set(item.docKey, {
            path: chunk.path,
            name: chunk.name,
            mtime: row?.mtime,
            size: row?.size,
            chunkCount: 1,
            bestScore: item.score,
          });
        }
      }

      let degraded: RagDegraded | null = null;
      if (timedOut) {
        degraded = { code: 'timed_out', message: '检索超出时间预算，已返回部分结果' };
      } else if (extractFailed > 0) {
        degraded = { code: 'extract_failed', message: `${extractFailed} 个文件抽取失败，已跳过` };
      } else if (ocrPending > 0) {
        degraded = { code: 'ocr_pending', message: `${ocrPending} 个文件等待 OCR，暂不可检索` };
      }

      const stats: RagRetrieveStats = {
        candidates: deduped.length,
        readback: readbackCount,
        chunks: chunks.length,
        chars: chunks.reduce((total, chunk) => total + chunk.text.length, 0),
        elapsedMs: Date.now() - started,
        timedOut,
        cacheHits: this.cache.stats().hits - hitsBefore,
      };

      return {
        query: req.query,
        plan: { keywords: plan.keywords, mode: plan.mode },
        chunks,
        docs: [...docs.values()],
        stats,
        degraded,
      };
    } catch (err) {
      return empty({ code: 'index_not_ready', message: `索引查询失败：${(err as Error).message}` });
    } finally {
      db.close();
    }
  }

  private queryRows(
    db: ReturnType<typeof openIndexDatabase>,
    match: string,
    scope: RagScope,
    limit: number,
  ): CandidateRow[] {
    const params: unknown[] = [match];
    let sql = `SELECT f.id, f.path, f.name, f.kind, f.size, f.mtime, f.state, bm25(files_fts) AS rank
      FROM files_fts JOIN files f ON f.id = files_fts.rowid
      WHERE files_fts MATCH ?`;
    if (scope.types.length > 0) {
      sql += ` AND f.kind IN (${scope.types.map(() => '?').join(',')})`;
      params.push(...scope.types);
    }
    if (scope.dirs.length > 0) {
      const clauses = scope.dirs.map(() => "(f.path = ? OR f.path LIKE ? ESCAPE '\\')");
      sql += ` AND (${clauses.join(' OR ')})`;
      for (const dir of scope.dirs) params.push(dir, `${escapeLike(dir + path.sep)}%`);
    }
    sql += ' ORDER BY rank LIMIT ?';
    params.push(limit);
    return db.prepare(sql).all(...params) as CandidateRow[];
  }

  /** AND 结果与 OR 兜底合并：同一文件保留更优 bm25 */
  private mergeRows(primary: CandidateRow[], fallback: CandidateRow[]): CandidateRow[] {
    const merged = new Map<number, CandidateRow>();
    for (const row of primary) merged.set(row.id, row);
    for (const row of fallback) {
      const existing = merged.get(row.id);
      if (!existing || row.rank < existing.rank) merged.set(row.id, row);
    }
    return [...merged.values()].sort((a, b) => a.rank - b.rank).slice(0, MAX_CANDIDATES);
  }

  /** 文档级去重（design D5）：同名同大小多目录副本只保留最高分 */
  private dedupeByDoc(rows: CandidateRow[]): CandidateRow[] {
    const seen = new Set<string>();
    const deduped: CandidateRow[] = [];
    for (const row of rows) {
      const key = `${row.name}|${row.size}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(row);
    }
    return deduped;
  }

  /** 按类型限流，避免 office/pdf/OCR 拖垮整请求（design D9） */
  private selectReadbackRows(rows: CandidateRow[], includeOcr: boolean): CandidateRow[] {
    const selected: CandidateRow[] = [];
    let textCode = 0;
    let docs = 0;
    let ocr = 0;
    for (const row of rows) {
      const isOcr = row.kind === 'image' || row.state === 'ocr_done' || row.state === 'ocr_pending';
      if (isOcr) {
        if (!includeOcr) continue;
        if (ocr >= MAX_OCR_FILES) continue;
        ocr += 1;
      } else if (row.kind === 'office' || row.kind === 'pdf') {
        if (docs >= MAX_DOC_FILES) continue;
        docs += 1;
      } else {
        if (textCode >= MAX_TEXT_CODE_FILES) continue;
        textCode += 1;
      }
      selected.push(row);
    }
    return selected;
  }
}
