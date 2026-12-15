import { useEffect, useRef, useState } from 'react';
import { IDLE_PROBE_INTERVAL_MS } from '@workbench/shared';
import { api } from './client';

/**
 * 轮询 app 类型工具的运行状态。
 * 返回 { [toolId]: boolean }，仅包含可检测（app 类型）且有记录的条目。
 *
 * 设计：应用可能在外部被关闭/打开，因此需要周期性刷新；
 * 轮询间隔与模块监测保持一致——有 app 在运行才高频探测，全部未运行则放长间隔；
 * 页面隐藏时暂停轮询，回到前台立即刷新，避免无谓开销。
 */
export function useToolRunning(intervalMs = 5000, idleIntervalMs = IDLE_PROBE_INTERVAL_MS) {
  const [statuses, setStatuses] = useState<Record<string, boolean>>({});
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stoppedRef = useRef(false);
  // 最新状态镜像：轮询闭包据此决定下一轮间隔，避免依赖 state 引起 effect 抖动
  const statusesRef = useRef<Record<string, boolean>>({});
  // 指向当前轮询函数，供 refresh 重排定时器时复用
  const pollRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    stoppedRef.current = false;

    // 有 app 在运行 → 保持高频轮询；全部未运行 → 放长间隔（与模块空闲探测一致）
    const schedule = () => {
      if (stoppedRef.current) return;
      const anyRunning = Object.values(statusesRef.current).some(Boolean);
      timerRef.current = setTimeout(poll, anyRunning ? intervalMs : idleIntervalMs);
    };

    const poll = async () => {
      if (stoppedRef.current) return;
      // 页面隐藏时跳过本轮，减少请求
      if (document.visibilityState === 'visible') {
        try {
          const res = await api.toolsRunning<{ statuses: Record<string, boolean> }>();
          if (!stoppedRef.current) {
            const next = res.statuses ?? {};
            statusesRef.current = next;
            setStatuses(next);
          }
        } catch {
          /* 忽略单次失败，下一轮重试 */
        }
      }
      schedule();
    };
    pollRef.current = poll;

    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        // 回到前台立即刷新；先清掉待执行的定时器，避免重复排程
        if (timerRef.current) clearTimeout(timerRef.current);
        void poll();
      }
    };

    void poll();
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      stoppedRef.current = true;
      if (timerRef.current) clearTimeout(timerRef.current);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [intervalMs, idleIntervalMs]);

  /** 手动刷新（打开应用后立即更新绿点，并据最新状态重排轮询节奏） */
  const refresh = async () => {
    try {
      const res = await api.toolsRunning<{ statuses: Record<string, boolean> }>();
      const next = res.statuses ?? {};
      statusesRef.current = next;
      setStatuses(next);
      // 运行状态可能由"全未运行"翻转为"有运行中"：清掉旧定时器，按新间隔重排
      if (!stoppedRef.current) {
        if (timerRef.current) clearTimeout(timerRef.current);
        const anyRunning = Object.values(next).some(Boolean);
        timerRef.current = setTimeout(() => void pollRef.current(), anyRunning ? intervalMs : idleIntervalMs);
      }
    } catch {
      /* 忽略 */
    }
  };

  return { statuses, refresh };
}
