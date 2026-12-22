import type Database from 'better-sqlite3';
import { tokenizeForIndex } from '@workbench/shared';
import { META_KEYS, openIndexDatabase, setMeta } from '../index/queries.js';
import type { OcrEngine } from './types.js';

type Db = Database.Database;

export interface OcrRunResult {
  /** 成功识别并写入索引 */
  processed: number;
  failed: number;
  /** 本轮结束后剩余待识别数 */
  pending: number;
}

export interface OcrDrainOptions {
  /** 单批处理数量 */
  batchSize?: number;
  /** 单次运行时间预算（毫秒） */
  budgetMs?: number;
  /** 返回 true 时在当前批次结束后退出 */
  shouldStop?: () => boolean;
  /** 每批结束后回调（供上层刷新状态与进度） */
  onBatch?: (progress: OcrRunResult) => void;
  /** 并发度（默认取构造参数，范围 1–8） */
  concurrency?: number;
}

export interface OcrDrainResult extends OcrRunResult {
  /** 是否因 shouldStop 或时间预算提前结束 */
  stopped: boolean;
}

const DEFAULT_LIMIT = 20;
const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_BUDGET_MS = 60_000;
/** 并发识别默认 4，范围 1–8（D20） */
export const DEFAULT_OCR_CONCURRENCY = 4;
export const MIN_OCR_CONCURRENCY = 1;
export const MAX_OCR_CONCURRENCY = 8;

/** 并发度归一：非法值回退默认，越界夹到 1–8 */
export function clampOcrConcurrency(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_OCR_CONCURRENCY;
  return Math.min(MAX_OCR_CONCURRENCY, Math.max(MIN_OCR_CONCURRENCY, Math.floor(value)));
}

interface OcrRow {
  id: number;
  path: string;
}

interface OcrStatements {
  setState: Database.Statement;
  upsertOcr: Database.Statement;
  delFts: Database.Statement;
  insFts: Database.Statement;
}

/**
 * OCR 队列（§10.4）：消费 `files.state='ocr_pending'`，按 mtime 倒序。
 * 结果写入 ocr_texts 并分词写入 files_fts，状态转 ocr_done；
 * `no_text`（未识别到文字）与 `failed`（异常）都只影响当前文件，不中断批次。
 */
export class OcrQueue {
  constructor(
    private readonly deps: {
      dbPath: string;
      engine: OcrEngine;
      maxPages: () => number;
      limit?: number;
      /** 并发识别度（默认 4，范围 1–8；D20） */
      concurrency?: number;
    },
  ) {}

  private prepare(db: Db): OcrStatements {
    return {
      setState: db.prepare('UPDATE files SET state = ?, error = ?, ocr_done_pages = ? WHERE id = ?'),
      upsertOcr: db.prepare(
        'INSERT OR REPLACE INTO ocr_texts(file_id, text, pages_done, created_at) VALUES(?, ?, ?, ?)',
      ),
      delFts: db.prepare('DELETE FROM files_fts WHERE rowid = ?'),
      insFts: db.prepare('INSERT INTO files_fts(rowid, body) VALUES(?, ?)'),
    };
  }

  /** 单文件识别：空文本 → no_text；异常 → failed；均不抛出 */
  private async processRow(
    statements: OcrStatements,
    row: OcrRow,
  ): Promise<{ processed: number; failed: number }> {
    try {
      const pages = await this.deps.engine.recognize(row.path, { maxPages: this.deps.maxPages() });
      const text = pages.map((p) => p.text).join('\n').trim();
      if (!text) {
        statements.setState.run('no_text', 'OCR 未识别到文字', pages.length, row.id);
        return { processed: 0, failed: 1 };
      }
      statements.upsertOcr.run(row.id, text, pages.length, Date.now());
      const words = tokenizeForIndex(text);
      statements.delFts.run(row.id);
      if (words.length > 0) statements.insFts.run(row.id, words.join(' '));
      statements.setState.run('ocr_done', null, pages.length, row.id);
      return { processed: 1, failed: 0 };
    } catch (err) {
      statements.setState.run('failed', `OCR 失败：${(err as Error).message}`, 0, row.id);
      return { processed: 0, failed: 1 };
    }
  }

  private selectBatch(db: Db, limit: number): OcrRow[] {
    return db
      .prepare("SELECT id, path FROM files WHERE state = 'ocr_pending' ORDER BY mtime DESC LIMIT ?")
      .all(limit) as OcrRow[];
  }

  private countPending(db: Db): number {
    return (db.prepare("SELECT COUNT(*) AS n FROM files WHERE state = 'ocr_pending'").get() as { n: number }).n;
  }

  /** 单轮限流（保留既有语义）：只处理一批 */
  async runOnce(): Promise<OcrRunResult> {
    if (!this.deps.engine.available) return { processed: 0, failed: 0, pending: 0 };

    const db = openIndexDatabase(this.deps.dbPath);
    try {
      const statements = this.prepare(db);
      const rows = this.selectBatch(db, this.deps.limit ?? DEFAULT_LIMIT);
      let processed = 0;
      let failed = 0;
      for (const row of rows) {
        const outcome = await this.processRow(statements, row);
        processed += outcome.processed;
        failed += outcome.failed;
      }
      this.finish(db);
      return { processed, failed, pending: this.countPending(db) };
    } finally {
      db.close();
    }
  }

  /**
   * 后台分批排空：单连接循环取批次，每批 checkpoint 后 `setImmediate` 让出事件循环；
   * 每批前检查 shouldStop 与时间预算（D14）。
   *
   * 并发（D20/D21）：批次内按 `concurrency` 个 worker 共享游标取行，`recognize` 的 await
   * 段并行；所有 DB 写由主线程同步执行（better-sqlite3 同步 API），天然串行。
   * 取消只阻止取新行，`Promise.all` 等待在途识别结束后退出。
   */
  async drain(options: OcrDrainOptions = {}): Promise<OcrDrainResult> {
    const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
    const shouldStop = options.shouldStop ?? (() => false);
    const concurrency = clampOcrConcurrency(options.concurrency ?? this.deps.concurrency);
    if (!this.deps.engine.available) return { processed: 0, failed: 0, pending: 0, stopped: false };

    const db = openIndexDatabase(this.deps.dbPath);
    const deadline = Date.now() + budgetMs;
    let processed = 0;
    let failed = 0;
    let stopped = false;
    try {
      const statements = this.prepare(db);
      /** 批次内 worker pool：共享游标，取空 / 需停止即退出；在途任务由调用方等待 */
      const runBatch = async (rows: OcrRow[]): Promise<void> => {
        let cursor = 0;
        const worker = async (): Promise<void> => {
          while (true) {
            if (shouldStop() || Date.now() >= deadline) {
              stopped = true;
              return;
            }
            const index = cursor++;
            if (index >= rows.length) return;
            // 单文件异常在 processRow 内消化，失败隔离不影响其他 worker（D21）
            const outcome = await this.processRow(statements, rows[index]);
            processed += outcome.processed;
            failed += outcome.failed;
          }
        };
        const workers = Math.min(concurrency, rows.length);
        await Promise.all(Array.from({ length: workers }, () => worker()));
      };
      while (true) {
        if (shouldStop() || Date.now() >= deadline) {
          stopped = true;
          break;
        }
        const rows = this.selectBatch(db, batchSize);
        if (rows.length === 0) break;
        await runBatch(rows);
        db.pragma('wal_checkpoint(PASSIVE)');
        options.onBatch?.({ processed, failed, pending: this.countPending(db) });
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (stopped) break;
      }
      this.finish(db);
      return { processed, failed, pending: this.countPending(db), stopped };
    } finally {
      db.close();
    }
  }

  /** 收尾：重算已索引数并 checkpoint */
  private finish(db: Db): void {
    const indexed = (
      db.prepare("SELECT COUNT(*) AS n FROM files WHERE state IN ('indexed', 'ocr_done')").get() as {
        n: number;
      }
    ).n;
    setMeta(db, META_KEYS.filesIndexed, indexed);
    db.pragma('wal_checkpoint(TRUNCATE)');
  }
}
