/**
 * OCR 队列修复验收（tasks 8.9）：
 * - 触发时序（建库成功 / 中止 / 失败）
 * - 批次循环、时间预算、shouldStop
 * - 重复触发幂等、与建库互斥、启动续跑
 * - 单文件失败不中断、no_text / failed 分类
 * 运行：pnpm --filter @workbench/server exec tsx test/search.ocr.queue.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SEARCH_INDEX_CONFIG, type SearchSettings } from '@workbench/shared';
import { OcrQueue, clampOcrConcurrency } from '../src/search/ocr/queue.js';
import type { OcrEngine } from '../src/search/ocr/types.js';
import { IndexManager } from '../src/search/index/manager.js';
import { ensureSchema, openIndexDatabase } from '../src/search/index/queries.js';
import { loadConfig } from '../src/config.js';
import type { SettingsService } from '../src/services/settings.service.js';

const mkRoot = (label: string) => fs.mkdtempSync(path.join(os.tmpdir(), `wb-ocr-${label}-`));

const settingsStub = (search: SearchSettings) =>
  ({ get: () => ({ search }) }) as unknown as SettingsService;

const searchSettings = (dir: string, overrides: Partial<SearchSettings['index']> = {}): SearchSettings => ({
  defaultDirs: [dir],
  contentEnabled: true,
  autoRefresh: false,
  index: {
    ...DEFAULT_SEARCH_INDEX_CONFIG,
    typeGroups: ['image', 'text'],
    ocr: true,
    excludes: [],
    ...overrides,
  },
});

function fakeEngine(handler: (file: string) => string | Error): OcrEngine {
  return {
    name: 'none',
    available: true,
    async recognize(file) {
      const result = handler(file);
      if (result instanceof Error) throw result;
      return [{ page: 1, text: result }];
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 8000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function makeDb(dir: string, rows: Array<{ file: string; kind?: string; state?: string; mtime?: number }>): string {
  const dbPath = path.join(dir, 'search-index.db');
  const db = openIndexDatabase(dbPath);
  ensureSchema(db);
  const insert = db.prepare(
    `INSERT INTO files(path, name, ext, kind, size, mtime, state) VALUES(?, ?, ?, ?, ?, ?, ?)`,
  );
  rows.forEach((row, index) => {
    insert.run(
      row.file,
      path.basename(row.file),
      path.extname(row.file).replace('.', '') || 'png',
      row.kind ?? 'image',
      1,
      row.mtime ?? Date.now() - index,
      row.state ?? 'ocr_pending',
    );
  });
  db.close();
  return dbPath;
}

// ============================================================
// 1. drain：批次循环 + no_text / failed 分类 + 失败不中断
// ============================================================
{
  const dir = mkRoot('drain');
  const a = path.join(dir, 'a.png');
  const b = path.join(dir, 'b.png');
  const c = path.join(dir, 'c.png');
  const dbPath = makeDb(dir, [{ file: a }, { file: b }, { file: c }]);

  const engine = fakeEngine((file) => {
    if (file === a) return 'HELLO WORKBENCH';
    if (file === b) return new Error('boom');
    return '';
  });
  const queue = new OcrQueue({ dbPath, engine, maxPages: () => 1 });
  const result = await queue.drain({ batchSize: 2, budgetMs: 60_000 });

  assert.equal(result.processed, 1, '一张图片识别成功');
  assert.equal(result.failed, 2, '空文本与异常都计入失败');
  assert.equal(result.pending, 0, '批次循环消费完待处理');
  assert.equal(result.stopped, false);

  const db = openIndexDatabase(dbPath, true);
  try {
    const states = db
      .prepare('SELECT path, state, error FROM files ORDER BY path')
      .all() as Array<{ path: string; state: string; error: string | null }>;
    const byPath = new Map(states.map((row) => [row.path, row]));
    assert.equal(byPath.get(a)?.state, 'ocr_done');
    assert.equal(byPath.get(b)?.state, 'failed');
    assert.match(byPath.get(b)?.error ?? '', /OCR 失败：boom/);
    assert.equal(byPath.get(c)?.state, 'no_text');
    assert.match(byPath.get(c)?.error ?? '', /OCR 未识别到文字/);
    const hit = db
      .prepare('SELECT COUNT(*) AS n FROM files_fts WHERE files_fts MATCH ?')
      .get('"hello"') as { n: number };
    assert.equal(hit.n, 1, '识别文本已写入 FTS');
  } finally {
    db.close();
  }
}

// ============================================================
// 2. drain：shouldStop 与时间预算
// ============================================================
{
  const dir = mkRoot('budget');
  const files = [1, 2, 3, 4].map((n) => path.join(dir, `p${n}.png`));
  const dbPath = makeDb(dir, files.map((file) => ({ file })));
  const engine = fakeEngine(() => 'TEXT');

  let batches = 0;
  const queue = new OcrQueue({ dbPath, engine, maxPages: () => 1 });
  const stopped = await queue.drain({
    batchSize: 2,
    budgetMs: 60_000,
    onBatch: () => {
      batches += 1;
    },
    shouldStop: () => batches >= 1,
  });
  assert.equal(stopped.processed, 2, '第一批处理 2 条后停止');
  assert.equal(stopped.pending, 2, '剩余 2 条待处理');
  assert.equal(stopped.stopped, true);

  const zeroBudget = await queue.drain({ batchSize: 2, budgetMs: 0 });
  assert.equal(zeroBudget.processed, 0, '时间预算为 0 时立即停止');
  assert.equal(zeroBudget.stopped, true);
}

// ============================================================
// 3. IndexManager：建库成功后自动触发、重复触发幂等、与建库互斥
// ============================================================
{
  const dataDir = mkRoot('manager-ok');
  const scope = path.join(dataDir, 'scope');
  fs.mkdirSync(scope, { recursive: true });
  fs.writeFileSync(path.join(scope, 'scan.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const engine: OcrEngine = {
    name: 'none',
    available: true,
    async recognize() {
      await gate;
      return [{ page: 1, text: 'SCANNED WORKBENCH' }];
    },
  };
  const manager = new IndexManager({
    dataDir,
    settings: settingsStub(searchSettings(scope)),
    ocr: engine,
  });

  await manager.startBuild();
  await manager.waitForIdle();
  await waitFor(() => manager.getStatus().ocr.running === true);
  assert.equal(manager.getStatus().ocr.pending, 1, '建库完成后自动开始 OCR');

  const again = manager.startOcrDrain();
  assert.equal(again.started, false, '运行中重复触发不启动第二个任务');
  assert.equal(again.running, true);

  release();
  await waitFor(() => manager.getStatus().ocr.running === false);
  const done = manager.getStatus();
  assert.equal(done.ocr.done, 1, '自动 OCR 完成一张图片');
  assert.equal(done.ocr.pending, 0);
  assert.equal(done.state, 'ready');

  // 与建库互斥：建库任务进行中不启动排空
  const blocked = manager.startBuild();
  assert.equal(manager.startOcrDrain().started, false, '建库进行中不启动 OCR');
  await blocked;
  await manager.waitForIdle();
}

// ============================================================
// 4. IndexManager：建库中止 / 失败不触发 OCR
// ============================================================
{
  const dataDir = mkRoot('manager-abort');
  const scope = path.join(dataDir, 'scope');
  fs.mkdirSync(scope, { recursive: true });
  fs.writeFileSync(path.join(scope, 'scan.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const engine = fakeEngine(() => 'TEXT');
  const manager = new IndexManager({ dataDir, settings: settingsStub(searchSettings(scope)), ocr: engine });
  const building = manager.startBuild();
  await manager.cancel();
  await building;
  await manager.waitForIdle();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(manager.getStatus().ocr.done, 0, '中止建库不启动 OCR');
  assert.equal(manager.getStatus().ocr.running, false);
}

{
  const dataDir = mkRoot('manager-fail');
  const scope = path.join(dataDir, 'scope');
  fs.mkdirSync(scope, { recursive: true });
  fs.writeFileSync(path.join(scope, 'scan.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  // 用同名目录占住临时库路径，强制建库失败
  fs.mkdirSync(path.join(dataDir, 'search-index.build.db'), { recursive: true });

  const engine = fakeEngine(() => 'TEXT');
  const manager = new IndexManager({ dataDir, settings: settingsStub(searchSettings(scope)), ocr: engine });
  await manager.startBuild();
  await manager.waitForIdle();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(manager.getStatus().state, 'failed', '建库失败状态如实返回');
  assert.equal(manager.getStatus().ocr.done, 0, '建库失败不启动 OCR');
  assert.equal(manager.getStatus().ocr.running, false);
}

// ============================================================
// 5. IndexManager：启动后遗留 ocr_pending 自动续跑
// ============================================================
{
  const dataDir = mkRoot('manager-resume');
  const pending = path.join(dataDir, 'legacy.png');
  makeDb(dataDir, [{ file: pending }]);

  const engine = fakeEngine(() => 'LEGACY TEXT');
  const manager = new IndexManager({
    dataDir,
    settings: settingsStub(searchSettings(dataDir)),
    ocr: engine,
    ocrResumeDelayMs: 5,
  });
  manager.init();
  assert.equal(manager.getStatus().ocr.pending, 1);
  await waitFor(() => manager.getStatus().ocr.done === 1);
  assert.equal(manager.getStatus().ocr.pending, 0, '启动后自动续跑消费遗留任务');
  assert.equal(manager.getStatus().ocr.running, false);
}

// ============================================================
// 6. 并发识别（tasks 8.14–8.16 / D20、D21）：默认 4、可配 1、越界夹取
// ============================================================
function countingEngine(delayMs: number, handler: (file: string) => string | Error = () => 'TEXT') {
  let inFlight = 0;
  let maxInFlight = 0;
  const engine: OcrEngine = {
    name: 'none',
    available: true,
    async recognize(file) {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        const result = handler(file);
        if (result instanceof Error) throw result;
        return [{ page: 1, text: result }];
      } finally {
        inFlight -= 1;
      }
    },
  };
  return { engine, stats: () => ({ inFlight, maxInFlight }) };
}

{
  const dir = mkRoot('concurrency');
  const files = Array.from({ length: 8 }, (_, i) => path.join(dir, `c${i}.png`));
  const dbPath = makeDb(dir, files.map((file) => ({ file })));

  // 默认并发 4
  const parallel = countingEngine(15);
  const queue = new OcrQueue({ dbPath, engine: parallel.engine, maxPages: () => 1 });
  const result = await queue.drain({ batchSize: 8, budgetMs: 60_000 });
  assert.equal(result.processed, 8);
  assert.equal(result.pending, 0);
  assert.equal(parallel.stats().maxInFlight, 4, '默认并发度为 4');

  // 并发 1：行为与串行一致
  const serialDb = makeDb(mkRoot('concurrency-1'), files.map((file) => ({ file })));
  const serial = countingEngine(5);
  const serialQueue = new OcrQueue({ dbPath: serialDb, engine: serial.engine, maxPages: () => 1, concurrency: 1 });
  const serialResult = await serialQueue.drain({ batchSize: 8, budgetMs: 60_000 });
  assert.equal(serialResult.processed, 8);
  assert.equal(serial.stats().maxInFlight, 1, 'OCR_CONCURRENCY=1 时串行处理');

  // 越界夹取：0 → 1，99 → 8
  assert.equal(clampOcrConcurrency(0), 1);
  assert.equal(clampOcrConcurrency(99), 8);
  assert.equal(clampOcrConcurrency(undefined), 4);
}

// ============================================================
// 7. 并发下的失败隔离与进度回调
// ============================================================
{
  const dir = mkRoot('concurrency-fail');
  const files = Array.from({ length: 6 }, (_, i) => path.join(dir, `f${i}.png`));
  const dbPath = makeDb(dir, files.map((file) => ({ file })));
  const engine = countingEngine(10, (file) => (file === files[2] ? new Error('boom') : 'OK TEXT'));

  const progress: Array<{ processed: number; failed: number; pending: number }> = [];
  const queue = new OcrQueue({ dbPath, engine: engine.engine, maxPages: () => 1, concurrency: 4 });
  const result = await queue.drain({
    batchSize: 6,
    budgetMs: 60_000,
    onBatch: (p) => progress.push({ processed: p.processed, failed: p.failed, pending: p.pending }),
  });

  assert.equal(result.processed, 5, '其余并发任务不受单个失败影响');
  assert.equal(result.failed, 1);
  assert.equal(result.pending, 0);
  assert.equal(progress.length, 1, '每批结束回调一次进度');
  assert.deepEqual(progress[0], { processed: 5, failed: 1, pending: 0 });

  const db = openIndexDatabase(dbPath, true);
  try {
    const states = db.prepare('SELECT path, state FROM files ORDER BY path').all() as Array<{
      path: string;
      state: string;
    }>;
    const byPath = new Map(states.map((row) => [row.path, row.state]));
    assert.equal(byPath.get(files[2]), 'failed', '异常文件标记 failed');
    assert.equal(
      states.filter((row) => row.state === 'ocr_done').length,
      5,
      '其余文件全部写入完成',
    );
  } finally {
    db.close();
  }
}

// ============================================================
// 8. 取消：等待在途识别结束，不取新行，已处理结果保留
// ============================================================
{
  const dir = mkRoot('concurrency-cancel');
  const files = Array.from({ length: 4 }, (_, i) => path.join(dir, `x${i}.png`));
  const dbPath = makeDb(dir, files.map((file) => ({ file })));

  let releaseGate: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  let inFlight = 0;
  let cancelled = false;
  const engine: OcrEngine = {
    name: 'none',
    available: true,
    async recognize() {
      inFlight += 1;
      try {
        await gate;
        return [{ page: 1, text: 'LATE TEXT' }];
      } finally {
        inFlight -= 1;
      }
    },
  };

  const queue = new OcrQueue({ dbPath, engine, maxPages: () => 1, concurrency: 2 });
  const draining = queue.drain({
    batchSize: 4,
    budgetMs: 60_000,
    shouldStop: () => cancelled,
  });
  await waitFor(() => inFlight === 2);
  cancelled = true;
  releaseGate();
  const result = await draining;

  assert.equal(result.processed, 2, '在途 2 条完成后退出');
  assert.equal(result.pending, 2, '未取的行保持待处理');
  assert.equal(result.stopped, true);

  const db = openIndexDatabase(dbPath, true);
  try {
    const counts = db.prepare('SELECT state, COUNT(*) AS n FROM files GROUP BY state').all() as Array<{
      state: string;
      n: number;
    }>;
    const byState = new Map(counts.map((row) => [row.state, row.n]));
    assert.equal(byState.get('ocr_done'), 2, '已处理结果保留');
    assert.equal(byState.get('ocr_pending'), 2);
  } finally {
    db.close();
  }
}

// ============================================================
// 9. IndexManager 透传并发度 + 配置项 OCR_CONCURRENCY（tasks 8.15）
// ============================================================
{
  const dataDir = mkRoot('manager-concurrency');
  const scope = path.join(dataDir, 'scope');
  fs.mkdirSync(scope, { recursive: true });
  for (let i = 0; i < 4; i += 1) {
    fs.writeFileSync(path.join(scope, `scan${i}.png`), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  }

  const engine = countingEngine(20);
  const manager = new IndexManager({
    dataDir,
    settings: settingsStub(searchSettings(scope)),
    ocr: engine.engine,
    ocrConcurrency: 2,
  });
  await manager.startBuild();
  await manager.waitForIdle();
  await waitFor(() => manager.getStatus().ocr.done === 4);
  assert.equal(manager.getStatus().ocr.pending, 0);
  assert.equal(engine.stats().maxInFlight, 2, 'IndexManager 把并发度传给 OcrQueue');
}

{
  const withEnv = <T>(value: string | undefined, fn: () => T): T => {
    const prev = process.env.OCR_CONCURRENCY;
    if (value === undefined) delete process.env.OCR_CONCURRENCY;
    else process.env.OCR_CONCURRENCY = value;
    try {
      return fn();
    } finally {
      if (prev === undefined) delete process.env.OCR_CONCURRENCY;
      else process.env.OCR_CONCURRENCY = prev;
    }
  };
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(withEnv(undefined, () => loadConfig().ocrConcurrency), 4, '默认 4');
    assert.equal(withEnv('1', () => loadConfig().ocrConcurrency), 1);
    assert.equal(withEnv('8', () => loadConfig().ocrConcurrency), 8);
    assert.equal(withEnv('9', () => loadConfig().ocrConcurrency), 4, '越界回退默认值');
    assert.equal(withEnv('abc', () => loadConfig().ocrConcurrency), 4, '非法值回退默认值');
  } finally {
    console.warn = originalWarn;
  }
}

console.log('search.ocr.queue.test.ts: OK');
