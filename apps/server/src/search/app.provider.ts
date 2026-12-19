import { pinyin } from 'pinyin-pro';
import type { AppHit } from '@workbench/shared';
import type { InstalledApp, PlatformAdapter } from '../platform/adapter.js';

const PINYIN_OPTS = { toneType: 'none' as const, type: 'array' as const };
const PINYIN_INITIALS = { pattern: 'first' as const, toneType: 'none' as const, type: 'array' as const };

/**
 * 已安装应用 Provider（内存缓存，不落搜索索引）。
 * 应用名是唯一保留拼音匹配的本机实体（设计 §7.2）。
 */
export class AppProvider {
  private cache: InstalledApp[] | null = null;
  private loading: Promise<InstalledApp[]> | null = null;

  constructor(private readonly platform: PlatformAdapter) {}

  async list(force = false): Promise<InstalledApp[]> {
    if (force) {
      this.cache = null;
      this.loading = null;
    }
    if (this.cache) return this.cache;
    if (!this.loading) {
      this.loading = this.platform
        .listInstalledApps()
        .then((list) => {
          this.cache = list;
          return list;
        })
        .finally(() => {
          this.loading = null;
        });
    }
    return this.loading;
  }

  /** 多关键词 AND：每个词都要在应用名 / 路径中命中；allowPinyin=false 的词不触发拼音（双引号短语） */
  async search(terms: Array<{ text: string; allowPinyin: boolean }>, limit = 30): Promise<AppHit[]> {
    if (terms.length === 0) return [];
    const apps = await this.list();
    const hits: AppHit[] = [];
    for (const app of apps) {
      const name = app.name.toLowerCase();
      const detail = (app.detail ?? '').toLowerCase();
      const full = pinyin(app.name, PINYIN_OPTS).join('').toLowerCase();
      const initials = pinyin(app.name, PINYIN_INITIALS).join('').toLowerCase();
      let score = 0;
      let ok = true;
      for (const term of terms) {
        const q = term.text.trim().toLowerCase();
        if (!q) continue;
        if (name === q) score += 900;
        else if (name.startsWith(q)) score += 900;
        else if (name.includes(q)) score += 760;
        else if (detail.includes(q)) score += 600;
        else if (term.allowPinyin && (full.includes(q) || initials.includes(q))) score += 700;
        else {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      const hit: AppHit = {
        source: 'app',
        appId: app.appId,
        name: app.name,
        score,
        actions: ['open', 'reveal'],
      };
      if (app.detail) hit.path = app.detail;
      hits.push(hit);
    }
    hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    return hits.slice(0, limit);
  }
}
