import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import type { AgentChatEvent } from '@workbeach/shared';

/**
 * 历史会话落盘（方案 §8.2）：主库只存索引，每个会话一个独立 SQLite 文件。
 * - messages：一行 = 一个归一化事件（渲染指令），读取端用 applyEvent 折叠成消息流
 * - blobs：超过 8KB 的大字段 gzip 后放这里，messages 里只留摘要与标记
 * - 连接按需打开、LRU 缓存最近几个；删除会话 = 删文件，空间立即释放
 */

/** 单条消息内联阈值（序列化后字节数），超过进 blobs */
const INLINE_LIMIT = 8 * 1024;
/** blobs 里超长内容的截断阈值（>1MB 截断存储） */
const BLOB_MAX = 1024 * 1024;
const LRU_SIZE = 5;

export interface SessionMessageRow {
  seq: number;
  turn: number;
  kind: string;
  createdAt: number;
  event: AgentChatEvent;
}

export interface AppendRow {
  turn: number;
  kind: string;
  createdAt: number;
  event: AgentChatEvent;
}

export class AgentSessionStore {
  private readonly dir: string;
  private readonly cache = new Map<string, Database.Database>();

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'agent-sessions');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  // ---------- 连接管理 ----------

  private conn(id: string): Database.Database {
    const cached = this.cache.get(id);
    if (cached) return cached;

    // 会话 id 由服务端生成（uuid），这里仍做一次防路径逃逸校验
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error(`非法会话 id: ${id}`);

    const db = new Database(path.join(this.dir, `${id}.db`));
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    db.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        seq        INTEGER PRIMARY KEY AUTOINCREMENT,
        turn       INTEGER NOT NULL,
        kind       TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        truncated  INTEGER NOT NULL DEFAULT 0,
        item_json  TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_turn ON messages(turn);

      CREATE TABLE IF NOT EXISTS blobs (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        message_seq INTEGER NOT NULL,
        encoding    TEXT NOT NULL,
        bytes       INTEGER NOT NULL,
        data        BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_blobs_msg ON blobs(message_seq);
    `);

    this.cache.set(id, db);
    if (this.cache.size > LRU_SIZE) {
      const oldest = this.cache.keys().next().value;
      if (oldest && oldest !== id) {
        this.cache.get(oldest)?.close();
        this.cache.delete(oldest);
      }
    }
    return db;
  }

  exists(id: string): boolean {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) return false;
    return fs.existsSync(path.join(this.dir, `${id}.db`));
  }

  /** 确保会话库文件存在（不存在则立即创建 schema） */
  ensure(id: string): void {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error(`非法会话 id: ${id}`);
    if (!this.exists(id)) {
      // 触发 conn() 建库建表
      this.conn(id);
    }
  }

  // ---------- 写入 ----------

  /** 批量落盘（单事务）。大字段 gzip 进 blobs，messages 留摘要 + truncated 标记 */
  append(id: string, rows: AppendRow[]): number {
    if (!rows.length) return this.lastSeq(id);

    const db = this.conn(id);
    const insert = db.prepare(
      `INSERT INTO messages (turn, kind, created_at, truncated, item_json)
       VALUES (@turn, @kind, @createdAt, @truncated, @itemJson)`,
    );
    const insertBlob = db.prepare(
      'INSERT INTO blobs (message_seq, encoding, bytes, data) VALUES (?, ?, ?, ?)',
    );

    let lastSeq = 0;
    const tx = db.transaction((batch: AppendRow[]) => {
      for (const row of batch) {
        const json = JSON.stringify(row.event);
        const bytes = Buffer.byteLength(json);
        if (bytes > INLINE_LIMIT) {
          // 大字段：gzip 存储（>1MB 截断），行内留前 800 字符摘要
          const payload = bytes > BLOB_MAX ? json.slice(0, BLOB_MAX) : json;
          const gz = gzipSync(Buffer.from(payload));
          const res = insert.run({
            turn: row.turn,
            kind: row.kind,
            createdAt: row.createdAt,
            truncated: 1,
            itemJson: json.slice(0, 800),
          });
          insertBlob.run(Number(res.lastInsertRowid), 'gzip', gz.length, gz);
          lastSeq = Number(res.lastInsertRowid);
        } else {
          const res = insert.run({
            turn: row.turn,
            kind: row.kind,
            createdAt: row.createdAt,
            truncated: 0,
            itemJson: json,
          });
          lastSeq = Number(res.lastInsertRowid);
        }
      }
    });
    tx(rows);
    return lastSeq;
  }

  lastSeq(id: string): number {
    const row = this.conn(id).prepare('SELECT MAX(seq) AS s FROM messages').get() as {
      s: number | null;
    };
    return row.s ?? 0;
  }

  /** 最近一轮的轮次号（新的一轮 = +1；空会话为 0） */
  lastTurn(id: string): number {
    const row = this.conn(id).prepare('SELECT MAX(turn) AS t FROM messages').get() as {
      t: number | null;
    };
    return row.t ?? 0;
  }

  count(id: string): number {
    const row = this.conn(id).prepare('SELECT COUNT(*) AS c FROM messages').get() as { c: number };
    return row.c;
  }

  bytes(id: string): number {
    try {
      return fs.statSync(path.join(this.dir, `${id}.db`)).size;
    } catch {
      return 0;
    }
  }

  // ---------- 读取（keyset 分页，禁止 OFFSET） ----------

  /** 取一页消息（按 seq 升序返回）。beforeSeq 缺省取末页，用于打开会话时回放最近内容 */
  read(id: string, opts: { limit?: number; beforeSeq?: number } = {}): SessionMessageRow[] {
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
    const db = this.conn(id);

    const rows = (
      opts.beforeSeq
        ? db
            .prepare(
              'SELECT seq, turn, kind, created_at, truncated, item_json FROM messages WHERE seq < ? ORDER BY seq DESC LIMIT ?',
            )
            .all(opts.beforeSeq, limit)
        : db
            .prepare(
              'SELECT seq, turn, kind, created_at, truncated, item_json FROM messages ORDER BY seq DESC LIMIT ?',
            )
            .all(limit)
    ) as { seq: number; turn: number; kind: string; created_at: number; truncated: number; item_json: string }[];

    const blobStmt = db.prepare('SELECT data FROM blobs WHERE message_seq = ? AND encoding = ?');
    const out: SessionMessageRow[] = [];
    for (const r of rows.reverse()) {
      let event: AgentChatEvent;
      if (r.truncated) {
        const blob = blobStmt.get(r.seq, 'gzip') as { data: Buffer } | undefined;
        if (blob) {
          try {
            event = JSON.parse(gunzipSync(blob.data).toString('utf8')) as AgentChatEvent;
          } catch {
            continue;
          }
        } else {
          continue;
        }
      } else {
        try {
          event = JSON.parse(r.item_json) as AgentChatEvent;
        } catch {
          continue;
        }
      }
      out.push({ seq: r.seq, turn: r.turn, kind: r.kind, createdAt: r.created_at, event });
    }
    return out;
  }

  // ---------- 删除 ----------

  /** 删除会话 = 删文件（WAL/SHM 一并），空间立即释放 */
  remove(id: string): void {
    const cached = this.cache.get(id);
    if (cached) {
      cached.close();
      this.cache.delete(id);
    }
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) return;
    for (const suffix of ['.db', '.db-wal', '.db-shm']) {
      try {
        fs.rmSync(path.join(this.dir, `${id}${suffix}`), { force: true });
      } catch {
        /* 已不存在 */
      }
    }
  }
}
