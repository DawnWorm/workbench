import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ToolBatchItem,
  ToolBatchProgress,
  ToolBatchStartResult,
  WsEvent,
} from '@workbench/shared';
import { api } from './client';

/** 批次结束汇总 */
export interface ToolBatchSummary {
  ok: number;
  fail: number;
  cancelled: number;
  /** 失败项：id → 说明 */
  failures: Record<string, string>;
  /** 已启动项：工具 id → 运行记录 id（供查询真实执行结果） */
  runIds: Record<string, string>;
}

/** 未结束前的批次状态 */
interface BatchState {
  done: number;
  total: number;
  current: string;
  ok: number;
  fail: number;
  cancelled: number;
  failures: Record<string, string>;
  runIds: Record<string, string>;
}

const EMPTY: BatchState = { done: 0, total: 0, current: '', ok: 0, fail: 0, cancelled: 0, failures: {}, runIds: {} };

function wsUrl(): string {
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${window.location.host}/ws`;
}

/**
 * 批量执行 hook：提交到服务端队列，按需建立 /ws 接收逐项进度。
 *
 * 设计要点：
 * - 先连 WS 再提交，并缓冲未知 batchId 的消息，避免"极快的批次在响应返回前就结束"导致进度丢失。
 * - 批次结束（done === total）立即关闭 WS，不常驻第二条连接。
 * - start() 返回的 Promise 在批次结束时 resolve，调用方据此做汇总提示。
 */
export function useToolBatch() {
  const [state, setState] = useState<BatchState>(EMPTY);
  const [running, setRunning] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const batchRef = useRef<string | null>(null);
  const namesRef = useRef<Record<string, string>>({});
  const bufferRef = useRef<ToolBatchProgress[]>([]);
  const resolveRef = useRef<((s: ToolBatchSummary) => void) | null>(null);
  const stateRef = useRef<BatchState>(EMPTY);

  const closeSocket = useCallback(() => {
    wsRef.current?.close();
    wsRef.current = null;
  }, []);

  useEffect(() => closeSocket, [closeSocket]);

  /** 处理一条进度；done === total 时收尾 */
  const applyProgress = useCallback(
    (p: ToolBatchProgress) => {
      const next: BatchState = {
        ...stateRef.current,
        done: p.done,
        total: p.total,
        current: namesRef.current[p.id] ?? p.id,
      };
      if (p.runId) next.runIds = { ...next.runIds, [p.id]: p.runId };
      if (p.cancelled) next.cancelled += 1;
      else if (p.ok) next.ok += 1;
      else {
        next.fail += 1;
        next.failures = { ...next.failures, [p.id]: p.message ?? '' };
      }
      stateRef.current = next;
      setState(next);

      if (p.done >= p.total) {
        closeSocket();
        batchRef.current = null;
        setRunning(false);
        const resolve = resolveRef.current;
        resolveRef.current = null;
        resolve?.({
          ok: next.ok,
          fail: next.fail,
          cancelled: next.cancelled,
          failures: next.failures,
          runIds: next.runIds,
        });
      }
    },
    [closeSocket],
  );

  const connect = useCallback(() => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;
    const ws = new WebSocket(wsUrl());
    wsRef.current = ws;
    ws.onmessage = (ev) => {
      let msg: WsEvent;
      try {
        msg = JSON.parse(String(ev.data)) as WsEvent;
      } catch {
        return;
      }
      if (msg.type !== 'tool.batch') return;
      const p = msg.payload;
      // batchId 尚未确定时先缓冲（提交响应可能晚于首条进度）
      if (!batchRef.current) {
        bufferRef.current.push(p);
        return;
      }
      if (p.batchId === batchRef.current) applyProgress(p);
    };
  }, [applyProgress]);

  /** 提交批量执行；返回的 Promise 在批次结束时 resolve */
  const start = useCallback(
    async (items: ToolBatchItem[], names: Record<string, string>): Promise<ToolBatchSummary> => {
      namesRef.current = names;
      bufferRef.current = [];
      stateRef.current = { ...EMPTY, total: items.length };
      setState(stateRef.current);
      setRunning(true);
      connect();

      const res = await api.batchExecute<ToolBatchStartResult>(items);
      batchRef.current = res.batchId;

      // 处理提交前已到达的进度
      const buffered = bufferRef.current;
      bufferRef.current = [];
      for (const p of buffered) {
        if (p.batchId === res.batchId) applyProgress(p);
      }

      return new Promise<ToolBatchSummary>((resolve) => {
        resolveRef.current = resolve;
      });
    },
    [applyProgress, connect],
  );

  /** 取消尚未开始的项；已启动的继续运行 */
  const cancel = useCallback(async () => {
    const batchId = batchRef.current;
    if (!batchId) return;
    await api.cancelBatch<{ cancelled: number }>(batchId).catch(() => undefined);
  }, []);

  return {
    running,
    done: state.done,
    total: state.total,
    current: state.current,
    failures: state.failures,
    start,
    cancel,
  };
}
