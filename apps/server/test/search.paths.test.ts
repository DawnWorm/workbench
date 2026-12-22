import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clearPathCaches, isWithin, resolveAllowedPath } from '../src/search/paths.js';

async function throwsAsync(fn: () => Promise<unknown>, pattern: RegExp, label: string): Promise<void> {
  try {
    await fn();
  } catch (err) {
    assert.match((err as Error).message, pattern, label);
    return;
  }
  assert.fail(`${label}：应抛出异常`);
}

async function main(): Promise<void> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-paths-'));
  const dirA = path.join(base, 'a');
  const dirB = path.join(base, 'b');
  const outside = path.join(base, 'outside');
  for (const dir of [dirA, dirB, outside]) fs.mkdirSync(dir, { recursive: true });
  const inside = path.join(dirB, 'note.md');
  fs.writeFileSync(inside, 'x');
  const insideA = path.join(dirA, 'note.md');
  fs.writeFileSync(insideA, 'x');
  const outsideFile = path.join(outside, 'secret.md');
  fs.writeFileSync(outsideFile, 'x');

  try {
    clearPathCaches();

    // 多个允许目录都能命中
    const okA = await resolveAllowedPath(insideA, [dirA]);
    assert.equal(isWithin(okA, fs.realpathSync(dirA)), true);
    const okB = await resolveAllowedPath(inside, [dirA, dirB]);
    assert.equal(isWithin(okB, fs.realpathSync(dirB)), true);

    // 越权 / 相对路径 / 不存在
    await throwsAsync(() => resolveAllowedPath(outsideFile, [dirA, dirB]), /sys:pathOutsideAllowed/, '越权路径');
    await throwsAsync(() => resolveAllowedPath('relative/note.md', [dirA]), /sys:pathMustBeAbsolute/, '相对路径');
    await throwsAsync(
      () => resolveAllowedPath(path.join(dirA, 'missing.md'), [dirA]),
      /sys:pathNotAccessible/,
      '不存在的路径',
    );

    // 正缓存：文件删除后短 TTL 内仍按缓存命中
    clearPathCaches();
    const cachedFile = path.join(dirA, 'cached.md');
    fs.writeFileSync(cachedFile, 'x');
    await resolveAllowedPath(cachedFile, [dirA]);
    fs.unlinkSync(cachedFile);
    const stillOk = await resolveAllowedPath(cachedFile, [dirA]);
    assert.equal(stillOk, fs.realpathSync(dirA) + path.sep + 'cached.md');
    clearPathCaches();
    await throwsAsync(() => resolveAllowedPath(cachedFile, [dirA]), /sys:pathNotAccessible/, '清缓存后不可访问');

    // 负缓存：路径出现后短 TTL 内仍按失败命中
    clearPathCaches();
    const lateFile = path.join(dirA, 'late.md');
    await throwsAsync(() => resolveAllowedPath(lateFile, [dirA]), /sys:pathNotAccessible/, '负缓存首次');
    fs.writeFileSync(lateFile, 'x');
    await throwsAsync(() => resolveAllowedPath(lateFile, [dirA]), /sys:pathNotAccessible/, '负缓存命中');
    clearPathCaches();
    const lateOk = await resolveAllowedPath(lateFile, [dirA]);
    assert.equal(isWithin(lateOk, fs.realpathSync(dirA)), true);

    console.log('search.paths.test OK');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

void main();
