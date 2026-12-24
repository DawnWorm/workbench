import type { AppHit, LocalFileHit, SearchQueryTerm, SearchTypeGroup } from '@workbench/shared';
import type { AppProvider } from './app.provider.js';
import type { NativeNameProvider } from './native-name.provider.js';
import type { WalkNameProvider } from './walk-name.provider.js';
import { extOf } from './file-types.js';
import { dropFileHitsShadowedByApps, mergeFileHits, rankFileHitList, scoreFileHit } from './rank.js';

export interface LocalSearchContext {
  terms: SearchQueryTerm[];
  dirs: string[];
  types: SearchTypeGroup[];
  /** 扩展名收窄（小写、不含点，如 ['java','sql']）；空数组 = 不按后缀过滤 */
  exts?: string[];
  /** name=仅文件名；name+content=文件名+内容；content=仅内容（跳过文件名与应用） */
  mode: 'name' | 'name+content' | 'content';
  /** 只出快结果：跳过遍历兜底（前端两段式渲染的第一段） */
  fast?: boolean;
  /** 本次希望返回的文件结果上限（默认 30，上限 300）；上游配额按它缩放 */
  limit?: number;
  signal: AbortSignal;
}

/** 内容 Provider 的最小接口（S7 实现；S4 阶段可为空） */
export interface ContentProviderLike {
  search(ctx: {
    terms: SearchQueryTerm[];
    dirs: string[];
    types: SearchTypeGroup[];
    /** 扩展名收窄（小写、不含点）；空数组 = 不按后缀过滤 */
    exts?: string[];
    /** 期望文件结果上限，用于缩放候选与回读数量 */
    limit?: number;
    signal: AbortSignal;
  }): Promise<{ hits: LocalFileHit[]; timedOut?: boolean; reason?: string }>;
}

export interface LocalSearchResult {
  apps: AppHit[];
  files: LocalFileHit[];
  content: { enabled: boolean; reason?: string };
  name: { truncated?: boolean; timedOut?: boolean };
  /** 本次生效的结果上限 */
  limit: number;
  /** 是否可能还有更多（达到本次上限或上游被截断） */
  hasMore: boolean;
}

/** 结果上限：默认 30，最大 300 */
export const SEARCH_DEFAULT_LIMIT = 30;
export const SEARCH_MAX_LIMIT = 300;

export function normalizeSearchLimit(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return SEARCH_DEFAULT_LIMIT;
  return Math.min(Math.floor(n), SEARCH_MAX_LIMIT);
}

/**
 * 扩展名收窄归一：允许 ".java" / "java" / 逗号空格混合输入，
 * 统一小写去点、只保留字母数字（1–12 位），去重后最多 50 个。
 */
export function normalizeExts(raw: string[]): string[] {
  const out = new Set<string>();
  for (const item of raw) {
    for (const part of String(item).split(/[\s,，;；]+/)) {
      const ext = part.trim().replace(/^\.+/, '').toLowerCase();
      if (ext && /^[a-z0-9]{1,12}$/.test(ext)) out.add(ext);
    }
  }
  return [...out].slice(0, 50);
}

/**
 * 本机检索编排（§5.2）：应用 / 原生文件名 / 遍历兜底 / 内容四路并行，
 * 单源失败或超时只影响自身，不阻塞其他结果。
 */
export class SearchOrchestrator {
  constructor(
    private readonly deps: {
      apps: AppProvider;
      native: NativeNameProvider;
      walk: WalkNameProvider;
      content?: ContentProviderLike;
    },
  ) {}

  async search(ctx: LocalSearchContext): Promise<LocalSearchResult> {
    const rawTerms = ctx.terms.map((t) => t.text);
    // 结果上限决定各上游配额：默认 30 时与旧行为一致，翻页放大时按比例多取
    const limit = normalizeSearchLimit(ctx.limit);
    const nativeLimit = Math.min(limit * 2, 400);
    const walkLimit = Math.min(limit * 4, 1000);
    // 仅内容检索：不查应用/文件名，避免内容命中被同名文件名结果淹没
    const contentOnly = ctx.mode === 'content';
    const appsPromise = contentOnly
      ? Promise.resolve([] as AppHit[])
      : this.deps.apps
          .search(ctx.terms.map((t) => ({ text: t.text, allowPinyin: !t.phrase })))
          .catch(() => [] as AppHit[]);
    // 原生文件名索引可用（Windows: es.exe / macOS: mdfind …）时不再跑全盘遍历兜底：
    // 遍历是 30 秒级的兜底路径，若与原生索引并行 await，整体延迟会被拉到几十秒。
    const nativeReady = contentOnly
      ? false
      : await this.deps.native
          .available()
          .then((r) => r.ok)
          .catch(() => false);
    const nativePromise = contentOnly
      ? Promise.resolve({ hits: [] as LocalFileHit[], timedOut: false })
      : this.deps.native
          .search(ctx.dirs, rawTerms, {
            types: ctx.types,
            limit: nativeLimit,
            // es.exe 冷启动 + 大目录查询留出余量；它已是唯一文件名来源
            timeoutMs: nativeReady ? 2500 : 1000,
            signal: ctx.signal,
          })
          .catch(() => ({ hits: [] as LocalFileHit[], timedOut: true }));
    const walkPromise = contentOnly || nativeReady || ctx.fast
      ? Promise.resolve({ hits: [] as LocalFileHit[], truncated: false, timedOut: false })
      : this.deps.walk
          // 范围较大时遍历需要更长时间；首次扫描完成后结果会进入短时缓存
          .search(ctx.dirs, rawTerms, {
            types: ctx.types,
            limit: walkLimit,
            timeoutMs: 30_000,
            signal: ctx.signal,
          })
          .catch(() => ({ hits: [] as LocalFileHit[], truncated: true, timedOut: false }));

    const contentEnabled = ctx.mode !== 'name' && Boolean(this.deps.content);
    const exts = ctx.exts ?? [];
    const contentPromise = contentEnabled
      ? this.deps.content!.search({
          terms: ctx.terms,
          dirs: ctx.dirs,
          types: ctx.types,
          exts,
          limit,
          signal: ctx.signal,
        }).catch(() => ({
          hits: [] as LocalFileHit[],
          reason: '内容索引异常，已降级为仅文件名',
        }))
      : Promise.resolve({ hits: [] as LocalFileHit[], reason: undefined as string | undefined });

    const [apps, native, walk, content] = await Promise.all([
      appsPromise,
      nativePromise,
      walkPromise,
      contentPromise,
    ]);

    // 先按分层规则打分，再合并同名路径（合并 +30）
    const nameScored = [...native.hits, ...walk.hits].map((hit) => ({
      ...hit,
      score: scoreFileHit(hit, rawTerms, ctx.dirs),
    }));
    const contentScored = content.hits.map((hit) => ({
      ...hit,
      score: scoreFileHit(hit, rawTerms, ctx.dirs),
    }));
    const merged = mergeFileHits(nameScored, contentScored);
    // 扩展名收窄：文件名 / 内容 / OCR 命中统一按后缀过滤（应用结果不受影响）
    const scoped = exts.length > 0 ? merged.filter((hit) => exts.includes(extOf(hit.name))) : merged;
    const files = rankFileHitList(dropFileHitsShadowedByApps(apps, scoped), limit);

    return {
      apps: apps.slice(0, 30),
      files,
      content: { enabled: contentEnabled, reason: content.reason },
      name: { truncated: walk.truncated, timedOut: native.timedOut },
      limit,
      // 达到本次上限或上游被截断时，提示可能还有更多（不伪造总量）
      hasMore: files.length >= limit || Boolean(walk.truncated),
    };
  }
}
