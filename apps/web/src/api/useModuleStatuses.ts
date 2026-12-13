import { useEffect, useState } from 'react';
import type { ModuleStatus, WsEvent } from '@workbeach/shared';

/** WebSocket 状态订阅：心跳 + 断线重连 */
export function useModuleStatuses(): Record<string, ModuleStatus> {
  const [statuses, setStatuses] = useState<Record<string, ModuleStatus>>({});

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
        const event = JSON.parse(ev.data) as WsEvent;
        if (event.type === 'status') {
          setStatuses((prev) => ({ ...prev, [event.payload.moduleId]: event.payload }));
        }
      };

      ws.onclose = () => {
        if (heartbeat) clearInterval(heartbeat);
        if (!closed) setTimeout(connect, 3000); // 断线重连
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

  return statuses;
}
