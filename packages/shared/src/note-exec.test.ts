import assert from 'node:assert/strict';
import { currentExecPlatform, execUnitKey, parseNoteExecUnits } from './note-exec';

// 平台映射
assert.equal(currentExecPlatform('win32'), 'win');
assert.equal(currentExecPlatform('darwin'), 'mac');
assert.equal(currentExecPlatform('linux'), 'linux');
assert.equal(currentExecPlatform('freebsd'), 'linux');

// 单平台代码单元 + 分段边界
{
  const body = [
    '# 标题',
    '',
    '<!-- wb-exec id=e1 condition=platform:any lang=python -->',
    '```python',
    'print(1)',
    '```',
    '',
    '结尾',
  ].join('\n');
  const res = parseNoteExecUnits(body, 'win');
  assert.equal(res.units.length, 1);
  assert.equal(res.units[0].kind, 'code');
  assert.equal(res.units[0].language, 'python');
  assert.equal(res.units[0].code, 'print(1)');
  assert.equal(res.selected.length, 1);
  assert.deepEqual(res.segments.map((s) => s.type), ['markdown', 'unit', 'markdown']);
  const first = res.segments[0];
  assert.equal(first.type, 'markdown');
  if (first.type === 'markdown') assert.ok(!first.text.includes('wb-exec'));
}

// 多平台合并：同一 id 只占一个单元、一个位置
{
  const body = [
    '<!-- wb-exec id=e2 condition=platform:win lang=shell -->',
    '```shell',
    'echo win',
    '```',
    '',
    '<!-- wb-exec id=e2 condition=platform:mac lang=shell -->',
    '```shell',
    'echo mac',
    '```',
  ].join('\n');
  const mac = parseNoteExecUnits(body, 'mac');
  assert.equal(mac.units.length, 1);
  assert.equal(mac.units[0].code, 'echo mac');
  assert.equal(mac.segments.filter((s) => s.type === 'unit').length, 1);
  assert.ok(!mac.segments.some((s) => s.type === 'markdown' && s.text.includes('echo win')));

  const linux = parseNoteExecUnits(body, 'linux');
  assert.equal(linux.selected.length, 0);
  assert.deepEqual(linux.skipped, [{ id: 'e2', reason: 'platform-missing' }]);
  const unitSeg = linux.segments.find((s) => s.type === 'unit');
  assert.ok(unitSeg && unitSeg.type === 'unit' && unitSeg.state === 'skipped');
}

// 平台覆盖通用兜底
{
  const body = [
    '<!-- wb-exec id=e3 condition=platform:any lang=js -->',
    '```js',
    '1',
    '```',
    '',
    '<!-- wb-exec id=e3 condition=platform:win lang=js -->',
    '```js',
    '2',
    '```',
  ].join('\n');
  assert.equal(parseNoteExecUnits(body, 'linux').units[0].code, '1');
  assert.equal(parseNoteExecUnits(body, 'win').units[0].code, '2');
}

// 未知条件 / 非法属性：不产生单元、不抛错
{
  const body = [
    '<!-- wb-exec id=x1 condition=os:linux lang=python -->',
    '```python',
    '1',
    '```',
    '',
    '<!-- wb-exec condition=platform:any lang=python -->',
    '```python',
    '2',
    '```',
    '',
    '<!-- wb-exec id=x3 condition=platform:any -->',
  ].join('\n');
  const res = parseNoteExecUnits(body, 'win');
  assert.equal(res.units.length, 0);
  assert.equal(res.skipped.length, 3);
  assert.deepEqual(
    res.skipped.map((s) => s.reason),
    ['unknown-condition', 'invalid', 'invalid'],
  );
  assert.ok(res.segments.every((s) => s.type === 'markdown'));
}

// 兼容无注释的 wb-tool / wb-pipeline 围栏
{
  const body = [
    '```wb-tool',
    'id=t-1',
    'name=构建工具',
    '```',
    '',
    '```wb-pipeline',
    'id=p-1',
    'name=发布',
    '```',
  ].join('\n');
  const res = parseNoteExecUnits(body, 'win');
  assert.equal(res.units.length, 2);
  assert.equal(res.units[0].kind, 'tool');
  assert.equal(res.units[0].entityId, 't-1');
  assert.equal(res.units[1].kind, 'pipeline');
  assert.equal(res.units[1].entityId, 'p-1');
  assert.equal(res.selected.length, 2);
}

// 实体单元：可读块被消费，不进入 markdown 段
{
  const body = [
    '<!-- wb-exec id=e5 condition=platform:any entity=tool:t-1 -->',
    '**构建** — 说明文字',
    '',
    '后续正文',
  ].join('\n');
  const res = parseNoteExecUnits(body, 'win');
  assert.equal(res.units[0].kind, 'tool');
  assert.equal(res.units[0].entityId, 't-1');
  const markdown = res.segments.filter((s) => s.type === 'markdown').map((s) => (s.type === 'markdown' ? s.text : ''));
  assert.deepEqual(markdown, ['后续正文']);
}

// 行序：与正文出现顺序一致
{
  const body = [
    '<!-- wb-exec id=a condition=platform:any lang=python -->',
    '```python',
    '1',
    '```',
    '',
    '```wb-tool',
    'id=b',
    'name=B',
    '```',
    '',
    '<!-- wb-exec id=c condition=platform:any lang=python -->',
    '```python',
    '3',
    '```',
  ].join('\n');
  const res = parseNoteExecUnits(body, 'linux');
  assert.deepEqual(res.units.map((u) => u.id), ['a', 'b', 'c']);
  assert.equal(execUnitKey(res.units[0]), 'code:a');
  assert.equal(execUnitKey(res.units[1]), 'tool:b');
}

// 畸形输入不抛错
{
  assert.deepEqual(parseNoteExecUnits('', 'win').units, []);
  assert.doesNotThrow(() => parseNoteExecUnits('```\nunclosed', 'win'));
  const noFence = parseNoteExecUnits('<!-- wb-exec id=z condition=platform:any lang=python -->\n没有围栏', 'win');
  assert.equal(noFence.units.length, 1);
  assert.equal(noFence.units[0].code, '');
}

console.log('note-exec.test: OK');
