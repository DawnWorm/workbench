import { useCallback, useEffect, useState } from 'react';
import type { IndexStatus, WsEvent } from '@workbench/shared';
import { api } from '../api/client';

/**
 * 索引状态订阅：WebSocket 推送优先，建立/重建期间以轮询兜底（§9.2 步骤 8）。
 */
export function useIndexStatus() {
  const [status, setStatus] = useState<IndexStatus | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await api.get<IndexStatus>('/api/search/index/status'));
    } catch {
      /* 状态读取失败不阻塞设置页 */
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // WebSocket：`search.index.progress` 推送状态与进度快照
  useEffect(() => {
    let ws: WebSocket | null = null;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    let closed = false;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${window.location.host}/ws`);
      ws.onopen = () => {
        heartbeat = setInterval(() => ws?.send(JSON.stringify({ type: 'ping' })), 15000);
      };
      ws.onmessage = (ev) => {
        try {
          const event = JSON.parse(ev.data as string) as WsEvent;
          if (event.type === 'search.index.progress') setStatus(event.payload);
        } catch {
          /* 忽略非 JSON 消息 */
        }
      };
      ws.onclose = () => {
        if (heartbeat) clearInterval(heartbeat);
        if (!closed) setTimeout(connect, 3000);
      };
      ws.onerror = () => ws?.close();
    };

    connect();
    return () => {
      closed = true;
      if (heartbeat) clearInterval(heartbeat);
      ws?.close();
    };
  }, []);

  // 建立/重建或 OCR 排空期间轮询兜底（WS 未连上时也能看到进度）
  const active = status?.state === 'building' || status?.state === 'rebuilding';
  const ocrActive = status?.ocr.running === true;
  useEffect(() => {
    if (!active && !ocrActive) return;
    const timer = setInterval(() => void refresh(), active ? 1500 : 2000);
    return () => clearInterval(timer);
  }, [active, ocrActive, refresh]);

  return { status, refresh };
}
