import { useCallback, useEffect, useRef, useState } from 'react';
import type { NoteExecEvent, NoteExecSession, NoteExecStartInput } from '@workbench/shared';
import { notesApi } from '../api/notes';
import { applyNoteExecEvent, belongsToSession } from './noteExecEvents';

function wsUrl(): string {
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${window.location.host}/ws`;
}

const STORAGE_PREFIX = 'wb:note-exec:';

function readStoredSession(noteId: string | undefined): string | undefined {
  if (!noteId) return undefined;
  try {
    return localStorage.getItem(STORAGE_PREFIX + noteId) ?? undefined;
  } catch {
    return undefined;
  }
}

function writeStoredSession(noteId: string, sessionId: string | undefined): void {
  try {
    if (sessionId) localStorage.setItem(STORAGE_PREFIX + noteId, sessionId);
    else localStorage.removeItem(STORAGE_PREFIX + noteId);
  } catch {
    // 隐私模式 / 存储禁用：忽略
  }
}

export interface UseNoteExec {
  session: NoteExecSession | null;
  running: boolean;
  start: (input?: NoteExecStartInput) => Promise<string | undefined>;
  cancel: () => Promise<void>;
  /** 刷新/重连后恢复会话（运行中读内存，已结束读库） */
  restore: (sessionId: string) => Promise<void>;
  clear: () => void;
}

/**
 * 可执行笔记会话 hook：发起/取消执行、订阅 `/ws` 的 `note.exec` 事件、维护输出缓冲。
 * 事件按 `noteId + sessionId` 过滤；断线重连后由 `restore` 拉快照补齐。
 */
export function useNoteExec(noteId: string | undefined): UseNoteExec {
  const [session, setSession] = useState<NoteExecSession | null>(null);
  const [running, setRunning] = useState(false);

  const sessionRef = useRef<NoteExecSession | null>(null);
  const runningRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);
  const bufferRef = useRef<NoteExecEvent[]>([]);
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noteIdRef = useRef<string | undefined>(noteId);
  noteIdRef.current = noteId;

  const setSessionState = useCallback((next: NoteExecSession | null) => {
    sessionRef.current = next;
    setSession(next);
  }, []);

  const applyEvent = useCallback(
    (event: NoteExecEvent) => {
      const current = sessionRef.current;
      if (!current) {
        bufferRef.current.push(event);
        return;
      }
      if (!belongsToSession(current, event)) return;
      const next = applyNoteExecEvent(current, event);
      sessionRef.current = next;
      setSession(next);
      if (event.type === 'session.end') {
        runningRef.current = false;
        setRunning(false);
        writeStoredSession(current.noteId, undefined);
        wsRef.current?.close();
        wsRef.current = null;
      }
    },
    [],
  );

  const applyEventRef = useRef(applyEvent);
  applyEventRef.current = applyEvent;

  const connect = useCallback(() => {
    if (!noteIdRef.current) return;
    const existing = wsRef.current;
    if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const ws = new WebSocket(wsUrl());
    wsRef.current = ws;
    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(String(event.data)) as {
          type?: string;
          payload?: NoteExecEvent;
        };
        if (message.type !== 'note.exec' || !message.payload) return;
        applyEventRef.current(message.payload);
      } catch {
        // 非 JSON 消息忽略
      }
    };
    ws.onclose = () => {
      wsRef.current = null;
      if (runningRef.current) {
        retryRef.current = setTimeout(() => connect(), 1500);
      }
    };
  }, []);

  useEffect(
    () => () => {
      if (retryRef.current) clearTimeout(retryRef.current);
      wsRef.current?.close();
      wsRef.current = null;
    },
    [],
  );

  // 打开/刷新后恢复最近一次会话：运行中继续订阅，已结束展示库中结果
  useEffect(() => {
    const stored = readStoredSession(noteId);
    if (!noteId || !stored) return;
    let alive = true;
    void (async () => {
      try {
        const snapshot = await notesApi.getExecSession(noteId, stored);
        if (!alive) return;
        setSessionState(snapshot);
        runningRef.current = snapshot.status === 'running';
        setRunning(runningRef.current);
        if (runningRef.current) connect();
      } catch {
        if (alive) writeStoredSession(noteId, undefined);
      }
    })();
    return () => {
      alive = false;
    };
  }, [noteId, connect, setSessionState]);

  const start = useCallback(
    async (input: NoteExecStartInput = {}) => {
      const id = noteIdRef.current;
      if (!id) return undefined;
      connect();
      const { sessionId } = await notesApi.startExec(id, input);
      const snapshot = await notesApi.getExecSession(id, sessionId);
      setSessionState(snapshot);
      writeStoredSession(id, sessionId);
      runningRef.current = snapshot.status === 'running';
      setRunning(runningRef.current);
      const buffered = bufferRef.current;
      bufferRef.current = [];
      for (const event of buffered) applyEventRef.current(event);
      return sessionId;
    },
    [connect, setSessionState],
  );

  const cancel = useCallback(async () => {
    const id = noteIdRef.current;
    const current = sessionRef.current;
    if (!id || !current) return;
    await notesApi.cancelExec(id, current.id);
  }, []);

  const restore = useCallback(
    async (sessionId: string) => {
      const id = noteIdRef.current;
      if (!id) return;
      const snapshot = await notesApi.getExecSession(id, sessionId);
      setSessionState(snapshot);
      writeStoredSession(id, sessionId);
      runningRef.current = snapshot.status === 'running';
      setRunning(runningRef.current);
      if (runningRef.current) connect();
    },
    [connect, setSessionState],
  );

  const clear = useCallback(() => {
    setSessionState(null);
    runningRef.current = false;
    setRunning(false);
  }, [setSessionState]);

  return { session, running, start, cancel, restore, clear };
}
