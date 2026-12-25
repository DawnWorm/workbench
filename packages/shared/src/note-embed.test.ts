/**
 * 增强 Markdown 嵌入围栏解析器单测（无测试框架，按仓库既有约定用 node:assert 直跑）。
 *
 * 运行：pnpm --filter @workbench/server exec tsx ../../packages/shared/src/note-embed.test.ts
 * 覆盖：parseEmbedFence / serializeEmbedFence / replaceEmbedFence / scanEmbedFences。
 */
import assert from 'node:assert/strict';
import {
  parseEmbedFence,
  replaceEmbedFence,
  scanEmbedFences,
  serializeEmbedFence,
} from './note-embed';

// ---------- parseEmbedFence：语言与必填 ----------
assert.equal(parseEmbedFence('js', 'id=a'), null);
assert.equal(parseEmbedFence('', 'id=a'), null);
assert.equal(parseEmbedFence('wb-tool', ''), null);
assert.equal(parseEmbedFence('wb-tool', 'executable=true\ncollapsed=true'), null);
assert.equal(parseEmbedFence('wb-pipeline', 'id=\nname='), null);

// ---------- parseEmbedFence：id/name 同时存在、布尔、注释与空行 ----------
{
  const spec = parseEmbedFence(
    'wb-tool',
    ['# 注释行', '', 'ID= tool-1 ', 'name=构建工具', 'executable=true', 'collapsed=true', 'unknown=x'].join(
      '\n',
    ),
  );
  assert.deepEqual(spec, {
    kind: 'tool',
    id: 'tool-1',
    name: '构建工具',
    executable: true,
    collapsed: true,
  });
  assert.ok(spec && !('content' in spec));
}
{
  const spec = parseEmbedFence('wb-pipeline', 'id=p1\nexecutable=false\ncollapsed=yes');
  assert.deepEqual(spec, {
    kind: 'pipeline',
    id: 'p1',
    name: undefined,
    executable: false,
    collapsed: false,
  });
}
// 仅有 name（无 id）
{
  const spec = parseEmbedFence('wb-tool', 'name=仅名称');
  assert.equal(spec?.kind, 'tool');
  assert.equal(spec?.id, undefined);
  assert.equal(spec?.name, '仅名称');
}

// ---------- parseEmbedFence：`---` 分隔本地内容 / CRLF ----------
{
  const raw = ['id=t1', 'executable=true', '---', '# 本地标题', '', '正文内容', '---', '后半段'].join('\r\n');
  const spec = parseEmbedFence('wb-tool', raw);
  assert.equal(spec?.id, 't1');
  assert.equal(spec?.executable, true);
  // 分隔符后的内容整体保留（后续 --- 属于内容）
  assert.equal(spec?.content, '# 本地标题\n\n正文内容\n---\n后半段');
}
// 分隔符后为空 → 不产生 content 字段
{
  const spec = parseEmbedFence('wb-tool', 'id=t1\n---\n   \n');
  assert.ok(spec && !('content' in spec));
}
// 分隔符在注释行中不生效（只认 trim 后整行等于 ---）
{
  const spec = parseEmbedFence('wb-tool', 'id=t1\n# ---\nname=名称');
  assert.equal(spec?.name, '名称');
  assert.ok(spec && !('content' in spec));
}

// ---------- serializeEmbedFence：往返 / 围栏长度 / 名称换行 ----------
{
  const fence = serializeEmbedFence(
    { kind: 'tool', id: 't1', name: '名称', executable: true, collapsed: false },
    '本地内容',
  );
  assert.equal(
    fence,
    ['```wb-tool', 'id=t1', 'name=名称', 'executable=true', '---', '本地内容', '```'].join('\n'),
  );
  const parsed = parseEmbedFence('wb-tool', fence.split('\n').slice(1, -1).join('\n'));
  assert.deepEqual(parsed, {
    kind: 'tool',
    id: 't1',
    name: '名称',
    executable: true,
    collapsed: false,
    content: '本地内容',
  });
}
// 内容含三反引号 → 自动加长围栏
{
  const fence = serializeEmbedFence(
    { kind: 'pipeline', id: 'p1', executable: false, collapsed: false },
    '```js\nconsole.log(1)\n```',
  );
  const lines = fence.split('\n');
  assert.equal(lines[0], '````wb-pipeline');
  assert.equal(lines[lines.length - 1], '````');
  assert.ok(fence.includes('```js'));
}
// 名称中的换行折叠为空格
{
  const fence = serializeEmbedFence(
    { kind: 'tool', id: 't1', name: '第一行\n第二行', executable: false, collapsed: true },
    undefined,
  );
  assert.equal(
    fence,
    ['```wb-tool', 'id=t1', 'name=第一行 第二行', 'collapsed=true', '```'].join('\n'),
  );
}

// ---------- replaceEmbedFence ----------
{
  const body = [
    '# 标题',
    '',
    '```wb-tool',
    'id=t1',
    'name=工具',
    '---',
    '旧内容',
    '```',
    '',
    '结尾',
  ].join('\n');
  const raw = ['id=t1', 'name=工具', '---', '旧内容'].join('\n');
  // 更新本地内容
  const updated = replaceEmbedFence(body, 'wb-tool', raw, '新内容');
  assert.equal(
    updated,
    ['# 标题', '', '```wb-tool', 'id=t1', 'name=工具', '---', '新内容', '```', '', '结尾'].join(
      '\n',
    ),
  );
  // content undefined → 清除本地内容
  const rawWithContent = ['id=t1', 'name=工具', '---', '旧内容'].join('\n');
  const cleared = replaceEmbedFence(updated, 'wb-tool', ['id=t1', 'name=工具', '---', '新内容'].join('\n'), undefined);
  assert.equal(cleared, ['# 标题', '', '```wb-tool', 'id=t1', 'name=工具', '```', '', '结尾'].join('\n'));
  assert.ok(!cleared.includes('新内容'));
  // 未匹配的 raw → 原样返回
  assert.equal(replaceEmbedFence(body, 'wb-tool', rawWithContent.replace('旧内容', '不存在'), 'x'), body);
  assert.equal(replaceEmbedFence(body, 'wb-pipeline', raw, 'x'), body);
  // 无法解析的 raw（无 id/name）→ 原样返回
  assert.equal(replaceEmbedFence(body, 'wb-tool', 'executable=true', 'x'), body);
}
// `~~~` 围栏匹配
{
  const body = ['~~~wb-pipeline', 'id=p1', '~~~'].join('\n');
  const out = replaceEmbedFence(body, 'wb-pipeline', 'id=p1', '本地');
  assert.equal(out, ['```wb-pipeline', 'id=p1', '---', '本地', '```'].join('\n'));
}

// ---------- scanEmbedFences：反引号/波浪线、行号、忽略解析失败、非嵌入语言 ----------
{
  const body = [
    '# 标题', // 0
    '```wb-tool', // 1
    'id=t1', // 2
    'name=工具', // 3
    '---', // 4
    '本地', // 5
    '```', // 6
    '正文', // 7
    '~~~wb-pipeline', // 8
    'name=流水线', // 9
    '~~~', // 10
    '```wb-tool', // 11
    'executable=true', // 12（缺 id/name，忽略）
    '```', // 13
    '```js', // 14
    'id=not-embed', // 15
    '```', // 16
    '```wb-pipeline', // 17
    'id=p2', // 18
    '```', // 19
  ].join('\n');
  const blocks = scanEmbedFences(body);
  assert.equal(blocks.length, 3);

  assert.equal(blocks[0].language, 'wb-tool');
  assert.equal(blocks[0].startLine, 1);
  assert.equal(blocks[0].endLine, 6);
  assert.equal(blocks[0].raw, ['id=t1', 'name=工具', '---', '本地'].join('\n'));
  assert.deepEqual(blocks[0].spec, {
    kind: 'tool',
    id: 't1',
    name: '工具',
    executable: false,
    collapsed: false,
    content: '本地',
  });

  assert.equal(blocks[1].language, 'wb-pipeline');
  assert.equal(blocks[1].startLine, 8);
  assert.equal(blocks[1].endLine, 10);
  assert.equal(blocks[1].spec.name, '流水线');
  assert.equal(blocks[1].spec.id, undefined);

  assert.equal(blocks[2].language, 'wb-pipeline');
  assert.equal(blocks[2].startLine, 17);
  assert.equal(blocks[2].endLine, 19);
  assert.equal(blocks[2].spec.id, 'p2');
}

// ---------- scanEmbedFences：更长的内层围栏不提前闭合 ----------
{
  const body = [
    '````wb-tool', // 0
    'id=t1', // 1
    '---', // 2
    '```js', // 3
    'console.log(1)', // 4
    '```', // 5
    '````', // 6
    '尾部', // 7
  ].join('\n');
  const blocks = scanEmbedFences(body);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].startLine, 0);
  assert.equal(blocks[0].endLine, 6);
  assert.equal(blocks[0].raw, ['id=t1', '---', '```js', 'console.log(1)', '```'].join('\n'));
  assert.equal(blocks[0].spec.content, '```js\nconsole.log(1)\n```');
}

// ---------- scanEmbedFences：未闭合围栏 → 末行结束 ----------
{
  const body = ['正文', '```wb-tool', 'id=t1'].join('\n');
  const blocks = scanEmbedFences(body);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].startLine, 1);
  assert.equal(blocks[0].endLine, 2);
  assert.equal(blocks[0].raw, 'id=t1');
}

// ---------- scanEmbedFences：空正文 / 无围栏 / 缩进限制 ----------
assert.deepEqual(scanEmbedFences(''), []);
assert.deepEqual(scanEmbedFences('普通文本\n没有围栏'), []);
{
  // 允许最多 3 空格缩进；4 空格不识别为围栏
  const ok = scanEmbedFences(['   ```wb-tool', 'id=t1', '   ```'].join('\n'));
  assert.equal(ok.length, 1);
  assert.equal(ok[0].startLine, 0);
  assert.equal(ok[0].endLine, 2);
  const notFence = scanEmbedFences(['    ```wb-tool', 'id=t1', '    ```'].join('\n'));
  assert.deepEqual(notFence, []);
}

console.log('note-embed.test: OK');
