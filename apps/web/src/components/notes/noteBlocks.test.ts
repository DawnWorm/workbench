import assert from 'node:assert/strict';
import {
  renderedOffsetToSource,
  replaceBlock,
  splitBlocks,
  stripMarkdownMarkers,
  withDefinitions,
} from './noteBlocks';

// 两段落：切块与偏移量
{
  const md = '第一段\n\n第二段';
  const { blocks } = splitBlocks(md);
  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks.map((b) => b.text), ['第一段', '第二段']);
  assert.deepEqual(blocks.map((b) => b.kind), ['text', 'text']);
  // 只替换首块，其余字节不动
  assert.equal(replaceBlock(md, blocks[0], '第一段落'), '第一段落\n\n第二段');
}

// 围栏内部空行不切块
{
  const md = 'a\n\n```js\n\nx\n```\n\nb';
  const { blocks } = splitBlocks(md);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[1].kind, 'fence');
  assert.equal(blocks[1].text, '```js\n\nx\n```');
  assert.equal(blocks[2].text, 'b');
}

// 表格识别
{
  const { blocks } = splitBlocks('| a | b |\n| --- | --- |\n| 1 | 2 |');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].kind, 'table');
}

// 松散列表的缩进续行并入同一块
{
  const { blocks } = splitBlocks('- a\n\n  b\n\nc');
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].text, '- a\n\n  b');
  assert.equal(blocks[1].text, 'c');
}

// 定义行抽取：文本块生效，围栏内不抽取
{
  const md = '正文 [主页][home]\n\n[home]: https://e.test\n\n```\n[fake]: x\n```';
  const { definitions } = splitBlocks(md);
  assert.deepEqual(definitions, ['[home]: https://e.test']);
}

// 定义行前置
assert.equal(withDefinitions('正文', []), '正文');
assert.equal(withDefinitions('正文', ['[a]: b']), '[a]: b\n\n正文');

// 去标记
assert.equal(stripMarkdownMarkers('## 标题'), '标题');
assert.equal(stripMarkdownMarkers('**加粗** 和 [链接](https://x)'), '加粗 和 链接');
assert.equal(stripMarkdownMarkers('| --- | --- |'), '');
assert.equal(stripMarkdownMarkers('- [ ] 待办'), '待办');
assert.equal(stripMarkdownMarkers('> 引用'), '引用');

// 渲染偏移 → 源码偏移（行内比例 + 边界归属下一行）
{
  const block = '## 标题\n正文';
  assert.equal(renderedOffsetToSource(block, 0), 0);
  assert.equal(renderedOffsetToSource(block, 1), 3);
  assert.equal(renderedOffsetToSource(block, 2), 6);
}

// 围栏标记行不占可见文本：点击代码块首字符落在代码行
assert.equal(renderedOffsetToSource('```js\ncode\n```', 0), 6);

console.log('noteBlocks.test: OK');
