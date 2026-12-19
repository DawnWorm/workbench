import Database from 'better-sqlite3';

/** 索引库文件名（独立于 workbench.db，§7.3） */
export const INDEX_DB_NAME = 'search-index.db';
export const BUILD_DB_NAME = 'search-index.build.db';
export const PREV_DB_NAME = 'search-index.prev.db';

/** meta 键（§7.3） */
export const META_KEYS = {
  schemaVersion: 'schema_version',
  tokenizerVersion: 'tokenizer_version',
  manifestFingerprint: 'manifest_fingerprint',
  builtAt: 'built_at',
  lastScanAt: 'last_scan_at',
  scopeJson: 'scope_json',
  sizeBaseline: 'size_baseline',
  filesIndexed: 'files_indexed',
} as const;

/**
 * 表结构（§7.3）：正文只存分词词项与位置，不存原文。
 * 禁止对该 FTS 表执行 FTS5 `optimize`（墓碑不会回收，实测放大 1.86×）。
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  ext TEXT NOT NULL,
  kind TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  error TEXT,
  ocr_done_pages INTEGER NOT NULL DEFAULT 0,
  indexed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_files_state ON files(state);
CREATE INDEX IF NOT EXISTS idx_files_name ON files(name);

CREATE VIRTUAL TABLE IF NOT EXISTS files_fts USING fts5(
  body,
  content='',
  contentless_delete=1,
  detail='full',
  tokenize='unicode61'
);

CREATE TABLE IF NOT EXISTS ocr_texts (
  file_id INTEGER PRIMARY KEY,
  text TEXT NOT NULL,
  pages_done INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
`;

export function openIndexDatabase(file: string, readonly = false): Database.Database {
  const db = new Database(file, { readonly, fileMustExist: readonly });
  if (!readonly) {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
  }
  return db;
}

export function ensureSchema(db: Database.Database): void {
  db.exec(SCHEMA_SQL);
}

export function getMeta(db: Database.Database, key: string): string | undefined {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value;
}

export function setMeta(db: Database.Database, key: string, value: string | number): void {
  db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    String(value),
  );
}

export function getAllMeta(db: Database.Database): Record<string, string> {
  const rows = db.prepare('SELECT key, value FROM meta').all() as Array<{ key: string; value: string }>;
  const out: Record<string, string> = {};
  for (const row of rows) out[row.key] = row.value;
  return out;
}
