import assert from 'node:assert/strict';
import { currentExecPlatform, execUnitKey, parseNoteExecUnits, safeNoteInsertOffset } from './note-exec';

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


// ---------- safeNoteInsertOffset：落点在围栏 / 执行块内部时后移到块尾；有选区取选区末尾 ----------
{
  // fork 围栏（含 JSON 快照）
  const forkBody = ['# t', '', '```wb-tool', 'id=t1', 'name=x', 'mode=fork', 'unit=u1', '---', '{', '  "a": 1', '}', '```', '', '尾部正文', ''].join('\n');
  const closePos = forkBody.lastIndexOf('```');
  const afterFence = closePos + 4; // 块后空行行首
  // 落在 JSON 内部 / 围栏行尾 → 后移到块后
  assert.equal(safeNoteInsertOffset(forkBody, forkBody.indexOf('"a": 1') + 2), afterFence);
  assert.equal(safeNoteInsertOffset(forkBody, closePos + 2), afterFence);
  // 块首与块后位置保持不变
  assert.equal(safeNoteInsertOffset(forkBody, forkBody.indexOf('```wb-tool')), forkBody.indexOf('```wb-tool'));
  assert.equal(safeNoteInsertOffset(forkBody, afterFence), afterFence);
  // 选区内嵌：选区起点在块内、终点在块后正文末尾 → 用选区末尾
  assert.equal(safeNoteInsertOffset(forkBody, forkBody.indexOf('"a": 1'), forkBody.length), forkBody.length);

  // 普通代码围栏（带语言 / 不带语言）
  const codeBody = ['前言', '', '```bash', 'echo hi', '```', '', '后记'].join('\n');
  const codeClose = codeBody.lastIndexOf('```');
  const afterCode = codeClose + 4;
  assert.equal(safeNoteInsertOffset(codeBody, codeBody.indexOf('echo hi') + 2), afterCode);
  const plainBody = ['前言', '', '```', 'raw', '```', '', '后记'].join('\n');
  const plainClose = plainBody.lastIndexOf('```');
  assert.equal(safeNoteInsertOffset(plainBody, plainBody.indexOf('raw') + 1), plainClose + 4);

  // wb-exec 实体执行块（注释 + 可读块）
  const execBody = ['# t', '', '<!-- wb-exec id=u1 condition=platform:any entity=tool:t1 name="构建" -->', '### 构建', '说明文字', '- 步骤', '', '正文'].join('\n');
  const eLines = execBody.split('\n');
  let acc = 0;
  const starts: number[] = [];
  for (const line of eLines) {
    starts.push(acc);
    acc += line.length + 1;
  }
  const blankIdx = eLines.lastIndexOf('');
  assert.equal(safeNoteInsertOffset(execBody, execBody.indexOf('说明文字') + 1), starts[blankIdx]);
  assert.equal(safeNoteInsertOffset(execBody, starts[blankIdx]), starts[blankIdx]);
}

// ---------- 围栏来源单元 viaFence（引用态 / 派生态）；wb-exec 注释单元不带 ----------
{
  const body = [
    '```wb-tool',
    'id=t1',
    'name=构建',
    '```',
    '',
    '<!-- wb-exec id=u2 condition=platform:any entity=tool:t2 name="部署" -->',
    '### 部署',
  ].join('\n');
  const units = parseNoteExecUnits(body, 'mac').units;
  assert.equal(units.find((u) => u.id === 't1')?.viaFence, true);
  assert.equal(units.find((u) => u.id === 'u2')?.viaFence, undefined);
}


// ---------- 围栏来源单元 viaFence（引用态 / 派生态）；wb-exec 注释单元不带 ----------
{
  const body = [
    '```wb-tool',
    'id=t1',
    'name=构建',
    '```',
    '',
    '<!-- wb-exec id=u2 condition=platform:any entity=tool:t2 name="部署" -->',
    '### 部署',
  ].join('\n');
  const units = parseNoteExecUnits(body, 'mac').units;
  assert.equal(units.find((u) => u.id === 't1')?.viaFence, true);
  assert.equal(units.find((u) => u.id === 'u2')?.viaFence, undefined);
}

console.log('note-exec.test: OK');
