import assert from 'node:assert/strict';
import { parseEmbedFence } from './embedParser';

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

console.log('embedParser.test: OK');
