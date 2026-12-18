import assert from 'node:assert/strict';
import type { NoteExecSession } from '@workbench/shared';
import { applyNoteExecEvent, belongsToSession } from './noteExecEvents';

function baseSession(): NoteExecSession {
  return {
    id: 's1',
    noteId: 'n1',
    noteName: 'note',
    mode: 'all',
    status: 'running',
    onFail: 'abort',
    platform: 'win',
    startedAt: 1,
    units: [
      {
        unitId: 'u1',
        kind: 'code',
        label: 'u1',
        status: 'pending',
        output: '',
        exitCode: null,
      },
    ],
  };
}

// 过滤：noteId + sessionId 同时匹配
{
  const session = baseSession();
  assert.equal(
    belongsToSession(session, { type: 'session.end', noteId: 'n1', sessionId: 's1', status: 'done' }),
    true,
  );
  assert.equal(
    belongsToSession(session, { type: 'session.end', noteId: 'n2', sessionId: 's1', status: 'done' }),
    false,
  );
  assert.equal(
    belongsToSession(session, { type: 'session.end', noteId: 'n1', sessionId: 's2', status: 'done' }),
    false,
  );
}

// 正常事件序列：start → log → end
{
  let session = baseSession();
  session = applyNoteExecEvent(session, {
    type: 'unit.start',
    noteId: 'n1',
    sessionId: 's1',
    unitId: 'u1',
    index: 0,
    total: 1,
  });
  assert.equal(session.units[0].status, 'running');
  assert.ok(session.units[0].startedAt);

  session = applyNoteExecEvent(session, {
    type: 'unit.log',
    noteId: 'n1',
    sessionId: 's1',
    unitId: 'u1',
    chunk: 'hello',
  });
  session = applyNoteExecEvent(session, {
    type: 'unit.log',
    noteId: 'n1',
    sessionId: 's1',
    unitId: 'u1',
    chunk: ' world',
  });
  assert.equal(session.units[0].output, 'hello world');

  session = applyNoteExecEvent(session, {
    type: 'unit.end',
    noteId: 'n1',
    sessionId: 's1',
    unitId: 'u1',
    status: 'done',
    exitCode: 0,
  });
  assert.equal(session.units[0].status, 'done');
  assert.equal(session.units[0].exitCode, 0);

  session = applyNoteExecEvent(session, {
    type: 'session.end',
    noteId: 'n1',
    sessionId: 's1',
    status: 'done',
  });
  assert.equal(session.status, 'done');
}

// 乱序：终态后到达的 start / log 不改变状态与输出；重复 session.end 不覆盖
{
  let session = baseSession();
  session = applyNoteExecEvent(session, {
    type: 'unit.end',
    noteId: 'n1',
    sessionId: 's1',
    unitId: 'u1',
    status: 'failed',
    exitCode: 1,
    error: 'boom',
  });
  const ended = session.units[0];
  session = applyNoteExecEvent(session, {
    type: 'unit.log',
    noteId: 'n1',
    sessionId: 's1',
    unitId: 'u1',
    chunk: 'late',
  });
  session = applyNoteExecEvent(session, {
    type: 'unit.start',
    noteId: 'n1',
    sessionId: 's1',
    unitId: 'u1',
    index: 0,
    total: 1,
  });
  assert.equal(session.units[0].status, 'failed');
  assert.equal(session.units[0].output, '');
  assert.equal(session.units[0].error, 'boom');
  assert.equal(session.units[0].endedAt, ended.endedAt);

  session = applyNoteExecEvent(session, {
    type: 'session.end',
    noteId: 'n1',
    sessionId: 's1',
    status: 'failed',
  });
  const firstEnd = session.endedAt;
  session = applyNoteExecEvent(session, {
    type: 'session.end',
    noteId: 'n1',
    sessionId: 's1',
    status: 'cancelled',
  });
  assert.equal(session.status, 'failed');
  assert.equal(session.endedAt, firstEnd);
}

// 未知单元事件：不产生错位输出
{
  const session = baseSession();
  const next = applyNoteExecEvent(session, {
    type: 'unit.log',
    noteId: 'n1',
    sessionId: 's1',
    unitId: 'nope',
    chunk: 'x',
  });
  assert.equal(next.units[0].output, '');
  assert.equal(next.units.length, 1);
}

// 快照恢复：已结束快照 + 迟到事件保持终态
{
  const restored = baseSession();
  restored.status = 'done';
  restored.endedAt = 100;
  restored.units[0] = {
    ...restored.units[0],
    status: 'done',
    output: 'ok',
    exitCode: 0,
    endedAt: 90,
  };
  const next = applyNoteExecEvent(restored, {
    type: 'session.end',
    noteId: 'n1',
    sessionId: 's1',
    status: 'failed',
  });
  assert.equal(next.status, 'done');
  assert.equal(next.endedAt, 100);
  assert.equal(next.units[0].output, 'ok');
}

console.log('useNoteExec.test: OK');
