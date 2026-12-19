import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';

export interface FocusFilter<T> {
  /** URL 上的 focus id（可能不存在） */
  focusId: string | null;
  /** 找到的实体；找不到为 null */
  focused: T | null;
  /** 真正处于收窄状态（id 命中） */
  active: boolean;
  /** focus 指向不存在的记录（已加载完成仍找不到） */
  missing: boolean;
  /** 收窄后的列表：active 时只有一条，其余情况原样返回 */
  items: T[];
  /** 清除 focus 参数（恢复正常列表） */
  clear: () => void;
}

/**
 * 列表页 `?focus=<id>` 收敛逻辑（设计 §6.2）。
 * 只负责派生，不改动数据源；missing 时回落到正常列表，避免白屏。
 */
export function useFocusFilter<T extends { id: string }>(
  items: T[],
  opts: { loading?: boolean } = {},
): FocusFilter<T> {
  const [params, setParams] = useSearchParams();
  const focusId = params.get('focus');
  const focused = useMemo(
    () => (focusId ? items.find((item) => item.id === focusId) ?? null : null),
    [items, focusId],
  );
  const missing = Boolean(focusId) && !opts.loading && !focused;
  const active = Boolean(focusId) && Boolean(focused);

  const clear = useCallback(() => {
    const next = new URLSearchParams(params);
    next.delete('focus');
    setParams(next, { replace: true });
  }, [params, setParams]);

  return {
    focusId,
    focused,
    active,
    missing,
    items: active && focused ? [focused] : items,
    clear,
  };
}
