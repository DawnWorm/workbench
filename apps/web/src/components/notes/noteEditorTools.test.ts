import assert from 'node:assert/strict';
import { applyEditorAction, embedFence, insertEmbed } from './noteEditorTools';

// 行内包裹：有选区时保留原文并选中
{
  const res = applyEditorAction('hello world', { start: 6, end: 11 }, 'bold');
  assert.equal(res.text, 'hello **world**');
  assert.deepEqual(res.selection, { start: 8, end: 13 });
}

// 行内包裹：无选区时插入占位文字并选中，便于覆盖输入
{
  const res = applyEditorAction('', { start: 0, end: 0 }, 'italic');
  assert.equal(res.text, '*斜体文字*');
  assert.deepEqual(res.selection, { start: 1, end: 5 });
}

// 行前缀：选区覆盖多行时逐行加前缀
{
  const res = applyEditorAction('第一行\n第二行', { start: 0, end: 7 }, 'quote');
  assert.equal(res.text, '> 第一行\n> 第二行');
}

// 行前缀：已全部带前缀时移除（切换语义）
{
  const res = applyEditorAction('> 引用', { start: 0, end: 0 }, 'quote');
  assert.equal(res.text, '引用');
}

// 标题前缀同理
{
  const res = applyEditorAction('标题', { start: 0, end: 0 }, 'h2');
  assert.equal(res.text, '## 标题');
}

// 有序列表：逐行编号；再次应用移除编号
{
  const once = applyEditorAction('a\nb', { start: 0, end: 3 }, 'ol');
  assert.equal(once.text, '1. a\n2. b');
  const twice = applyEditorAction(once.text, { start: 0, end: once.text.length }, 'ol');
  assert.equal(twice.text, 'a\nb');
}

// 任务列表
{
  const res = applyEditorAction('待办', { start: 0, end: 0 }, 'task');
  assert.equal(res.text, '- [ ] 待办');
}

// 表格：插入块并保证前后空行
{
  const res = applyEditorAction('正文', { start: 2, end: 2 }, 'table');
  assert.ok(res.text.startsWith('正文\n\n| 列 1 |'));
  assert.ok(res.text.includes('| --- | --- | --- |'));
  assert.equal(res.selection.start, res.text.length);
}

// 分隔线
{
  const res = applyEditorAction('a', { start: 1, end: 1 }, 'divider');
  assert.equal(res.text, 'a\n\n---');
}

// 链接
{
  const res = applyEditorAction('', { start: 0, end: 0 }, 'link');
  assert.equal(res.text, '[链接文字](https://)');
}

// 代码块：有选区时保留选中内容并用围栏包裹（不替换）
{
  const res = applyEditorAction('前文\nconst a = 1;\nconst b = 2;\n后文', { start: 3, end: 28 }, 'codeblock');
  assert.equal(res.text, '前文\n\n```\nconst a = 1;\nconst b = 2;\n```\n\n后文');
  assert.equal(res.text.slice(res.selection.start, res.selection.end), 'const a = 1;\nconst b = 2;');
}

// 代码块：无选区时插入空块，光标在块内
{
  const res = applyEditorAction('', { start: 0, end: 0 }, 'codeblock');
  assert.equal(res.text, '```\n\n```');
  assert.deepEqual(res.selection, { start: 4, end: 4 });
}

// 嵌入围栏：与 embedParser 的键值格式一致
assert.equal(embedFence('tool', 't-1', '构建工具'), '```wb-tool\nid=t-1\nname=构建工具\n```');
assert.equal(embedFence('pipeline', 'p-1', '发布'), '```wb-pipeline\nid=p-1\nname=发布\n```');

// 插入嵌入：块级插入，前后留空行
{
  const res = insertEmbed('说明文字', { start: 4, end: 4 }, 'tool', 't-1', '构建工具');
  assert.equal(res.text, '说明文字\n\n```wb-tool\nid=t-1\nname=构建工具\n```');
}

console.log('noteEditorTools.test: OK');
