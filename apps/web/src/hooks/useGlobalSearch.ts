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
}

export const EMPTY_LOCAL: LocalResult = { apps: [], files: [], content: { enabled: false }, name: {} };

/** 高级选项：只做当次收窄（§4.2） */
export interface AdvancedFilter {
  dirs: string[];
  types: SearchTypeGroup[];
  mode: 'name' | 'name+content';
}

const EMPTY_ADVANCED: AdvancedFilter = { dirs: [], types: [], mode: 'name+content' };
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
  const [error, setError] = useState('');
  const [settings, setSettings] = useState<SearchSettings | null>(null);
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [recent, setRecent] = useState<string[]>(loadRecent);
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
  const effectiveMode: 'name' | 'name+content' = canUseContent ? advanced.mode : 'name';

  const run = useCallback(
    async (query: string, adv: AdvancedFilter, mode: 'name' | 'name+content') => {
      abortRef.current?.abort();
      const trimmed = query.trim();
      if (!trimmed) {
        setHits([]);
        setLocal(EMPTY_LOCAL);
        setLoading(false);
        setError('');
        return;
      }
      const ac = new AbortController();
      abortRef.current = ac;
      setLoading(true);
      setError('');
      const params = new URLSearchParams();
      params.set('q', trimmed);
      params.set('mode', mode);
      adv.dirs.forEach((dir) => params.append('dirs', dir));
      adv.types.forEach((type) => params.append('types', type));

      const [wb, loc] = await Promise.allSettled([
        api.get<{ hits: WorkbenchHit[] }>(`/api/search/workbench?q=${encodeURIComponent(trimmed)}`, {
          signal: ac.signal,
        }),
        api.get<LocalResult>(`/api/search/local?${params.toString()}`, { signal: ac.signal }),
      ]);
      if (ac.signal.aborted) return;
      if (wb.status === 'fulfilled') {
        setHits(wb.value.hits);
      } else {
        setHits([]);
        setError((wb.reason as Error)?.message ?? t('sys.requestFailed', { p1: '' }));
      }
      setLocal(loc.status === 'fulfilled' ? loc.value : EMPTY_LOCAL);
      setLoading(false);
      if (wb.status === 'fulfilled' || loc.status === 'fulfilled') {
        setRecent((prev) => pushRecent(prev, trimmed));
      }
    },
    [t],
  );

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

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
    setError('');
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
    error,
    settings,
    status,
    refreshStatus,
    contentEnabled,
    contentAvailable: canUseContent,
    effectiveMode,
    recent,
    clearRecent,
    total: hits.length + local.apps.length + local.files.length,
  };
}

export type GlobalSearchState = ReturnType<typeof useGlobalSearch>;
