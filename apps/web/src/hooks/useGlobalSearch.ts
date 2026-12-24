import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AppHit,
  IndexStatus,
  LocalFileHit,
  SearchSettings,
  SearchTypeGroup,
  Settings,
  WorkbenchHit,
} from '@workbench/shared';
import { contentAvailable } from '@workbench/shared';
import { api } from '../api/client';
import { useI18n } from '../i18n';

export interface LocalResult {
  apps: AppHit[];
  files: LocalFileHit[];
  content: { enabled: boolean; reason?: string };
  name: { truncated?: boolean; timedOut?: boolean };
  /** 本次生效的结果上限（服务端回显） */
  limit?: number;
  /** 是否可能还有更多（达到上限或上游被截断） */
  hasMore?: boolean;
}

export const EMPTY_LOCAL: LocalResult = { apps: [], files: [], content: { enabled: false }, name: {} };

/** 文件结果分页：首屏一次取 4 页，之后每次点「加载更多」本地翻页，取尽再放大 limit */
const PAGE_SIZE = 30;
const INITIAL_LIMIT = 120;
const MAX_LIMIT = 300;

/** 两段式合并：保留第一段（文件名）顺序，再追加第二段新增的条目（内容 / 遍历命中） */
function mergeLocal(base: LocalResult, next: LocalResult): LocalResult {
  const seen = new Set(base.files.map((file) => file.path));
  return {
    ...next,
    files: [...base.files, ...next.files.filter((file) => !seen.has(file.path))],
  };
}

/** 拼装本机检索查询串（两段式与翻页共用） */
function buildLocalQuery(
  trimmed: string,
  adv: AdvancedFilter,
  opts: { mode: 'name' | 'name+content' | 'content'; fast?: boolean; limit: number },
): string {
  const params = new URLSearchParams();
  params.set('q', trimmed);
  params.set('mode', opts.mode);
  params.set('limit', String(opts.limit));
  if (opts.fast) params.set('fast', '1');
  adv.dirs.forEach((dir) => params.append('dirs', dir));
  adv.types.forEach((type) => params.append('types', type));
  adv.exts.forEach((ext) => params.append('exts', ext));
  return params.toString();
}

/** 高级选项：只做当次收窄（§4.2） */
export interface AdvancedFilter {
  dirs: string[];
  types: SearchTypeGroup[];
  /** 文件后缀收窄（小写、不含点，如 ['java','sql']）；空数组 = 不限 */
  exts: string[];
  /** 检索范围：全部 / 仅工作台（工具·流水线·笔记）/ 仅本机文件 */
  scope: 'all' | 'workbench' | 'files';
  /** 匹配方式：仅文件名 / 文件名+内容 / 仅内容 */
  mode: 'name' | 'name+content' | 'content';
}

const EMPTY_ADVANCED: AdvancedFilter = {
  dirs: [],
  types: [],
  exts: [],
  scope: 'all',
  mode: 'name+content',
};
const RECENT_KEY = 'wb.search.recent';
const RECENT_MAX = 10;

function loadRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string').slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}

function pushRecent(list: string[], query: string): string[] {
  const next = [query, ...list.filter((item) => item !== query)].slice(0, RECENT_MAX);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* localStorage 不可用时忽略 */
  }
  return next;
}

/**
 * 查找页与覆盖层共用的检索状态（§5.2）：
 * 输入不触发检索，按回车（`submit`）才发起；AbortController 取消旧请求。
 * 工作台与本机并行请求。
 */
export function useGlobalSearch() {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [advanced, setAdvanced] = useState<AdvancedFilter>(EMPTY_ADVANCED);
  const [hits, setHits] = useState<WorkbenchHit[]>([]);
  const [local, setLocal] = useState<LocalResult>(EMPTY_LOCAL);
  const [loading, setLoading] = useState(false);
  /** 第二段（内容索引 / 遍历兜底）仍在后台补齐：期间不展示「没找到」 */
  const [refining, setRefining] = useState(false);
  const [error, setError] = useState('');
  const [settings, setSettings] = useState<SearchSettings | null>(null);
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [recent, setRecent] = useState<string[]>(loadRecent);
  /** 文件结果当前展示条数（每点一次「加载更多」+30） */
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  /** 当前已取回的服务端结果上限 */
  const [fetchedLimit, setFetchedLimit] = useState(INITIAL_LIMIT);
  /** 服务端是否提示还有更多 */
  const [hasMore, setHasMore] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await api.get<IndexStatus>('/api/search/index/status'));
    } catch {
      /* 状态读取失败不阻塞检索 */
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void api
      .get<Settings>('/api/settings')
      .then((s) => {
        if (alive) setSettings(s.search ?? null);
      })
      .catch(() => {});
    void api
      .get<IndexStatus>('/api/search/index/status')
      .then((s) => {
        if (alive) setStatus(s);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const contentEnabled = settings?.contentEnabled ?? false;
  const canUseContent = status ? contentAvailable(contentEnabled, status) : false;
  // 内容不可用时强制 name，避免服务端拒绝与前端误导（§9.1）
  const effectiveMode: 'name' | 'name+content' | 'content' = canUseContent ? advanced.mode : 'name';

  const run = useCallback(
    async (
      query: string,
      adv: AdvancedFilter,
      mode: 'name' | 'name+content' | 'content',
      limit: number = INITIAL_LIMIT,
    ) => {
      abortRef.current?.abort();
      const trimmed = query.trim();
      if (!trimmed) {
        setHits([]);
        setLocal(EMPTY_LOCAL);
        setLoading(false);
        setRefining(false);
        setError('');
        setVisibleCount(PAGE_SIZE);
        setFetchedLimit(INITIAL_LIMIT);
        setHasMore(false);
        return;
      }
      const ac = new AbortController();
      abortRef.current = ac;
      setLoading(true);
      setRefining(false);
      setError('');
      // 新检索从第一页开始
      setVisibleCount(PAGE_SIZE);
      setFetchedLimit(limit);
      setHasMore(false);
      // 检索范围：仅工作台时跳过本机检索；仅本机文件时跳过工作台
      const wantWorkbench = adv.scope !== 'files';
      const wantLocal = adv.scope !== 'workbench';

      // 第一段：快结果（原生索引 es / 应用），不等遍历兜底与内容索引
      const [wb, fastLocal] = await Promise.allSettled([
        wantWorkbench
          ? api.get<{ hits: WorkbenchHit[] }>(`/api/search/workbench?q=${encodeURIComponent(trimmed)}`, {
              signal: ac.signal,
            })
          : Promise.resolve({ hits: [] as WorkbenchHit[] }),
        wantLocal
          ? api.get<LocalResult>(
              `/api/search/local?${buildLocalQuery(trimmed, adv, { mode: 'name', fast: true, limit })}`,
              { signal: ac.signal },
            )
          : Promise.resolve(EMPTY_LOCAL),
      ]);
      if (ac.signal.aborted) return;
      if (wb.status === 'fulfilled') {
        setHits(wb.value.hits);
      } else {
        setHits([]);
        setError((wb.reason as Error)?.message ?? t('sys.requestFailed', { p1: '' }));
      }
      setLocal(fastLocal.status === 'fulfilled' ? fastLocal.value : EMPTY_LOCAL);
      // 本机检索失败（如高级选项里的目录已被移除 / 不在检索范围）要显式告知，
      // 否则页面只会显示「没找到」，看不出是请求被拒绝
      if (fastLocal.status === 'rejected') {
        setError((fastLocal.reason as Error)?.message ?? '');
      } else {
        setFetchedLimit(fastLocal.value.limit ?? limit);
        setHasMore(Boolean(fastLocal.value.hasMore));
      }
      setLoading(false);
      setRefining(wantLocal);
      if (wb.status === 'fulfilled' || fastLocal.status === 'fulfilled') {
        setRecent((prev) => pushRecent(prev, trimmed));
      }
      if (!wantLocal) return;

      // 第二段：后台补齐遍历兜底与内容命中，完成后合并（文件名命中保持在前，其余追加）
      try {
        const full = await api.get<LocalResult>(
          `/api/search/local?${buildLocalQuery(trimmed, adv, { mode, limit })}`,
          { signal: ac.signal },
        );
        if (ac.signal.aborted) return;
        setLocal((prev) => mergeLocal(prev, full));
        setFetchedLimit(full.limit ?? limit);
        setHasMore(Boolean(full.hasMore));
      } catch (e) {
        /* 慢路径失败时保留第一段结果，并把失败原因显式展示出来 */
        if (!ac.signal.aborted) setError((e as Error)?.message ?? '');
      } finally {
        if (!ac.signal.aborted) setRefining(false);
      }
    },
    [t],
  );

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  /**
   * 已取回结果耗尽时的「深翻」：放大 limit 重新检索，按路径合并去重（不打断已展示顺序）。
   */
  const grow = useCallback(
    async (limit: number, nextVisible: number) => {
      const trimmed = submitted.trim();
      if (!trimmed) return;
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      setRefining(true);
      setError('');
      try {
        const full = await api.get<LocalResult>(
          `/api/search/local?${buildLocalQuery(trimmed, advanced, { mode: effectiveMode, limit })}`,
          { signal: ac.signal },
        );
        if (ac.signal.aborted) return;
        setLocal((prev) => mergeLocal(prev, full));
        setFetchedLimit(full.limit ?? limit);
        setHasMore(Boolean(full.hasMore));
        setVisibleCount(nextVisible);
      } catch (e) {
        if (!ac.signal.aborted) setError((e as Error)?.message ?? '');
      } finally {
        if (!ac.signal.aborted) setRefining(false);
      }
    },
    [submitted, advanced, effectiveMode],
  );

  /** 加载更多：优先本地翻页（+30），已取回耗尽时放大服务端 limit 再取 */
  const loadMore = useCallback(() => {
    if (!submitted.trim()) return;
    const next = visibleCount + PAGE_SIZE;
    if (next <= local.files.length) {
      setVisibleCount(next);
      return;
    }
    // 已到服务端上限：把已取回的剩余部分直接展开，不再发请求
    if (fetchedLimit >= MAX_LIMIT) {
      setVisibleCount(local.files.length);
      return;
    }
    const bigger = Math.min(MAX_LIMIT, Math.max(next, fetchedLimit + PAGE_SIZE * 2));
    void grow(bigger, next);
  }, [submitted, visibleCount, local.files.length, fetchedLimit, grow]);

  /** 回车检索：可传入指定关键词（如最近搜索），否则用当前输入 */
  const submit = useCallback(
    (override?: string) => {
      const raw = override ?? q;
      setQ(raw);
      const trimmed = raw.trim();
      setSubmitted(trimmed);
      void run(trimmed, advanced, effectiveMode);
    },
    [q, advanced, effectiveMode, run],
  );

  /** 清空输入与结果，回到空闲态 */
  const clear = useCallback(() => {
    abortRef.current?.abort();
    setQ('');
    setSubmitted('');
    setHits([]);
    setLocal(EMPTY_LOCAL);
    setLoading(false);
    setRefining(false);
    setError('');
    setVisibleCount(PAGE_SIZE);
    setFetchedLimit(INITIAL_LIMIT);
    setHasMore(false);
  }, []);

  const clearRecent = useCallback(() => {
    try {
      localStorage.removeItem(RECENT_KEY);
    } catch {
      /* 忽略 */
    }
    setRecent([]);
  }, []);

  const resetAdvanced = useCallback(() => setAdvanced(EMPTY_ADVANCED), []);

  return {
    q,
    setQ,
    submit,
    clear,
    submittedQuery: submitted,
    hasSearched: submitted.trim().length > 0,
    advanced,
    setAdvanced,
    resetAdvanced,
    hits,
    local,
    loading,
    refining,
    error,
    settings,
    status,
    refreshStatus,
    contentEnabled,
    contentAvailable: canUseContent,
    effectiveMode,
    recent,
    clearRecent,
    visibleCount,
    hasMore,
    loadMore,
    total: hits.length + local.apps.length + local.files.length,
  };
}

export type GlobalSearchState = ReturnType<typeof useGlobalSearch>;
