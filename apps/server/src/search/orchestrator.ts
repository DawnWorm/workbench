import type { AppHit, LocalFileHit, SearchQueryTerm, SearchTypeGroup } from '@workbench/shared';
import type { AppProvider } from './app.provider.js';
import type { NativeNameProvider } from './native-name.provider.js';
import type { WalkNameProvider } from './walk-name.provider.js';
import { dropFileHitsShadowedByApps, mergeFileHits, rankFileHitList, scoreFileHit } from './rank.js';

export interface LocalSearchContext {
  terms: SearchQueryTerm[];
  dirs: string[];
  types: SearchTypeGroup[];
  mode: 'name' | 'name+content';
  /** 只出快结果：跳过遍历兜底（前端两段式渲染的第一段） */
  fast?: boolean;
  signal: AbortSignal;
}

/** 内容 Provider 的最小接口（S7 实现；S4 阶段可为空） */
export interface ContentProviderLike {
  search(ctx: {
    terms: SearchQueryTerm[];
    dirs: string[];
    types: SearchTypeGroup[];
    signal: AbortSignal;
  }): Promise<{ hits: LocalFileHit[]; timedOut?: boolean; reason?: string }>;
}

export interface LocalSearchResult {
  apps: AppHit[];
  files: LocalFileHit[];
  content: { enabled: boolean; reason?: string };
  name: { truncated?: boolean; timedOut?: boolean };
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
    const appsPromise = this.deps.apps
      .search(ctx.terms.map((t) => ({ text: t.text, allowPinyin: !t.phrase })))
      .catch(() => [] as AppHit[]);
    // 原生文件名索引可用（Windows: es.exe / macOS: mdfind …）时不再跑全盘遍历兜底：
    // 遍历是 30 秒级的兜底路径，若与原生索引并行 await，整体延迟会被拉到几十秒。
    const nativeReady = await this.deps.native
      .available()
      .then((r) => r.ok)
      .catch(() => false);
    const nativePromise = this.deps.native
      .search(ctx.dirs, rawTerms, {
        types: ctx.types,
        limit: 60,
        // es.exe 冷启动 + 大目录查询留出余量；它已是唯一文件名来源
        timeoutMs: nativeReady ? 2500 : 1000,
        signal: ctx.signal,
      })
      .catch(() => ({ hits: [] as LocalFileHit[], timedOut: true }));
    const walkPromise = nativeReady || ctx.fast
      ? Promise.resolve({ hits: [] as LocalFileHit[], truncated: false, timedOut: false })
      : this.deps.walk
          // 范围较大时遍历需要更长时间；首次扫描完成后结果会进入短时缓存
          .search(ctx.dirs, rawTerms, { types: ctx.types, limit: 200, timeoutMs: 30_000, signal: ctx.signal })
          .catch(() => ({ hits: [] as LocalFileHit[], truncated: true, timedOut: false }));

    const contentEnabled = ctx.mode === 'name+content' && Boolean(this.deps.content);
    const contentPromise = contentEnabled
      ? this.deps.content!.search({
          terms: ctx.terms,
          dirs: ctx.dirs,
          types: ctx.types,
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
    const files = rankFileHitList(dropFileHitsShadowedByApps(apps, merged), 30);

    return {
      apps: apps.slice(0, 30),
      files,
      content: { enabled: contentEnabled, reason: content.reason },
      name: { truncated: walk.truncated, timedOut: native.timedOut },
    };
  }
}
