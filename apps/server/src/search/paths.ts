import fs from 'node:fs/promises';
import path from 'node:path';
import { ValidationError } from '../errors.js';

/** child 是否位于 parent 内（含相等） */
export function isWithin(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * 文件动作路径校验：必须是绝对路径，realpath 后位于 defaultDirs 之一内。
 * 拒绝符号链接逃逸（§12 安全）。
 */
export async function resolveAllowedPath(input: string, dirs: string[]): Promise<string> {
  if (!input || typeof input !== 'string' || !path.isAbsolute(input)) {
    throw new ValidationError('路径必须是绝对路径');
  }
  let real: string;
  try {
    real = await fs.realpath(input);
  } catch {
    throw new ValidationError('路径不存在或不可访问');
  }
  for (const dir of dirs) {
    let realDir: string;
    try {
      realDir = await fs.realpath(dir);
    } catch {
      continue;
    }
    if (isWithin(real, realDir)) return real;
  }
  throw new ValidationError('路径不在检索范围内');
}
