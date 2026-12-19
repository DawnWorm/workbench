import assert from 'node:assert/strict';
import { parseEmbedFence, replaceEmbedFence, serializeEmbedFence } from './embedParser';

// 语言映射
assert.deepEqual(parseEmbedFence('wb-tool', 'id=t1'), {
  kind: 'tool',
  id: 't1',
  name: undefined,
  executable: false,
  collapsed: false,
});
assert.equal(parseEmbedFence('wb-pipeline', 'id=p1')?.kind, 'pipeline');

// 仅 name
const byName = parseEmbedFence('wb-tool', 'name=发布前端');
assert.equal(byName?.id, undefined);
assert.equal(byName?.name, '发布前端');

// id 与 name 并存：两者都保留（加载时 id 优先）
const both = parseEmbedFence('wb-pipeline', 'id=p1\nname=发布前端');
assert.equal(both?.id, 'p1');
assert.equal(both?.name, '发布前端');

// 两者都为空 → null
assert.equal(parseEmbedFence('wb-tool', ''), null);
assert.equal(parseEmbedFence('wb-tool', '# 只有注释\n\n'), null);
assert.equal(parseEmbedFence('wb-tool', 'id=\nname=   '), null);

// 未知语言 → null
assert.equal(parseEmbedFence('javascript', 'id=t1'), null);
assert.equal(parseEmbedFence('', 'id=t1'), null);

// 布尔：仅 true 为真
const flags = parseEmbedFence('wb-tool', 'id=t1\nexecutable=true\ncollapsed=true');
assert.equal(flags?.executable, true);
assert.equal(flags?.collapsed, true);
const falseFlags = parseEmbedFence('wb-tool', 'id=t1\nexecutable=1\ncollapsed=TRUE');
assert.equal(falseFlags?.executable, false);
assert.equal(falseFlags?.collapsed, false);

// 注释、空行、未知键、缩进与 CRLF 均忽略
const messy = parseEmbedFence('wb-tool', '  # 注释\r\n\r\n  id = t9  \r\nunknown=1\r\nexecutable=false');
assert.equal(messy?.id, 't9');
assert.equal(messy?.executable, false);

// 本地二次编辑内容：--- 之后按 Markdown 保留，元数据只从 --- 之前解析
{
  const raw = 'id=t1\nname=构建\n---\n## 说明\n\n自定义内容\n\n```sh\nnpm run build\n```';
  const spec = parseEmbedFence('wb-tool', raw);
  assert.equal(spec?.id, 't1');
  assert.equal(spec?.name, '构建');
  assert.equal(spec?.content, '## 说明\n\n自定义内容\n\n```sh\nnpm run build\n```');
  // 内容中的 id= 行不会被当成元数据
  assert.equal(parseEmbedFence('wb-tool', 'id=t1\n---\nid=fake\nname=fake')?.id, 't1');
  // 分隔符后为空 → 无 content 字段
  assert.deepEqual(parseEmbedFence('wb-tool', 'id=t1\n---\n  '), {
    kind: 'tool',
    id: 't1',
    name: undefined,
    executable: false,
    collapsed: false,
  });
}

// 序列化：内容含三反引号代码块时自动用更长围栏，解析后可还原
{
  const content = '## 步骤\n\n```sh\necho hi\n```';
  const fence = serializeEmbedFence(
    { kind: 'pipeline', id: 'p1', name: '发布', executable: true, collapsed: false },
    content,
  );
  assert.ok(fence.startsWith('````wb-pipeline\n'));
  const inner = fence.split('\n').slice(1, -1).join('\n');
  const parsed = parseEmbedFence('wb-pipeline', inner);
  assert.equal(parsed?.id, 'p1');
  assert.equal(parsed?.executable, true);
  assert.equal(parsed?.content, content);
}

// 在正文中替换对应围栏（按 language + 原文匹配），其他内容不变
{
  const body = '前文\n\n```wb-tool\nid=t1\nname=构建\n```\n\n后文';
  const raw = 'id=t1\nname=构建';
  const next = replaceEmbedFence(body, 'wb-tool', raw, '本地说明');
  assert.ok(next.includes('---\n本地说明'));
  assert.ok(next.startsWith('前文\n\n'));
  assert.ok(next.endsWith('\n\n后文'));
  // 恢复原内容
  const restored = replaceEmbedFence(next, 'wb-tool', 'id=t1\nname=构建\n---\n本地说明', undefined);
  assert.equal(restored, body);
}

console.log('embedParser.test: OK');
