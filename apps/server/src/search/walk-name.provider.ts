import fs from 'node:fs';
import path from 'node:path';
import type { LocalFileHit, SearchTypeGroup } from '@workbench/shared';
import { groupOfFile } from './file-types.js';

/** 默认排除（与设计 §4.1 一致） */
export const DEFAULT_EXCLUDES = [
  'node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out', '.next', '.nuxt', '.venv', 'venv',
  '__pycache__', 'target', 'vendor', 'Pods', 'DerivedData', 'Library', 'AppData', '.cache', '.npm',
  '.pnpm-store', '.Trash', '$Recycle.Bin', 'System Volume Information',
  '.ssh', '.gnupg', '.aws', '.kube',
];

/** Windows 系统目录：遍历时额外跳过（不影响其他平台） */
const WIN_SYSTEM_DIRS = new Set([
  'windows', 'programdata', 'program files', 'program files (x86)', 'perflogs', 'recovery',
]);

/** 遍历缓存最多保留的目录组合数（防止长时间运行无限增长） */
const CACHE_MAX = 20;

interface Entry {
  path: string;
  name: string;
  kind: 'file' | 'dir';
  size?: number;
  mtime?: number;
}

interface CacheItem {
  at: number;
  entries: Entry[];
  truncated: boolean;
}

export interface WalkSearchOptions {
  types?: SearchTypeGroup[];
  limit: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

/**
 * 遍历兜底文件名 Provider（§7.2）。
 * 结果做 30–60s 短时内存缓存（仅路径清单），代价是新文件最多延迟一个 TTL 出现。
 */
export class WalkNameProvider {
  private readonly cache = new Map<string, CacheItem>();
  private readonly ttlMs: number;
  private readonly concurrency: number;
  private readonly excludes: Set<string>;

  constructor(opts: { excludes?: string[]; ttlMs?: number; concurrency?: number } = {}) {
    this.ttlMs = opts.ttlMs ?? 45_000;
    // 并发遍历目录：SSD 上 16 路可显著缩短大目录耗时，上限 32 防止 IO 抖动
    this.concurrency = Math.max(1, Math.min(opts.concurrency ?? 16, 32));
    this.excludes = new Set([...DEFAULT_EXCLUDES, ...(opts.excludes ?? [])].map((s) => s.toLowerCase()));
  }

  async search(
    dirs: string[],
    terms: string[],
    opts: WalkSearchOptions,
  ): Promise<{ hits: LocalFileHit[]; truncated: boolean; timedOut: boolean }> {
    if (dirs.length === 0 || terms.length === 0) return { hits: [], truncated: false, timedOut: false };
    const key = dirs.join('|');
    let item = this.cache.get(key);
    if (!item || Date.now() - item.at > this.ttlMs) {
      const scanned = await this.scan(dirs, opts);
      item = { at: Date.now(), entries: scanned.entries, truncated: scanned.truncated };
      if (!scanned.truncated) {
        // 简单 LRU 上限：超出时丢弃最早写入的目录组合
        if (this.cache.size >= CACHE_MAX && !this.cache.has(key)) {
          const oldest = this.cache.keys().next().value;
          if (oldest !== undefined) this.cache.delete(oldest);
        }
        this.cache.set(key, item);
      } else {
        // 截断结果不完整，不能缓存，否则会在 TTL 内持续漏掉未扫到的文件
        this.cache.delete(key);
      }
    }
    const lowered = terms.map((t) => t.trim().toLowerCase()).filter(Boolean);
    const hits: LocalFileHit[] = [];
    for (const e of item.entries) {
      if (hits.length >= opts.limit) break;
      const target = `${e.name} ${e.path}`.toLowerCase();
      if (!lowered.every((t) => target.includes(t))) continue;
      const group = e.kind === 'file' ? groupOfFile(e.name) : undefined;
      if (e.kind === 'file' && opts.types && opts.types.length > 0) {
        if (!group || !opts.types.includes(group)) continue;
      }
      hits.push({
        source: 'file',
        path: e.path,
        name: e.name,
        kind: e.kind,
        group,
        size: e.size,
        mtime: e.mtime,
        matchedBy: 'name',
        score: 0,
        actions: e.kind === 'dir' ? ['open', 'reveal'] : ['open', 'reveal', 'openWith'],
      });
    }
    return { hits, truncated: item.truncated, timedOut: false };
  }

  /** 广度优先 + 8 路并发；符号链接直接跳过，避免环路 */
  private async scan(
    dirs: string[],
    opts: { timeoutMs: number; signal?: AbortSignal },
  ): Promise<{ entries: Entry[]; truncated: boolean }> {
    const entries: Entry[] = [];
    const queue: string[] = [...dirs];
    const deadline = Date.now() + opts.timeoutMs;
    let stopped = false;
    let truncated = false;
    const MAX_ENTRIES = 200_000;

    const worker = async () => {
      for (;;) {
        if (stopped || opts.signal?.aborted) return;
        if (Date.now() > deadline) {
          truncated = true;
          return;
        }
        const dir = queue.shift();
        if (!dir) return;
        let items: fs.Dirent[];
        try {
          items = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const it of items) {
          if (stopped || opts.signal?.aborted) return;
          if (Date.now() > deadline) {
            truncated = true;
            return;
          }
          if (entries.length >= MAX_ENTRIES) {
            truncated = true;
            stopped = true;
            return;
          }
          if (it.isSymbolicLink()) continue;
          const full = path.join(dir, it.name);
          if (it.isDirectory()) {
            const lower = it.name.toLowerCase();
            if (this.excludes.has(lower)) continue;
            // 隐藏目录（.git/.cache/.config 等）与 Windows 系统目录直接跳过
            if (it.name.startsWith('.')) continue;
            if (process.platform === 'win32' && WIN_SYSTEM_DIRS.has(lower)) continue;
            entries.push({ path: full, name: it.name, kind: 'dir' });
            queue.push(full);
          } else if (it.isFile()) {
            try {
              const st = await fs.promises.lstat(full);
              entries.push({ path: full, name: it.name, kind: 'file', size: st.size, mtime: st.mtimeMs });
            } catch {
              /* 跳过不可读文件 */
            }
          }
        }
      }
    };

    await Promise.all(Array.from({ length: this.concurrency }, () => worker()));
    return { entries, truncated };
  }
}
