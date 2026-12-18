import assert from 'node:assert/strict';
import { resolveNoteAssetUrl, splitByRanges } from './noteMarkdown';

// 资源 URL 重写：只重写 assets/ 前缀
assert.equal(resolveNoteAssetUrl('assets/a.png'), '/api/notes/assets/a.png');
assert.equal(resolveNoteAssetUrl('https://x.test/a.png'), 'https://x.test/a.png');
assert.equal(resolveNoteAssetUrl('data:image/png;base64,xx'), 'data:image/png;base64,xx');
assert.equal(resolveNoteAssetUrl('/abs/a.png'), '/abs/a.png');
assert.equal(resolveNoteAssetUrl('assets/../a.png'), 'assets/../a.png');

// 区间切分：普通命中
{
  const parts = splitByRanges('hello world', [[6, 11]]);
  assert.deepEqual(parts, [
    { text: 'hello ', hit: false },
    { text: 'world', hit: true },
  ]);
}

// 重叠区间合并
{
  const parts = splitByRanges('abcdef', [
    [1, 3],
    [2, 4],
  ]);
  assert.deepEqual(parts, [
    { text: 'a', hit: false },
    { text: 'bcd', hit: true },
    { text: 'ef', hit: false },
  ]);
}

// 越界裁剪 + 空区间忽略（相邻区间合并）
{
  const parts = splitByRanges('abc', [
    [-5, 2],
    [2, 2],
    [2, 99],
  ]);
  assert.deepEqual(parts, [{ text: 'abc', hit: true }]);
  const merged = parts.map((p) => p.text).join('');
  assert.equal(merged, 'abc', '不丢失、不重复字符');
}

console.log('noteMarkdown.test: OK');
