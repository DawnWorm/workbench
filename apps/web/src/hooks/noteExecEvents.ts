import type { NoteExecEvent, NoteExecSession, NoteExecUnitState } from '@workbench/shared';

/** 事件是否属于当前会话（按 noteId + sessionId 过滤） */
export function belongsToSession(session: NoteExecSession, event: NoteExecEvent): boolean {
  return event.noteId === session.noteId && event.sessionId === session.id;
}

function patchUnit(
  session: NoteExecSession,
  unitId: string,
  patch: (unit: NoteExecUnitState) => NoteExecUnitState,
): NoteExecSession {
  return {
    ...session,
    units: session.units.map((unit) => (unit.unitId === unitId ? patch(unit) : unit)),
  };
}

/**
 * 纯函数：把一个 WS 事件应用到会话快照。
 * 乱序/未知单元事件不改变会话，避免产生错位输出：
 * 终态单元不再接受 start / log，已结束会话不再接受 end。
 */
export function applyNoteExecEvent(session: NoteExecSession, event: NoteExecEvent): NoteExecSession {
  switch (event.type) {
    case 'unit.start':
      return patchUnit(session, event.unitId, (unit) =>
        unit.status === 'pending' || unit.status === 'running'
          ? { ...unit, status: 'running', startedAt: unit.startedAt ?? Date.now() }
          : unit,
      );
    case 'unit.log':
      return patchUnit(session, event.unitId, (unit) =>
        unit.status === 'pending' || unit.status === 'running'
          ? { ...unit, output: unit.output + event.chunk }
          : unit,
      );
    case 'unit.end':
      return patchUnit(session, event.unitId, (unit) =>
        unit.status === 'done' ||
        unit.status === 'failed' ||
        unit.status === 'skipped' ||
        unit.status === 'cancelled'
          ? unit
          : {
              ...unit,
              status: event.status,
              exitCode: event.exitCode ?? null,
              error: event.error ?? unit.error,
              endedAt: Date.now(),
            },
      );
    case 'session.end':
      return session.status === 'running'
        ? { ...session, status: event.status, endedAt: Date.now() }
        : session;
    default:
      return session;
  }
}
