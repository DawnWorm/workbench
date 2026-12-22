import fs from 'node:fs/promises';
import path from 'node:path';
import { ValidationError } from '../errors.js';

/** 允许目录 realpath 正缓存 TTL */
const DIR_TTL_MS = 30_000;
/** 输入路径 realpath 缓存 TTL */
const INPUT_TTL_MS = 5_000;
/** 失败（不可访问）负缓存 TTL */
const NEG_TTL_MS = 5_000;

interface RealEntry {
  at: number;
  real: string | null;
}

const dirRealCache = new Map<string, RealEntry>();
const inputRealCache = new Map<string, RealEntry>();

/** 清空路径缓存（测试用；配置变更后也可调用） */
export function clearPathCaches(): void {
  dirRealCache.clear();
  inputRealCache.clear();
}

/** child 是否位于 parent 内（含相等） */
export function isWithin(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** 带正/负缓存的 realpath；失败返回 null */
async function realOf(target: string, cache: Map<string, RealEntry>, ttl: number): Promise<string | null> {
  const now = Date.now();
  const hit = cache.get(target);
  if (hit) {
    const effective = hit.real === null ? Math.min(ttl, NEG_TTL_MS) : ttl;
    if (now - hit.at < effective) return hit.real;
  }
  try {
    const real = await fs.realpath(target);
    cache.set(target, { at: now, real });
    return real;
  } catch {
    cache.set(target, { at: now, real: null });
    return null;
  }
}

/**
 * 文件动作路径校验：必须是绝对路径，realpath 后位于 defaultDirs 之一内。
 * 拒绝符号链接逃逸（§12 安全）；允许目录并行解析并带短期缓存，避免重复打开变慢。
 */
export async function resolveAllowedPath(input: string, dirs: string[]): Promise<string> {
  if (!input || typeof input !== 'string' || !path.isAbsolute(input)) {
    throw new ValidationError('sys:pathMustBeAbsolute');
  }
  const real = await realOf(input, inputRealCache, INPUT_TTL_MS);
  if (real === null) {
    throw new ValidationError('sys:pathNotAccessible');
  }
  const realDirs = await Promise.all(dirs.map((dir) => realOf(dir, dirRealCache, DIR_TTL_MS)));
  for (const realDir of realDirs) {
    if (realDir && isWithin(real, realDir)) return real;
  }
  throw new ValidationError('sys:pathOutsideAllowed');
}
