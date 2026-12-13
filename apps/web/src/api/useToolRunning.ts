import { useEffect, useRef, useState } from 'react';
import { api } from './client';

/**
 * 轮询 app 类型工具的运行状态。
 * 返回 { [toolId]: boolean }，仅包含可检测（app 类型）且有记录的条目。
 *
 * 设计：应用可能在外部被关闭/打开，因此需要周期性刷新；
 * 页面隐藏时暂停轮询，回到前台立即刷新，避免无谓开销。
 */
export function useToolRunning(intervalMs = 5000) {
  const [statuses, setStatuses] = useState<Record<string, boolean>>({});
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stoppedRef = useRef(false);

  useEffect(() => {
    stoppedRef.current = false;

    const poll = async () => {
      if (stoppedRef.current) return;
      // 页面隐藏时跳过本轮，减少请求
      if (document.visibilityState === 'visible') {
        try {
          const res = await api.toolsRunning<{ statuses: Record<string, boolean> }>();
          if (!stoppedRef.current) setStatuses(res.statuses ?? {});
        } catch {
          /* 忽略单次失败，下一轮重试 */
        }
      }
      if (!stoppedRef.current) {
        timerRef.current = setTimeout(poll, intervalMs);
      }
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') void poll();
    };

    void poll();
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      stoppedRef.current = true;
      if (timerRef.current) clearTimeout(timerRef.current);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [intervalMs]);

  /** 手动刷新（打开应用后立即更新绿点） */
  const refresh = async () => {
    try {
      const res = await api.toolsRunning<{ statuses: Record<string, boolean> }>();
      setStatuses(res.statuses ?? {});
    } catch {
      /* 忽略 */
    }
  };

  return { statuses, refresh };
}
