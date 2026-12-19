import { tokenizeForIndex } from '@workbench/shared';
import { META_KEYS, openIndexDatabase, setMeta } from '../index/queries.js';
import type { OcrEngine } from './types.js';

export interface OcrRunResult {
  /** 成功识别并写入索引 */
  processed: number;
  failed: number;
  /** 本轮结束后剩余待识别数 */
  pending: number;
}

const DEFAULT_LIMIT = 20;

/**
 * OCR 队列（§10.4）：消费 `files.state='ocr_pending'`，按 mtime 倒序，单轮限流。
 * 结果写入 ocr_texts 并分词写入 files_fts，状态转 ocr_done；引擎不可用时不消费。
 */
export class OcrQueue {
  constructor(
    private readonly deps: {
      dbPath: string;
      engine: OcrEngine;
      maxPages: () => number;
      limit?: number;
    },
  ) {}

  async runOnce(): Promise<OcrRunResult> {
    if (!this.deps.engine.available) return { processed: 0, failed: 0, pending: 0 };

    const db = openIndexDatabase(this.deps.dbPath);
    try {
      const rows = db
        .prepare("SELECT id, path FROM files WHERE state = 'ocr_pending' ORDER BY mtime DESC LIMIT ?")
        .all(this.deps.limit ?? DEFAULT_LIMIT) as Array<{ id: number; path: string }>;

      const setState = db.prepare('UPDATE files SET state = ?, error = ?, ocr_done_pages = ? WHERE id = ?');
      const upsertOcr = db.prepare(
        'INSERT OR REPLACE INTO ocr_texts(file_id, text, pages_done, created_at) VALUES(?, ?, ?, ?)',
      );
      const delFts = db.prepare('DELETE FROM files_fts WHERE rowid = ?');
      const insFts = db.prepare('INSERT INTO files_fts(rowid, body) VALUES(?, ?)');

      let processed = 0;
      let failed = 0;
      for (const row of rows) {
        try {
          const pages = await this.deps.engine.recognize(row.path, { maxPages: this.deps.maxPages() });
          const text = pages.map((p) => p.text).join('\n').trim();
          if (!text) {
            setState.run('no_text', 'OCR 未识别到文字', pages.length, row.id);
            failed += 1;
            continue;
          }
          upsertOcr.run(row.id, text, pages.length, Date.now());
          const words = tokenizeForIndex(text);
          delFts.run(row.id);
          if (words.length > 0) insFts.run(row.id, words.join(' '));
          setState.run('ocr_done', null, pages.length, row.id);
          processed += 1;
        } catch (err) {
          setState.run('failed', `OCR 失败：${(err as Error).message}`, 0, row.id);
          failed += 1;
        }
      }

      const indexed = (
        db.prepare("SELECT COUNT(*) AS n FROM files WHERE state IN ('indexed', 'ocr_done')").get() as {
          n: number;
        }
      ).n;
      setMeta(db, META_KEYS.filesIndexed, indexed);
      db.pragma('wal_checkpoint(TRUNCATE)');
      const pending = (db.prepare("SELECT COUNT(*) AS n FROM files WHERE state = 'ocr_pending'").get() as {
        n: number;
      }).n;
      return { processed, failed, pending };
    } finally {
      db.close();
    }
  }
}
