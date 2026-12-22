import type Database from 'better-sqlite3';
import type { SearchIndexConfig, SearchTypeGroup } from '@workbench/shared';
import { extractByKind } from '../extract/index.js';

/** 检索候选行（files 表投影） */
export interface RagFileRow {
  id: number;
  path: string;
  name: string;
  kind: SearchTypeGroup;
  size: number;
  mtime: number;
  state: string;
}

export interface ReadbackOutcome {
  text: string;
  source: 'file' | 'ocr';
  /** indexed / ocr_done / ocr_pending / failed / no_text / skipped */
  state: string;
  error?: string;
}

/**
 * 回读（design D3）：
 * - `state='ocr_done'` 或 `kind='image'` 优先读 `ocr_texts`；
 * - 其余走 `extractByKind`；
 * - 单文件失败只返回 failed，不抛出（不中断整次检索）。
 */
export async function readbackFile(
  db: Database.Database,
  row: RagFileRow,
  limits: SearchIndexConfig,
  includeOcr: boolean,
): Promise<ReadbackOutcome> {
  const wantsOcr = row.state === 'ocr_done' || row.kind === 'image';
  if (wantsOcr) {
    if (!includeOcr) return { text: '', source: 'ocr', state: 'skipped', error: 'includeOcr=false' };
    const ocr = db.prepare('SELECT text FROM ocr_texts WHERE file_id = ?').get(row.id) as
      | { text: string }
      | undefined;
    if (ocr?.text) return { text: ocr.text, source: 'ocr', state: 'ocr_done' };
    if (row.state === 'ocr_pending') return { text: '', source: 'ocr', state: 'ocr_pending' };
    if (row.kind === 'image') return { text: '', source: 'ocr', state: 'no_text' };
  }

  try {
    const extracted = await extractByKind(row.kind, row.path, limits);
    return { text: extracted.text, source: 'file', state: extracted.state, error: extracted.error };
  } catch (err) {
    return { text: '', source: 'file', state: 'failed', error: (err as Error).message };
  }
}
