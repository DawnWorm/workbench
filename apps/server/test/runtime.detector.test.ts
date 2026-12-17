import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import util from 'node:util';

const require = createRequire(import.meta.url);
// 直接改 node:child_process 的真实导出对象，确保被测模块拿到的就是桩
const cpMod = require('node:child_process') as typeof import('node:child_process');

// 探针桩：记录每次 spawn 的探针命令，统一返回 node 版本号（不启动真实子进程）
const probeCalls: string[][] = [];
const fakeExecFile = ((file: string, args: string[], _opts: unknown, cb: (err: Error | null, stdout: string, stderr: string) => void) => {
  probeCalls.push([file, ...args]);
  cb(null, 'v20.0.0\n', '');
  return {};
}) as unknown as typeof cpMod.execFile;
// promisify(execFile) 走自定义实现，与真实 execFile 一样返回 { stdout, stderr }
(fakeExecFile as unknown as Record<symbol, unknown>)[util.promisify.custom] = async (file: string, args: string[]) => {
  probeCalls.push([file, ...args]);
  return { stdout: 'v20.0.0\n', stderr: '' };
};
cpMod.execFile = fakeExecFile;

// 必须在桩生效后再加载被测模块（其模块级 promisify(execFile) 捕获到桩）
const detector = await import('../src/services/runtime.detector.js');

async function main(): Promise<void> {
  const originalPath = process.env.PATH;
  const originalStatSync = fs.statSync;
  try {
    // ---- which 缓存 ----
    let scans = 0;
    (fs as unknown as { statSync: unknown }).statSync = () => {
      scans += 1;
      return { isFile: () => true, mode: 0o755 };
    };
    process.env.PATH = ['/fake-a', '/fake-b'].join(path.delimiter);
    detector.clearWhichCache();

    const hit1 = detector.which('fake-cmd');
    const hit2 = detector.which('fake-cmd');
    assert.ok(hit1 && hit2, '应命中 PATH 扫描结果');
    assert.equal(hit1, hit2);
    assert.equal(scans, 1, '相邻两次 which 只扫描一次');

    detector.clearWhichCache();
    detector.which('fake-cmd');
    assert.equal(scans, 2, 'clearWhichCache 后重新扫描');

    // 失败结果同样缓存
    let misses = 0;
    (fs as unknown as { statSync: unknown }).statSync = () => {
      misses += 1;
      throw new Error('not found');
    };
    detector.clearWhichCache();
    assert.equal(detector.which('missing-cmd'), undefined);
    const missesAfterFirst = misses;
    assert.ok(missesAfterFirst > 0, '首次未命中应扫描');
    assert.equal(detector.which('missing-cmd'), undefined);
    assert.equal(misses, missesAfterFirst, '失败结果命中缓存，不再扫描');

    // ---- detectInterpreter 缓存 ----
    (fs as unknown as { statSync: unknown }).statSync = originalStatSync;
    process.env.PATH = originalPath;
    detector.clearWhichCache();
    detector.clearDetectCache();
    probeCalls.length = 0;

    const first = await detector.detectInterpreter('node', { preferred: 'node' });
    assert.ok(first, '应探测到 node');
    assert.equal(probeCalls.length, 1, '首次探测 spawn 一次探针');

    const second = await detector.detectInterpreter('node', { preferred: 'node' });
    assert.deepEqual(second, first, '命中缓存返回克隆结果');
    assert.equal(probeCalls.length, 1, '同键重复调用不再 spawn 探针');

    // 不同 scriptPath 目录不互相命中（缓存键含脚本目录）
    await detector.detectInterpreter('node', { preferred: 'node', scriptPath: path.join('/proj-a', 'x.js') });
    await detector.detectInterpreter('node', { preferred: 'node', scriptPath: path.join('/proj-b', 'y.js') });
    assert.equal(probeCalls.length, 3, '不同脚本目录各自探测一次');

    // 刷新缓存后重新探测
    detector.clearDetectCache();
    await detector.detectInterpreter('node', { preferred: 'node' });
    assert.equal(probeCalls.length, 4, 'clearDetectCache 后重新探测');

    // 探测失败结果也缓存
    detector.clearDetectCache();
    probeCalls.length = 0;
    assert.equal(await detector.detectInterpreter('python', { preferred: 'no-such-python' }), undefined);
    const failedProbes = probeCalls.length;
    assert.equal(await detector.detectInterpreter('python', { preferred: 'no-such-python' }), undefined);
    assert.equal(probeCalls.length, failedProbes, '失败结果命中缓存，不再 spawn 探针');
  } finally {
    process.env.PATH = originalPath;
    (fs as unknown as { statSync: unknown }).statSync = originalStatSync;
    detector.clearWhichCache();
    detector.clearDetectCache();
  }

  console.log('runtime.detector.test: OK');
}

await main();
