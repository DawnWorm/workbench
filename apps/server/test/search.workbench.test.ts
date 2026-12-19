/**
 * 工作台实体检索单测（S3 验收）。
 * 运行：pnpm --filter @workbench/server exec tsx test/search.workbench.test.ts
 */
import assert from 'node:assert/strict';
import type { SearchActionKind } from '@workbench/shared';
import { searchWorkbenchDocs, type WorkbenchDoc } from '../src/search/workbench.service.js';

const ALL_ACTIONS: SearchActionKind[] = ['preview', 'open', 'execute'];

function doc(patch: Partial<WorkbenchDoc> & Pick<WorkbenchDoc, 'entity' | 'id' | 'name'>): WorkbenchDoc {
  return {
    description: '',
    actions: ALL_ACTIONS,
    ...patch,
  };
}

const docs: WorkbenchDoc[] = [
  doc({
    entity: 'module',
    id: 'm1',
    name: '前端工程',
    description: '用于启动前端',
    aliases: ['fe'],
    category: '开发',
    content: () => 'npm run dev',
  }),
  doc({
    entity: 'tool',
    id: 't1',
    name: 'Build Frontend',
    description: '构建前端',
    aliases: ['build'],
    category: '构建',
    risk: 'high',
    content: () => 'pnpm build --filter web',
  }),
  doc({
    entity: 'tool',
    id: 't2',
    name: '工作台文档',
    description: '书签',
    actions: ['preview', 'openUrl'],
    content: () => 'https://example.com/工作台 说明',
  }),
  doc({
    entity: 'pipeline',
    id: 'p1',
    name: '发布流水线',
    description: '',
    content: () => '步骤 构建\nnpm publish',
  }),
  doc({
    entity: 'note',
    id: 'n1',
    name: '毕业论文',
    description: '论文草稿',
    content: () => '这是关于工作台的前端代码的更新说明，另起一段。',
  }),
  doc({
    entity: 'note',
    id: 'n2',
    name: '环境准备',
    description: '安装攻略',
    actions: ['preview', 'open'],
    content: () => '安装 tesseract',
  }),
];

const names = (q: string, limit?: number) =>
  searchWorkbenchDocs(docs, q, limit).map((h) => `${h.entity}:${h.name}`);

// ---------- 字段命中 ----------
assert.deepEqual(names('前端').sort(), ['module:前端工程', 'note:毕业论文', 'tool:Build Frontend'].sort());
assert.deepEqual(names('fe'), ['module:前端工程']);
assert.deepEqual(names('构建'), ['tool:Build Frontend', 'pipeline:发布流水线']);
assert.deepEqual(names('example.com'), ['tool:工作台文档']);

// ---------- 命中字段标注 ----------
{
  const [hit] = searchWorkbenchDocs(docs, 'example.com');
  assert.deepEqual(hit.matchedFields, ['content']);
  assert.deepEqual(hit.actions, ['preview', 'openUrl']);
}
{
  const [hit] = searchWorkbenchDocs(docs, '前端工程');
  assert.ok(hit.matchedFields.includes('name'));
  assert.equal(hit.score, 100);
}
{
  const [hit] = searchWorkbenchDocs(docs, '构建前端');
  assert.ok(hit.matchedFields.includes('description'));
}

// ---------- 拼音：裸输入命中标题，引号包裹不触发 ----------
{
  const hits = searchWorkbenchDocs(docs, 'biyelunwen');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, '毕业论文');
  assert.ok(hits[0].matchedFields.includes('name'));
}
assert.deepEqual(names('"biyelunwen"'), []);

// ---------- 双引号精确短语 ----------
assert.deepEqual(names('"工作台的前端"'), ['note:毕业论文']);
assert.deepEqual(names('"工作台 前端"'), []);
assert.deepEqual(names('"工作台 说明"'), ['tool:工作台文档']);

// ---------- 空格 = AND ----------
assert.deepEqual(names('工作台 更新'), ['note:毕业论文']);
assert.deepEqual(names('工作台 不存在的词'), []);

// ---------- 片段与高亮区间 ----------
{
  const [hit] = searchWorkbenchDocs(docs, '更新说明');
  assert.ok(hit.snippet);
  assert.ok(hit.snippet!.text.includes('更新说明'));
  assert.ok(hit.snippet!.ranges.length > 0);
}
// 非笔记内容命中不回传片段
{
  const [hit] = searchWorkbenchDocs(docs, 'pnpm build');
  assert.equal(hit.snippet, undefined);
}

// ---------- 动作与风险 ----------
{
  const [hit] = searchWorkbenchDocs(docs, 'Build Frontend');
  assert.deepEqual(hit.actions, ['preview', 'open', 'execute']);
  assert.equal(hit.risk, 'high');
}
{
  const hits = searchWorkbenchDocs(docs, '环境准备');
  assert.deepEqual(hits[0].actions, ['preview', 'open']);
}

// ---------- 上限 ----------
{
  const many: WorkbenchDoc[] = Array.from({ length: 40 }, (_, i) =>
    doc({ entity: 'note', id: `n${i}`, name: `检索样本${i}`, description: '检索' }),
  );
  assert.equal(searchWorkbenchDocs(many, '检索').length, 30);
}

console.log('search workbench tests: OK');
