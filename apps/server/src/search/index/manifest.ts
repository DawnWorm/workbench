import fs from 'node:fs/promises';
import type { Dirent, Stats } from 'node:fs';
import path from 'node:path';
import type { SearchSettings, SearchTypeGroup } from '@workbench/shared';
import { extOf, groupOfFile } from '../file-types.js';
import { DEFAULT_EXCLUDES } from '../walk-name.provider.js';
import { isExtractable } from '../extract/index.js';

/** 预扫描候选（§9.2 步骤 1） */
export interface IndexCandidate {
  path: string;
  name: string;
  ext: string;
  kind: SearchTypeGroup;
  size: number;
  mtime: number;
}

export interface PrescanResult {
  candidates: IndexCandidate[];
  totalFiles: number;
  totalBytes: number;
  byKind: Record<string, number>;
  /** 达到 maxFiles 上限被截断 */
  truncated: boolean;
  /** 预计占用区间（文本量 × 40%–55% + 元数据） */
  estimatedBytes: { min: number; max: number };
}

interface ExcludeMatcher {
  name?: string;
  glob?: RegExp;
}

/** 排除规则：目录名（大小写不敏感）或相对 glob（`*`/`?`） */
function compileExcludes(rules: string[]): ExcludeMatcher[] {
  return rules.map((raw) => {
    const rule = raw.trim();
    if (rule.includes('*') || rule.includes('?')) {
      const escaped = rule
        .split('')
        .map((ch) => {
          if (ch === '*') return '.*';
          if (ch === '?') return '.';
          return ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
        })
        .join('');
      return { glob: new RegExp(`^${escaped}$`, 'i') };
    }
    return { name: rule.toLowerCase() };
  });
}

function isExcluded(name: string, relPath: string, matchers: ExcludeMatcher[]): boolean {
  const lowerName = name.toLowerCase();
  const rel = relPath.split(path.sep).join('/');
  return matchers.some((m) => {
    if (m.name) return m.name === lowerName;
    if (m.glob) return m.glob.test(lowerName) || m.glob.test(rel);
    return false;
  });
}

/** 预扫描并发度：SSD 上多路并行遍历可显著缩短大目录（十万级文件）耗时 */
const SCAN_CONCURRENCY = 16;

/**
 * 预扫描（§9.2）：按清单遍历目录，返回候选文件与体积预估。
 * S6 只纳入可抽取的文本 / 代码类型；PDF / Office / 图片随 S9/S11 扩展抽取器后自动纳入。
 * 遍历按「目录任务队列 + 固定并发 worker」执行（此前是单线程顺序 readdir + stat，十万级文件非常慢）。
 */
export async function prescan(
  search: SearchSettings,
  options: { signal?: AbortSignal } = {},
): Promise<PrescanResult> {
  const { defaultDirs, index } = search;
  const matchers = compileExcludes([...DEFAULT_EXCLUDES, ...index.excludes]);
  const typeGroups = new Set(index.typeGroups);
  const candidates: IndexCandidate[] = [];
  const byKind: Record<string, number> = {};
  let totalBytes = 0;
  let truncated = false;

  const push = (candidate: IndexCandidate): void => {
    if (candidates.length >= index.maxFiles) {
      truncated = true;
      return;
    }
    candidates.push(candidate);
    byKind[candidate.kind] = (byKind[candidate.kind] ?? 0) + 1;
    totalBytes += candidate.size;
  };

  const queue: Array<{ dir: string; root: string }> = defaultDirs.map((root) => ({ dir: root, root }));
  let active = 0;
  let stopped = false;
  const sleepers = new Set<() => void>();
  const wakeAll = (): void => {
    for (const resolve of sleepers) resolve();
    sleepers.clear();
  };

  const scanDir = async (dir: string, root: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const subdirs: string[] = [];
    for (const entry of entries) {
      if (stopped || options.signal?.aborted) return;
      if (candidates.length >= index.maxFiles) {
        truncated = true;
        stopped = true;
        return;
      }
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (isExcluded(entry.name, rel, matchers)) continue;
        subdirs.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (isExcluded(entry.name, rel, matchers)) continue;

      const kind = groupOfFile(entry.name);
      if (!kind || !typeGroups.has(kind)) continue;
      // image 只有在 OCR 开启时才允许出现在 typeGroups 中（设置校验保证），此处无需额外判断
      if (!isExtractable(kind)) continue;

      let stat: Stats;
      try {
        stat = await fs.stat(full);
      } catch {
        continue;
      }
      const maxBytes = kind === 'text' || kind === 'code' ? index.maxTextBytes : index.maxDocBytes;
      if (stat.size > maxBytes) continue;

      push({
        path: full,
        name: entry.name,
        ext: extOf(entry.name),
        kind,
        size: stat.size,
        mtime: Math.round(stat.mtimeMs),
      });
    }
    if (subdirs.length > 0) {
      for (const sub of subdirs) queue.push({ dir: sub, root });
      wakeAll();
    }
  };

  const worker = async (): Promise<void> => {
    for (;;) {
      if (stopped || options.signal?.aborted) return;
      if (candidates.length >= index.maxFiles) {
        truncated = true;
        stopped = true;
        wakeAll();
        return;
      }
      const task = queue.shift();
      if (!task) {
        // 队列空但仍有任务在跑：等它们可能压入子目录；全部结束则退出
        if (active === 0) return;
        await new Promise<void>((resolve) => sleepers.add(resolve));
        continue;
      }
      active += 1;
      try {
        await scanDir(task.dir, task.root);
      } finally {
        active -= 1;
        wakeAll();
      }
    }
  };

  await Promise.all(Array.from({ length: Math.max(1, SCAN_CONCURRENCY) }, () => worker()));

  candidates.sort((a, b) => a.path.localeCompare(b.path));
  const metadataBytes = candidates.length * 250;
  return {
    candidates,
    totalFiles: candidates.length,
    totalBytes,
    byKind,
    truncated,
    estimatedBytes: {
      min: Math.round(totalBytes * 0.4 + metadataBytes),
      max: Math.round(totalBytes * 0.55 + metadataBytes),
    },
  };
}
