import { useCallback, useEffect, useRef, useState } from 'react';
import type { SearchResultItem } from '@workbeach/shared';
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
