import path from 'node:path';
import type { AppHit, LocalFileHit } from '@workbench/shared';
import { extOf } from './file-types.js';

const DAY = 24 * 60 * 60 * 1000;

function baseNameWithoutExt(name: string): string {
  const ext = extOf(name);
  return ext ? name.slice(0, name.length - ext.length - 1) : name;
}

/** 分层打分（§5.3）：文件名 > 路径 > 内容；再叠加时间与深度修正 */
export function scoreFileHit(hit: LocalFileHit, terms: string[], dirs: string[]): number {
  const name = hit.name.toLowerCase();
  const bare = baseNameWithoutExt(hit.name).toLowerCase();
  const full = hit.path.toLowerCase();
  let score = 0;

  for (const raw of terms) {
    const q = raw.trim().toLowerCase();
    if (!q) continue;
    if (bare === q) score += 1000;
    else if (name.startsWith(q) || bare.startsWith(q)) score += 900;
    else if (name.includes(q)) score += 800;
    else if (full.includes(q)) score += 600;
  }
  if (hit.matchedBy === 'content') score += 500;
  if (hit.matchedBy === 'ocr') score += 480;

  // 最近修改衰减：7 天内最高 +40
  if (hit.mtime) {
    const age = Date.now() - hit.mtime;
    if (age >= 0 && age < 7 * DAY) score += Math.round(40 * (1 - age / (7 * DAY)));
  }
  // 路径深度惩罚：每深一层 -2，最多 -20
  const root = dirs.find((d) => hit.path === d || hit.path.startsWith(d.endsWith(path.sep) ? d : d + path.sep));
  if (root) {
    const rel = path.relative(root, hit.path);
    const depth = rel ? rel.split(path.sep).length - 1 : 0;
    score -= Math.min(20, depth * 2);
  }
  return score;
}

/** 合并同名路径：文件名与内容命中合并为一条，分数叠加 +30 */
export function mergeFileHits(nameHits: LocalFileHit[], contentHits: LocalFileHit[]): LocalFileHit[] {
  const map = new Map<string, LocalFileHit>();
  for (const hit of nameHits) map.set(hit.path, { ...hit });
  for (const hit of contentHits) {
    const prev = map.get(hit.path);
    if (!prev) {
      map.set(hit.path, { ...hit });
      continue;
    }
    map.set(hit.path, {
      ...prev,
      matchedBy: hit.matchedBy === 'ocr' ? 'ocr' : 'content',
      snippet: hit.snippet ?? prev.snippet,
      score: Math.max(prev.score, hit.score) + 30,
      actions: hit.actions.length > prev.actions.length ? hit.actions : prev.actions,
    });
  }
  return [...map.values()];
}

/** 应用与文件路径相同时优先保留应用条目（§5.3 去重） */
export function dropFileHitsShadowedByApps(apps: AppHit[], files: LocalFileHit[]): LocalFileHit[] {
  const appPaths = new Set(apps.map((a) => a.path).filter(Boolean) as string[]);
  if (appPaths.size === 0) return files;
  return files.filter((f) => !appPaths.has(f.path));
}

export function rankFileHits(hits: LocalFileHit[], terms: string[], dirs: string[], limit = 30): LocalFileHit[] {
  const ranked = hits.map((hit) => ({ ...hit, score: hit.score || scoreFileHit(hit, terms, dirs) }));
  return rankFileHitList(ranked, limit);
}

/** 已打分的列表排序 + 截断 */
export function rankFileHitList(hits: LocalFileHit[], limit = 30): LocalFileHit[] {
  const ranked = [...hits];
  ranked.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return ranked.slice(0, limit);
}
