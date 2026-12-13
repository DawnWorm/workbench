import fs from 'node:fs';
import path from 'node:path';

export interface ScriptFingerprint {
  path: string;
  mtimeMs: number;
  size: number;
  at: number;
}

/** 记录脚本 mtime + size；内容变化即视为脚本已变更 */
export function fingerprintOf(filePath: string | undefined): ScriptFingerprint | undefined {
  if (!filePath) return undefined;
  try {
    const abs = path.resolve(filePath);
    const st = fs.statSync(abs);
    if (!st.isFile()) return undefined;
    return { path: abs, mtimeMs: st.mtimeMs, size: st.size, at: Date.now() };
  } catch {
    return undefined;
  }
}

/** 与保存时的指纹比较；文件被删除也视为变更 */
export function scriptChanged(
  saved: ScriptFingerprint | undefined,
  currentPath: string | undefined,
): boolean {
  if (!saved || !currentPath) return false;
  const now = fingerprintOf(currentPath);
  if (!now) return true;
  return now.path !== saved.path || now.mtimeMs !== saved.mtimeMs || now.size !== saved.size;
}
