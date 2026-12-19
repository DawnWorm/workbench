import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  PipelineOpenWithRequest,
  PipelineRun,
  PipelineRunProgress,
  WsEvent,
} from '@workbench/shared';
import { api } from './client';
import { applyProgressToRun } from './pipelineRunReducer';

function wsUrl(): string {
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${window.location.host}/ws`;
}

/** 步骤日志条目（A14） */
export interface PipelineStepLogsResult {
  scripts: { scriptId: string; label: string; log: string; truncated: boolean }[];
}

/**
 * 流水线执行 hook：仿 useToolBatch。
 * - 先连 WS 再提交，缓冲 runId 未定的 `pipeline.run` 消息；
 * - 收到终态（status !== 'running'）后关闭连接；
 * - WS 断开时以 GET /runs/:runId 全量快照兜底。
 */
export function usePipelineRun() {
  const [run, setRun] = useState<PipelineRun | null>(null);
  const [logs, setLogs] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [wsDown, setWsDown] = useState(false);
  /** 执行期挂起：等待用户选择打开方式 */
  const [openWithRequest, setOpenWithRequest] = useState<PipelineOpenWithRequest | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const runIdRef = useRef<string | null>(null);
  const runRef = useRef<PipelineRun | null>(null);
  const bufferRef = useRef<PipelineRunProgress[]>([]);

  const closeSocket = useCallback(() => {
    wsRef.current?.close();
    wsRef.current = null;
  }, []);

  useEffect(() => closeSocket, [closeSocket]);

  /** 应用一条进度增量 */
  const applyProgress = useCallback(
    (p: PipelineRunProgress) => {
      const cur = runRef.current;
      if (!cur) return;
      const next = applyProgressToRun(cur, p);
      runRef.current = next;
      setRun(next);

      if (p.log) {
        const key = `${p.log.stepId}:${p.log.scriptId}`;
        const line = p.log.line;
        setLogs((prev) => ({ ...prev, [key]: (prev[key] ?? '') + line }));
      }

      if (p.status !== 'running') {
        setOpenWithRequest(null);
        closeSocket();
        // 终态后拉一次快照，确保状态完整
        void api
          .get<PipelineRun>(`/api/pipelines/runs/${p.runId}`)
          .then((snapshot) => {
            runRef.current = snapshot;
            setRun(snapshot);
          })
          .catch(() => {
            /* 忽略 */
          });
      }
    },
    [closeSocket],
  );

  const connect = useCallback(() => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;
    setWsDown(false);
    const ws = new WebSocket(wsUrl());
    wsRef.current = ws;
    ws.onmessage = (ev) => {
      let msg: WsEvent;
      try {
        msg = JSON.parse(String(ev.data)) as WsEvent;
      } catch {
        return;
      }
      if (msg.type === 'pipeline.openWithRequired') {
        if (runIdRef.current && msg.payload.runId !== runIdRef.current) return;
        setOpenWithRequest(msg.payload);
        return;
      }
      if (msg.type !== 'pipeline.run') return;
      const p = msg.payload;
      // runId 尚未确定时先缓冲
      if (!runIdRef.current) {
        bufferRef.current.push(p);
        return;
      }
      if (p.runId === runIdRef.current) applyProgress(p);
    };
    ws.onclose = () => setWsDown(true);
  }, [applyProgress]);

  /** 加载快照并（运行中时）订阅实时进度 */
  const attach = useCallback(
    async (runId: string) => {
      runIdRef.current = runId;
      setLoading(true);
      setError('');
      setLogs({});
      setOpenWithRequest(null);
      try {
        const snapshot = await api.get<PipelineRun>(`/api/pipelines/runs/${runId}`);
        runRef.current = snapshot;
        setRun(snapshot);
        if (snapshot.status === 'running') {
          connect();
          // 补拉可能已错过的挂起请求（事件先于页面连接到达时）
          if (snapshot.steps.some((s) => s.scripts.some((sc) => sc.status === 'awaitingInput'))) {
            void api
              .get<PipelineOpenWithRequest | null>(
                `/api/pipelines/runs/${runId}/pending-input`,
              )
              .then((req) => {
                if (req) setOpenWithRequest(req);
              })
              .catch(() => {
                /* 忽略 */
              });
          }
          const buffered = bufferRef.current;
          bufferRef.current = [];
          for (const p of buffered) {
            if (p.runId === runId) applyProgress(p);
          }
        }
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [connect, applyProgress],
  );

  /** 启动一次执行并返回 runId（列表/编排页可直接用；随后跳转执行页） */
  const start = useCallback(
    async (pipelineId: string, args?: Record<string, string>): Promise<string> => {
      bufferRef.current = [];
      setLogs({});
      setOpenWithRequest(null);
      setError('');
      connect();
      const res = await api.post<{ runId: string }>(`/api/pipelines/${pipelineId}/execute`, {
        args: args ?? {},
      });
      runIdRef.current = res.runId;
      try {
        const snapshot = await api.get<PipelineRun>(`/api/pipelines/runs/${res.runId}`);
        runRef.current = snapshot;
        setRun(snapshot);
      } catch {
        /* 忽略 */
      }
      const buffered = bufferRef.current;
      bufferRef.current = [];
      for (const p of buffered) {
        if (p.runId === res.runId) applyProgress(p);
      }
      return res.runId;
    },
    [connect, applyProgress],
  );

  const cancel = useCallback(async () => {
    const id = runIdRef.current;
    if (!id) return;
    await api.post(`/api/pipelines/runs/${id}/cancel`, {});
  }, []);

  /** 拉取某步骤的历史日志（A14），合并进 logs */
  const fetchStepLogs = useCallback(
    async (stepId: string): Promise<PipelineStepLogsResult | null> => {
      const id = runIdRef.current;
      if (!id) return null;
      const res = await api.get<PipelineStepLogsResult>(
        `/api/pipelines/runs/${id}/steps/${stepId}/logs`,
      );
      setLogs((prev) => {
        const next = { ...prev };
        for (const s of res.scripts) next[`${stepId}:${s.scriptId}`] = s.log;
        return next;
      });
      return res;
    },
    [],
  );

  /** 提交执行期打开方式选择（恢复挂起动作） */
  const provideOpenWith = useCallback(
    async (choice: string) => {
      const req = openWithRequest;
      if (!req) return;
      setOpenWithRequest(null);
      await api.post(`/api/pipelines/runs/${req.runId}/input`, {
        scriptId: req.scriptId,
        choice,
      });
    },
    [openWithRequest],
  );

  return {
    run,
    logs,
    loading,
    error,
    wsDown,
    openWithRequest,
    provideOpenWith,
    attach,
    start,
    cancel,
    fetchStepLogs,
  };
}
