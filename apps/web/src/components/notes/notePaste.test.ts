import assert from 'node:assert/strict';
import { pickImageFiles, type ClipboardItemLike } from './notePaste';

function item(kind: string, type: string, file: File | null): ClipboardItemLike {
  return { kind, type, getAsFile: () => file };
}

function fakeFile(name: string, type: string): File {
  return new File(['x'], name, { type });
}

// 只返回图片文件：文本项与非图片文件项被过滤
{
  const png = fakeFile('a.png', 'image/png');
  const jpg = fakeFile('b.jpg', 'image/jpeg');
  const txt = fakeFile('c.txt', 'text/plain');
  const files = pickImageFiles([
    item('string', 'text/plain', null),
    item('file', 'image/png', png),
    item('file', 'text/plain', txt),
    item('file', 'image/jpeg', jpg),
  ]);
  assert.equal(files.length, 2);
  assert.deepEqual(files.map((f) => f.name), ['a.png', 'b.jpg']);
}

// 空 / 无图片：返回空数组，调用方保持默认粘贴
{
  assert.deepEqual(pickImageFiles(undefined), []);
  assert.deepEqual(pickImageFiles(null), []);
  assert.deepEqual(pickImageFiles([]), []);
  assert.deepEqual(pickImageFiles([item('string', 'text/plain', null)]), []);
}

console.log('notePaste.test OK');
