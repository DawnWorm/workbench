/**
 * 遍历兜底 Provider 单测（优化项）：隐藏目录/依赖目录跳过、缓存 TTL、类型过滤，
 * 以及 Windows Everything CLI 缺失时的能力提示。
 * 运行：pnpm --filter @workbench/server exec tsx test/search.walk.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WalkNameProvider } from '../src/search/walk-name.provider.js';
import { NativeNameProvider } from '../src/search/native-name.provider.js';
import { which } from '../src/services/runtime.detector.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-search-walk-'));
fs.mkdirSync(path.join(root, '.hidden'), { recursive: true });
fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
fs.writeFileSync(path.join(root, 'visible.txt'), 'visible');
fs.writeFileSync(path.join(root, '.hidden', 'secret.txt'), 'secret');
fs.writeFileSync(path.join(root, 'node_modules', 'pkg.txt'), 'pkg');
fs.writeFileSync(path.join(root, 'sub', 'deep.md'), '# deep');

const opts = { limit: 20, timeoutMs: 5000 };

// ============================================================
// 1. 隐藏目录 / 依赖目录跳过；正常文件可命中
// ============================================================
{
  const walk = new WalkNameProvider({ concurrency: 4 });
  const visible = await walk.search([root], ['visible'], opts);
  assert.ok(visible.hits.some((h) => h.name === 'visible.txt'), '正常文件命中');

  const hidden = await walk.search([root], ['secret'], opts);
  assert.equal(hidden.hits.length, 0, '隐藏目录（.hidden）被跳过');

  const dep = await walk.search([root], ['pkg'], opts);
  assert.equal(dep.hits.length, 0, 'node_modules 被跳过');

  const deep = await walk.search([root], ['deep'], opts);
  assert.ok(deep.hits.some((h) => h.name === 'deep.md'), '子目录文件命中');

  const typed = await walk.search([root], ['deep'], { ...opts, types: ['code'] });
  assert.equal(typed.hits.length, 0, '类型过滤生效（md 属于 text）');
}

// ============================================================
// 2. 缓存 TTL：TTL 内新增文件不出现，过期后重新扫描
// ============================================================
{
  const cached = new WalkNameProvider({ ttlMs: 60_000 });
  await cached.search([root], ['visible'], opts);
  fs.writeFileSync(path.join(root, 'newfile.txt'), 'new');
  const withinTtl = await cached.search([root], ['newfile'], opts);
  assert.equal(withinTtl.hits.length, 0, 'TTL 内使用缓存');

  const fresh = new WalkNameProvider({ ttlMs: 0 });
  const afterTtl = await fresh.search([root], ['newfile'], opts);
  assert.ok(afterTtl.hits.some((h) => h.name === 'newfile.txt'), 'TTL 过期后重新扫描命中');
}

// ============================================================
// 3. Windows 原生 Provider：无 es.exe 时给出 Everything 提示
// ============================================================
{
  if (!which('es')) {
    const native = new NativeNameProvider('win');
    const status = await native.available();
    assert.equal(status.ok, false);
    assert.match(status.reason ?? '', /Everything/);
  }
}

// ============================================================
// 4. Windows 原生 Provider：手动关联的 es.exe 优先于自动探测
// ============================================================
{
  const es = path.join(root, 'es.exe');
  fs.writeFileSync(es, 'stub');
  const native = new NativeNameProvider('win', { esPath: () => es });
  const status = await native.available();
  assert.equal(status.ok, true, '手动关联后不再依赖 which(es)');
}

console.log('search.walk.test.ts: OK');
