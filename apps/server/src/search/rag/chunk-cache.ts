import { SEARCH_SCHEMA_VERSION, type RagCacheStats } from '@workbench/shared';
import type { ChunkDraft } from './chunker.js';

/**
 * 分块 LRU 缓存（design D4）：contentless 索引无法回读原文，
 * 同文件重复检索必须复用抽取与分块结果。
 * 键：`path|mtime|size|schemaVersion`；容量：200 文件 / 64MB。
 */

const MAX_FILES = 200;
const MAX_BYTES = 64 * 1024 * 1024;

interface CacheEntry {
  chunks: ChunkDraft[];
  bytes: number;
}

export function chunkCacheKey(file: string, mtime: number, size: number): string {
  return `${file}|${mtime}|${size}|${SEARCH_SCHEMA_VERSION}`;
}

export class ChunkCache {
  private readonly entries = new Map<string, CacheEntry>();
  private bytes = 0;
  private hits = 0;
  private misses = 0;

  constructor(
    private readonly maxFiles = MAX_FILES,
    private readonly maxBytes = MAX_BYTES,
  ) {}

  get(key: string): ChunkDraft[] | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    // 触碰后移到队尾（最近使用）
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.hits += 1;
    return entry.chunks;
  }

  set(key: string, chunks: ChunkDraft[]): void {
    const bytes = chunks.reduce((total, chunk) => total + chunk.text.length, 0);
    if (bytes > this.maxBytes) return;
    const existing = this.entries.get(key);
    if (existing) {
      this.bytes -= existing.bytes;
      this.entries.delete(key);
    }
    this.entries.set(key, { chunks, bytes });
    this.bytes += bytes;
    while (this.entries.size > this.maxFiles || this.bytes > this.maxBytes) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      const entry = this.entries.get(oldest);
      if (!entry) break;
      this.entries.delete(oldest);
      this.bytes -= entry.bytes;
    }
  }

  stats(): RagCacheStats {
    return { files: this.entries.size, bytes: this.bytes, hits: this.hits, misses: this.misses };
  }
}
