/**
 * 索引建立单测（S6 验收）：预扫描 / 文本抽取与编码 / 建库与 FTS / 状态机。
 * 运行：pnpm --filter @workbench/server exec tsx test/search.index.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { DEFAULT_SEARCH_INDEX_CONFIG, type SearchSettings, type Settings } from '@workbench/shared';
import { prescan } from '../src/search/index/manifest.js';
import { decodeBuffer, extractTextFile, sniffBinary } from '../src/search/extract/text.js';
import { buildIndex } from '../src/search/index/builder.js';
import { IndexManager } from '../src/search/index/manager.js';
import { searchManifestFingerprint } from '../src/search/index-status.js';
import type { SettingsService } from '../src/services/settings.service.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-search-index-'));
const scope = path.join(root, 'scope');
fs.mkdirSync(path.join(scope, 'docs'), { recursive: true });
fs.mkdirSync(path.join(scope, 'node_modules'), { recursive: true });
fs.mkdirSync(path.join(scope, '.ssh'), { recursive: true });

fs.writeFileSync(path.join(scope, '工作台笔记.md'), '# 工作台查找\n中文正文内容\n');
fs.writeFileSync(path.join(scope, 'docs', 'readme.txt'), 'hello world');
fs.writeFileSync(path.join(scope, 'docs', 'app.ts'), 'export function readFile() {}\n');
fs.writeFileSync(path.join(scope, 'docs', 'manual.pdf'), '%PDF-1.4 fake');
fs.writeFileSync(path.join(scope, 'node_modules', 'skip.md'), 'should be excluded');
fs.writeFileSync(path.join(scope, '.ssh', 'key.md'), 'should be excluded');
fs.writeFileSync(path.join(scope, 'big.txt'), 'x'.repeat(2048));

const baseSettings = (patch: Partial<SearchSettings> = {}): SearchSettings => ({
  defaultDirs: [scope],
  contentEnabled: true,
  autoRefresh: false,
  index: {
    ...DEFAULT_SEARCH_INDEX_CONFIG,
    typeGroups: ['text', 'code', 'pdf'],
    excludes: [],
    maxTextBytes: 1024,
    maxDocBytes: 10 * 1024 * 1024,
  },
  ...patch,
});

// ============================================================
// 1. 预扫描：类型 / 排除 / 大小上限 / 预估
// ============================================================
{
  const result = await prescan(baseSettings());
  const names = result.candidates.map((c) => c.name).sort();
  assert.deepEqual(
    names,
    ['app.ts', 'manual.pdf', 'readme.txt', '工作台笔记.md'],
    '纳入可抽取的文本/代码/PDF，排除 node_modules/.ssh，超上限跳过',
  );
  assert.equal(result.truncated, false);
  assert.ok(result.totalBytes > 0);
  assert.ok(result.byKind.text >= 2);
  assert.ok(result.byKind.code >= 1);
  assert.ok(result.byKind.pdf >= 1);
  assert.ok(result.estimatedBytes.min > 0 && result.estimatedBytes.max > result.estimatedBytes.min);

  // maxFiles 截断
  const limited = await prescan({ ...baseSettings(), index: { ...baseSettings().index, maxFiles: 2 } });
  assert.equal(limited.totalFiles, 2);
  assert.equal(limited.truncated, true);

  // 用户排除规则（相对 glob）
  const globbed = await prescan({
    ...baseSettings(),
    index: { ...baseSettings().index, excludes: ['docs/*'] },
  });
  assert.deepEqual(globbed.candidates.map((c) => c.name).sort(), ['工作台笔记.md']);
}

// ============================================================
// 2. 文本抽取：编码识别 / 二进制 / 空文本 / 超上限
// ============================================================
{
  const utf8 = await extractTextFile(path.join(scope, '工作台笔记.md'), 1024 * 1024);
  assert.equal(utf8.state, 'indexed');
  assert.ok(utf8.text.includes('工作台查找'));

  const gbk = Buffer.from([0xc4, 0xe3, 0xba, 0xc3]); // GBK「你好」
  assert.equal(decodeBuffer(gbk), '你好');

  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('中文', 'utf16le')]);
  assert.equal(decodeBuffer(utf16), '中文');

  assert.equal(sniffBinary(Buffer.from([0x61, 0x00, 0x62])), true);
  assert.equal(sniffBinary(Buffer.from('plain text')), false);

  const empty = path.join(scope, 'empty.txt');
  fs.writeFileSync(empty, '   \n');
  assert.equal((await extractTextFile(empty, 1024)).state, 'no_text');

  assert.equal((await extractTextFile(path.join(scope, 'big.txt'), 1024)).state, 'skipped');
  assert.equal((await extractTextFile(path.join(root, 'missing.txt'), 1024)).state, 'failed');
}

// ============================================================
// 3. 建库：临时库 + FTS 短语查询 + meta + 断点续建
// ============================================================
{
  const settings = baseSettings();
  const fingerprint = searchManifestFingerprint(settings);
  const buildPath = path.join(root, 'build.db');
  const scan = await prescan(settings);
  const result = await buildIndex({
    settings,
    fingerprint,
    buildPath,
    candidates: scan.candidates,
    signal: new AbortController().signal,
    onProgress: () => {},
  });
  assert.equal(result.filesTotal, 5, '含测试 2 新建的空文本文件与 PDF');
  assert.equal(result.filesIndexed, 3);

  const db = new Database(buildPath, { readonly: true });
  try {
    const meta = db.prepare('SELECT key, value FROM meta').all() as Array<{ key: string; value: string }>;
    const map = Object.fromEntries(meta.map((m) => [m.key, m.value]));
    assert.equal(map.manifest_fingerprint, fingerprint);
    assert.ok(map.built_at);

    const hits = db
      .prepare("SELECT rowid FROM files_fts WHERE files_fts MATCH ?")
      .all('"工作 作台"') as Array<{ rowid: number }>;
    assert.equal(hits.length, 1, '中文 bigram 短语查询命中连续子串');

    const cross = db
      .prepare('SELECT rowid FROM files_fts WHERE files_fts MATCH ?')
      .all('"工作 内容"') as Array<{ rowid: number }>;
    assert.equal(cross.length, 0, '非连续 bigram 不命中');

    const states = db.prepare('SELECT state, COUNT(*) AS n FROM files GROUP BY state ORDER BY state').all() as Array<{
      state: string;
      n: number;
    }>;
    assert.deepEqual(states, [
      { state: 'failed', n: 1 },
      { state: 'indexed', n: 3 },
      { state: 'no_text', n: 1 },
    ]);
  } finally {
    db.close();
  }

  // 断点续建：已处理文件跳过，不重复计数
  const again = await buildIndex({
    settings,
    fingerprint,
    buildPath,
    candidates: scan.candidates,
    signal: new AbortController().signal,
    onProgress: () => {},
  });
  assert.equal(again.filesTotal, 5);
  assert.equal(again.filesIndexed, 3);
}

// ============================================================
// 4. IndexManager 状态机：not_built → building → ready → stale → clear
// ============================================================
{
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-search-data-'));
  let settings: SearchSettings = baseSettings();
  const fakeSettings = {
    get: () => ({ search: settings }) as Settings,
  } as unknown as SettingsService;

  const manager = new IndexManager({ dataDir, settings: fakeSettings });
  manager.init();
  assert.equal(manager.getStatus().state, 'not_built');
  assert.equal(manager.getStatus().serving, false);

  await manager.startBuild();
  await manager.waitForIdle();
  const ready = manager.getStatus();
  assert.equal(ready.state, 'ready', ready.error ?? '');
  assert.equal(ready.serving, true);
  assert.equal(ready.servingVersion, 'current');
  assert.ok(ready.filesIndexed >= 3);
  assert.ok(ready.sizeBytes > 0);
  assert.ok((ready.baselineSizeBytes ?? 0) > 0, '收尾写入体积基线');
  assert.ok(fs.existsSync(path.join(dataDir, 'search-index.db')));
  assert.equal(fs.existsSync(path.join(dataDir, 'search-index.build.db')), false, '临时库已原子替换');

  // 配置变更 → stale，但旧索引继续服务
  settings = baseSettings({ defaultDirs: [scope, path.join(root, 'scope2')] });
  fs.mkdirSync(path.join(root, 'scope2'), { recursive: true });
  const stale = manager.getStatus();
  assert.equal(stale.state, 'stale');
  assert.equal(stale.serving, true);

  // 重建后恢复 ready
  await manager.startBuild();
  await manager.waitForIdle();
  assert.equal(manager.getStatus().state, 'ready');

  // 清理 → not_built
  await manager.clear();
  assert.equal(manager.getStatus().state, 'not_built');
  assert.equal(fs.existsSync(path.join(dataDir, 'search-index.db')), false);
}

// ============================================================
// 5. 增量更新：新增 / 修改 / 删除 + stale 跳过
// ============================================================
{
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-search-refresh-'));
  const incScope = path.join(dataDir, 'scope');
  fs.mkdirSync(incScope, { recursive: true });
  const aFile = path.join(incScope, 'a.txt');
  const bFile = path.join(incScope, 'b.txt');
  const cFile = path.join(incScope, 'c.txt');
  fs.writeFileSync(aFile, 'alpha content');
  fs.writeFileSync(bFile, 'beta content');

  let incSettings: SearchSettings = {
    defaultDirs: [incScope],
    contentEnabled: true,
    autoRefresh: false,
    index: { ...DEFAULT_SEARCH_INDEX_CONFIG, typeGroups: ['text', 'code'], excludes: [], maxTextBytes: 1024 * 1024 },
  };
  const fakeSettings = { get: () => ({ search: incSettings }) as Settings } as unknown as SettingsService;
  const manager = new IndexManager({ dataDir, settings: fakeSettings });
  manager.init();

  await manager.startBuild();
  await manager.waitForIdle();
  assert.equal(manager.getStatus().state, 'ready');
  assert.equal(manager.getStatus().filesIndexed, 2);

  // 修改 a（内容与大小变化）、新增 c、删除 b
  fs.writeFileSync(aFile, 'alpha changed keyword');
  fs.writeFileSync(cFile, 'gamma content');
  fs.rmSync(bFile);

  const refreshed = await manager.refresh();
  assert.equal(refreshed.skipped, false);
  assert.equal(refreshed.added, 1, '新增文件纳入索引');
  assert.equal(refreshed.updated, 1, '修改文件重抽取');
  assert.equal(refreshed.removed, 1, '删除文件移除');
  assert.equal(manager.getStatus().filesIndexed, 2, '已索引数同步为 a + c');
  assert.ok(manager.getStatus().lastScanAt, '写入最近扫描时间');

  const db = new Database(manager.dbPath, { readonly: true });
  try {
    const count = (match: string) =>
      (db.prepare('SELECT COUNT(*) AS n FROM files_fts WHERE files_fts MATCH ?').get(match) as { n: number }).n;
    assert.equal(count('"gamma"'), 1, '新增内容可检索');
    assert.equal(count('"changed"'), 1, '修改后内容可检索');
    assert.equal(count('"beta"'), 0, '删除文件不再命中');
    const left = db.prepare('SELECT COUNT(*) AS n FROM files').get() as { n: number };
    assert.equal(left.n, 2, 'files 表同步删除');
  } finally {
    db.close();
  }

  // 配置变更 → stale，增量直接跳过（不自动重建）
  incSettings = { ...incSettings, defaultDirs: [incScope, path.join(dataDir, 'scope2')] };
  fs.mkdirSync(path.join(dataDir, 'scope2'), { recursive: true });
  assert.equal(manager.getStatus().state, 'stale');
  const staleRefresh = await manager.refresh();
  assert.equal(staleRefresh.skipped, true);
  assert.match(staleRefresh.reason ?? '', /需重建/);

  // 清理后 → 增量跳过（未建立）
  await manager.clear();
  const emptyRefresh = await manager.refresh();
  assert.equal(emptyRefresh.skipped, true);
}

console.log('search.index.test.ts: OK');
