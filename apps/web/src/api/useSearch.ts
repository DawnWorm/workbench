import { useCallback, useEffect, useRef, useState } from 'react';
import type { SearchResultItem, WorkbenchHit } from '@workbench/shared';
import { api } from '../api/client';

/** 搜索 hook：防抖 + 拼音/模糊查询 */
export function useSearch() {
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const search = useCallback((q: string) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setQuery(q);
    const trimmed = q.trim();
    if (!trimmed) {
      setResults([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    timerRef.current = setTimeout(async () => {
      try {
        const res = await api.get<SearchResultItem[]>(`/api/search?q=${encodeURIComponent(trimmed)}`);
        setResults(res);
      } catch {
        setResults([]);
      } finally {
        setLoading(false);
      }
    }, 250);
  }, []);

  // 清空查询时重置结果
  const clear = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setQuery('');
    setResults([]);
    setLoading(false);
  }, []);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  return {
    results,
    loading,
    query,
    active: query.trim().length > 0,
    search,
    clear,
  };
}

/** 列表页内联检索可用的实体范围（笔记页走 /api/notes/search） */
export type PageSearchEntity = 'module' | 'tool' | 'pipeline';

/**
 * 列表页内联检索：固定实体范围，只调用 `/api/search/workbench`，
 * 不触达本机文件与已安装应用；返回结构与 `useSearch` 兼容。
 */
export function useEntitySearch(entity: PageSearchEntity) {
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const search = useCallback(
    (q: string) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      abortRef.current?.abort();
      setQuery(q);
      const trimmed = q.trim();
      if (!trimmed) {
        setResults([]);
        setLoading(false);
        return;
      }
      setLoading(true);
      timerRef.current = setTimeout(async () => {
        const controller = new AbortController();
        abortRef.current = controller;
        try {
          const res = await api.get<{ hits: WorkbenchHit[] }>(
            `/api/search/workbench?q=${encodeURIComponent(trimmed)}&entities=${entity}`,
            { signal: controller.signal },
          );
          setResults(
            res.hits.map((hit) => ({
              kind: hit.entity as SearchResultItem['kind'],
              id: hit.id,
              name: hit.name,
              description: hit.description,
              score: hit.score,
              matchedBy: hit.matchedFields.includes('name') ? 'fuzzy' : 'pinyin',
            })),
          );
        } catch {
          // 取消旧请求时不覆盖当前结果
          if (!controller.signal.aborted) setResults([]);
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      }, 250);
    },
    [entity],
  );

  const clear = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    abortRef.current?.abort();
    setQuery('');
    setResults([]);
    setLoading(false);
  }, []);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      abortRef.current?.abort();
    },
    [],
  );

  return {
    results,
    loading,
    query,
    active: query.trim().length > 0,
    search,
    clear,
  };
}
