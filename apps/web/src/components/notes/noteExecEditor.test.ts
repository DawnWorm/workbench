import assert from 'node:assert/strict';
import type { NoteExecUnit } from '@workbench/shared';
import {
  listExecUnitVariants,
  materializeEntityBody,
  removeExecUnit,
  stripExecComments,
  upsertExecUnit,
} from './noteExecEditor';

const unit: NoteExecUnit = {
  id: 'e1',
  kind: 'code',
  condition: { type: 'platform', value: 'any' },
  language: 'python',
  line: 0,
};

// 插入：块外正文不变
{
  const body = '# 标题\n\n正文';
  const next = upsertExecUnit(body, unit, { any: 'print(1)' });
  assert.ok(next.startsWith('# 标题\n\n正文\n\n'));
  assert.ok(next.includes('<!-- wb-exec id=e1 condition=platform:any lang=python -->'));
  assert.ok(next.includes('```python\nprint(1)\n```'));
}

// 多平台变体：按 通用/Win/Mac/Linux 顺序
{
  const next = upsertExecUnit('正文', unit, { win: 'print("win")', any: 'print("any")' });
  const anyIdx = next.indexOf('condition=platform:any');
  const winIdx = next.indexOf('condition=platform:win');
  assert.ok(anyIdx >= 0 && winIdx > anyIdx);
  assert.equal(next.match(/wb-exec/g)?.length, 2);
}

// 更新：同 id 原位替换，块外内容不变
{
  const body = '前置\n\n<!-- wb-exec id=e1 condition=platform:any lang=python -->\n```python\nold\n```\n\n后置';
  const next = upsertExecUnit(body, unit, { any: 'new' });
  assert.ok(next.startsWith('前置\n\n'));
  assert.ok(next.endsWith('\n\n后置'));
  assert.ok(next.includes('new'));
  assert.ok(!next.includes('old'));
  assert.equal(next.match(/wb-exec/g)?.length, 1);
}

// 删除：块外内容保留，junction 规整为一个空行
{
  const body = '前置\n\n<!-- wb-exec id=e1 condition=platform:any lang=python -->\n```python\n1\n```\n\n后置';
  const next = removeExecUnit(body, 'e1');
  assert.equal(next, '前置\n\n后置');
}

// 读取各平台变体
{
  const body = [
    '<!-- wb-exec id=e2 condition=platform:any lang=python -->',
    '```python',
    'print(1)',
    '```',
    '',
    '<!-- wb-exec id=e2 condition=platform:win lang=python -->',
    '```python',
    'print(2)',
    '```',
    '',
    '<!-- wb-exec id=e3 condition=platform:any entity=tool:t-1 -->',
    '**构建** — 说明',
  ].join('\n');
  const variants = listExecUnitVariants(body, 'e2');
  assert.equal(variants.any, 'print(1)');
  assert.equal(variants.win, 'print(2)');
  assert.equal(variants.mac, undefined);
  const entity = listExecUnitVariants(body, 'e3');
  assert.equal(entity.any, '**构建** — 说明');
}

// 清空变体等价于删除
{
  const body = '前置\n\n<!-- wb-exec id=e1 condition=platform:any lang=python -->\n```python\n1\n```\n\n后置';
  assert.equal(upsertExecUnit(body, unit, {}), '前置\n\n后置');
}

// 光标位置插入：新块落在指定偏移处，前后正文保留
{
  const body = '第一段\n\n第二段';
  const offset = body.indexOf('第二段');
  const next = upsertExecUnit(body, unit, { any: 'print(1)' }, offset);
  const blockIdx = next.indexOf('<!-- wb-exec');
  assert.ok(blockIdx > next.indexOf('第一段'));
  assert.ok(blockIdx < next.indexOf('第二段'));
  assert.ok(next.includes('print(1)'));
}

// 实体物化：名称 / 描述 / 步骤标题（无空行，保证解析器整块消费）
{
  const text = materializeEntityBody('构建工具', '打包并发布', ['准备', '构建']);
  assert.equal(text, '### 构建工具\n打包并发布\n- 准备\n- 构建');
  assert.equal(materializeEntityBody('只有名称'), '### 只有名称');
}

// 实体单元写入：多段内容去除空行后仍落在同一可读块内
{
  const entityUnit: NoteExecUnit = {
    id: 't1',
    kind: 'tool',
    condition: { type: 'platform', value: 'any' },
    entityId: 'tool-1',
    entityName: '构建',
    line: 0,
  };
  const body = upsertExecUnit('正文', entityUnit, { any: '### 构建\n\n说明\n\n- 步骤' });
  assert.ok(body.includes('entity=tool:tool-1'));
  assert.ok(body.includes('name="构建"'));
  const variants = listExecUnitVariants(body, 't1');
  assert.equal(variants.any, '### 构建\n说明\n- 步骤');
}

// 预览渲染：wb-exec 机器注释整行去除，正文保留
{
  const body = [
    '## 更新代码',
    '',
    '<!-- wb-exec id=u1 condition=platform:any entity=tool:t1 name="更新" -->',
    '### 更新',
    '说明文字',
    '- 更新代码',
  ].join('\n');
  const cleaned = stripExecComments(body);
  assert.ok(!cleaned.includes('wb-exec'));
  assert.ok(cleaned.includes('### 更新'));
  assert.ok(cleaned.includes('说明文字'));
}

console.log('noteExecEditor.test: OK');
