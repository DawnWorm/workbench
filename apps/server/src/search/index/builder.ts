import fs from 'node:fs/promises';
import type Database from 'better-sqlite3';
import { tokenizeForIndex, type SearchIndexConfig, type SearchSettings } from '@workbench/shared';
import { extractByKind } from '../extract/index.js';
import type { IndexCandidate } from './manifest.js';
import {
  META_KEYS,
  ensureSchema,
  getMeta,
  openIndexDatabase,
  setMeta,
} from './queries.js';

export interface BuildProgress {
  phase: 'scan' | 'extract' | 'write' | 'finalize';
  done: number;
  total: number;
}

export interface BuildInput {
  settings: SearchSettings;
  fingerprint: string;
  buildPath: string;
  candidates: IndexCandidate[];
  signal: AbortSignal;
  onProgress: (progress: BuildProgress) => void;
  /** 并发抽取数（默认 4，低优先级批处理） */
  concurrency?: number;
}

export interface BuildResult {
  filesTotal: number;
  filesIndexed: number;
  byState: Record<string, number>;
}

interface PendingWrite {
  id: number;
  state: string;
  error: string | null;
  tokens: string | null;
}

const BATCH_SIZE = 500;

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError');
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    const err = new Error('索引建立已中止');
    err.name = 'AbortError';
    throw err;
  }
}

/**
 * 建立索引（§9.2）：临时库全量写入 + 原子替换由 IndexManager 负责。
 * 断点续建：临时库中已处理（state != pending）的文件会跳过。
 */
export async function buildIndex(input: BuildInput): Promise<BuildResult> {
  const { settings, fingerprint, buildPath, signal, onProgress } = input;
  const index: SearchIndexConfig = settings.index;

  // 指纹不一致的残留临时库直接重建
  let resume = false;
  let existing: string | undefined;
  try {
    const probe = openIndexDatabase(buildPath);
    try {
      existing = getMeta(probe, META_KEYS.manifestFingerprint);
    } finally {
      // 未初始化的临时库没有 meta 表，getMeta 会抛错；必须保证连接关闭，
      // 否则 Windows 上残留句柄会让后续原子替换 rename 报 EBUSY。
      probe.close();
    }
  } catch {
    /* 临时库不存在或尚未初始化：全新建立 */
  }
  if (existing && existing !== fingerprint) {
    await fs.unlink(buildPath).catch(() => {});
    await fs.unlink(`${buildPath}-wal`).catch(() => {});
    await fs.unlink(`${buildPath}-shm`).catch(() => {});
  } else if (existing === fingerprint) {
    resume = true;
  }

  const db = openIndexDatabase(buildPath);
  ensureSchema(db);
  setMeta(db, META_KEYS.schemaVersion, 1);
  setMeta(db, META_KEYS.manifestFingerprint, fingerprint);
  setMeta(db, META_KEYS.scopeJson, JSON.stringify({
    dirs: settings.defaultDirs,
    typeGroups: index.typeGroups,
    excludes: index.excludes,
  }));

  // 断点续建：跳过已处理的文件，并继承已完成的统计
  const processed = new Set<string>();
  const byState: Record<string, number> = {};
  let filesIndexed = 0;
  if (resume) {
    const rows = db.prepare('SELECT path, state FROM files WHERE state != \'pending\'').all() as Array<{
      path: string;
      state: string;
    }>;
    for (const row of rows) {
      processed.add(row.path);
      byState[row.state] = (byState[row.state] ?? 0) + 1;
      if (row.state === 'indexed') filesIndexed += 1;
    }
  }
  const remaining = input.candidates.filter((c) => !processed.has(c.path));

  const insertFile = db.prepare(
    `INSERT INTO files(path, name, ext, kind, size, mtime, state)
     VALUES(@path, @name, @ext, @kind, @size, @mtime, 'pending')
     ON CONFLICT(path) DO UPDATE SET size = excluded.size, mtime = excluded.mtime, state = 'pending'`,
  );
  const selectId = db.prepare('SELECT id FROM files WHERE path = ?');

  // 元数据批量写入（步骤 3）
  const insertMeta = db.transaction((items: IndexCandidate[]) => {
    for (const item of items) insertFile.run(item);
  });
  for (let i = 0; i < remaining.length; i += BATCH_SIZE) {
    throwIfAborted(signal);
    insertMeta(remaining.slice(i, i + BATCH_SIZE));
    onProgress({ phase: 'write', done: Math.min(i + BATCH_SIZE, remaining.length), total: remaining.length });
  }

  const ids = new Map<string, number>();
  for (const item of remaining) {
    const row = selectId.get(item.path) as { id: number } | undefined;
    if (row) ids.set(item.path, row.id);
  }

  const deleteFts = db.prepare('DELETE FROM files_fts WHERE rowid = ?');
  const insertFts = db.prepare('INSERT INTO files_fts(rowid, body) VALUES(?, ?)');
  const updateFile = db.prepare(
    'UPDATE files SET state = ?, error = ?, indexed_at = ? WHERE id = ?',
  );
  const flush = db.transaction((batch: PendingWrite[]) => {
    for (const item of batch) {
      if (item.state === 'indexed' && item.tokens) {
        deleteFts.run(item.id);
        insertFts.run(item.id, item.tokens);
      }
      updateFile.run(item.state, item.error, item.state === 'indexed' ? Date.now() : null, item.id);
    }
  });

  let done = 0;
  const total = remaining.length;
  let batch: PendingWrite[] = [];
  let cursor = 0;
  const concurrency = Math.max(1, Math.min(input.concurrency ?? 8, 16));

  const flushBatch = (): void => {
    if (batch.length === 0) return;
    flush(batch);
    batch = [];
  };

  const worker = async (): Promise<void> => {
    for (;;) {
      throwIfAborted(signal);
      const next = cursor++;
      if (next >= remaining.length) return;
      const candidate = remaining[next];
      const id = ids.get(candidate.path);
      if (id === undefined) {
        done += 1;
        continue;
      }
      const result = await extractByKind(candidate.kind, candidate.path, index);
      let state = result.state;
      let error = result.error ?? null;
      let tokens: string | null = null;
      if (state === 'indexed') {
        const words = tokenizeForIndex(result.text);
        if (words.length === 0) {
          state = 'no_text';
        } else {
          tokens = words.join(' ');
        }
      }
      byState[state] = (byState[state] ?? 0) + 1;
      if (state === 'indexed') filesIndexed += 1;
      batch.push({ id, state, error, tokens });
      if (batch.length >= BATCH_SIZE) flushBatch();
      done += 1;
      onProgress({ phase: 'extract', done, total });
    }
  };

  try {
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    flushBatch();
  } finally {
    // 中止时也尽量落盘已抽取的部分（断点续建依赖它）
    flushBatch();
    try {
      db.pragma('optimize');
      setMeta(db, META_KEYS.builtAt, Date.now());
      setMeta(db, META_KEYS.lastScanAt, Date.now());
      setMeta(db, META_KEYS.filesIndexed, filesIndexed);
      // 关库前把 WAL 全部合并回主文件，保证临时库可被直接重命名
      db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      /* 收尾失败由上层标记 failed */
    }
    db.close();
  }

  throwIfAborted(signal);
  onProgress({ phase: 'finalize', done: total, total });
  return { filesTotal: total + processed.size, filesIndexed, byState };
}

export { isAbortError };
