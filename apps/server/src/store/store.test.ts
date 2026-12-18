import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { Store, type NoteMeta } from './store.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-store-test-'));
const store = new Store(dir);

function meta(id: string, overrides: Partial<NoteMeta> = {}): NoteMeta {
  return {
    id,
    name: id,
    description: '',
    file: `${id}.md`,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

// 默认值：未设置 executable / exec_config
store.createNote(meta('n1'));
{
  const note = store.getNote('n1');
  assert.ok(note);
  assert.equal(note?.executable, false);
  assert.equal(note?.execConfig, undefined);
}

// 写入后读取一致
store.updateNote(
  meta('n1', {
    executable: true,
    execConfig: { env: { A: '1' }, timeoutMs: 1000, programArgs: ['--x'] },
  }),
);
{
  const note = store.getNote('n1');
  assert.equal(note?.executable, true);
  assert.deepEqual(note?.execConfig?.env, { A: '1' });
  assert.equal(note?.execConfig?.timeoutMs, 1000);
  assert.deepEqual(note?.execConfig?.programArgs, ['--x']);
}

// exec_config 损坏：读取不抛错，按 undefined 处理
{
  const db = new Database(path.join(dir, 'workbench.db'));
  db.prepare('UPDATE notes SET exec_config = ? WHERE id = ?').run('{broken json', 'n1');
  db.close();
  const note = store.getNote('n1');
  assert.ok(note);
  assert.equal(note?.execConfig, undefined);
  assert.equal(note?.executable, true);
}

// 幂等补列：同一目录再开一次不报错
{
  const reopened = new Store(dir);
  assert.ok(reopened.getNote('n1'));
}

// 执行日志：聚合计数、详情、跨笔记拒绝
store.createNote(meta('n2'));
const runId = 'run-1';
store.createExecRun({
  id: runId,
  noteId: 'n1',
  noteName: 'n1',
  mode: 'all',
  status: 'failed',
  onFail: 'abort',
  platform: 'win',
  startedAt: 10000,
  endedAt: 11000,
  error: 'sys:noteExecFailed',
});
store.createExecUnitRun({
  id: 'u-1',
  runId,
  unitId: 'unit1',
  kind: 'code',
  label: 'unit1',
  language: 'python',
  status: 'done',
  exitCode: 0,
  output: 'ok',
  startedAt: 10000,
  endedAt: 10500,
});
store.createExecUnitRun({
  id: 'u-2',
  runId,
  unitId: 'unit2',
  kind: 'code',
  label: 'unit2',
  language: 'python',
  status: 'failed',
  exitCode: 1,
  error: 'boom',
  output: 'bad',
  truncated: true,
  startedAt: 10500,
  endedAt: 11000,
});
{
  const list = store.listExecRuns('n1', 20);
  assert.equal(list.length, 1);
  assert.equal(list[0].unitCount, 2);
  assert.equal(list[0].failedCount, 1);
  assert.equal(list[0].status, 'failed');

  const detail = store.getExecRun('n1', runId);
  assert.ok(detail);
  assert.equal(detail?.units.length, 2);
  assert.equal(detail?.units[1].truncated, true);
  assert.equal(detail?.units[1].error, 'boom');

  // 跨笔记查询拒绝
  assert.equal(store.getExecRun('n2', runId), undefined);
}

// 保留期：只删除早于阈值的会话
store.createExecRun({
  id: 'run-old',
  noteId: 'n2',
  noteName: 'n2',
  mode: 'single',
  status: 'done',
  onFail: 'continue',
  platform: 'linux',
  startedAt: 1000,
  endedAt: 2000,
});
assert.equal(store.deleteExpiredExecRuns(5000), 1);
assert.ok(store.getExecRun('n1', runId));
assert.equal(store.getExecRun('n2', 'run-old'), undefined);

// 级联删除：删除笔记后会话与单元行清理
{
  store.deleteNote('n1');
  assert.equal(store.getExecRun('n1', runId), undefined);
  const db = new Database(path.join(dir, 'workbench.db'));
  const count = db.prepare('SELECT COUNT(*) AS c FROM note_exec_unit_runs WHERE run_id = ?').get(runId) as {
    c: number;
  };
  db.close();
  assert.equal(count.c, 0);
}

// Store 未提供 close()：临时目录在进程退出后由系统清理（WAL 句柄仍被连接持有）
try {
  fs.rmSync(dir, { recursive: true, force: true });
} catch {
  // Windows 下 SQLite 连接持有文件句柄，忽略清理失败
}
console.log('store.test: OK');
