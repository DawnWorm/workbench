/**
 * 内容检索单测（S7 验收）：FTS 短语命中 / 非连续不命中 / 回读剔除假阳性 /
 * 类型与目录过滤 / 片段区间 / 单字降级 / 查询异常降级。
 * 运行：pnpm --filter @workbench/server exec tsx test/search.content.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SEARCH_INDEX_CONFIG, type SearchSettings, type SearchTypeGroup } from '@workbench/shared';
import { buildIndex } from '../src/search/index/builder.js';
import { prescan } from '../src/search/index/manifest.js';
import { ContentProvider } from '../src/search/content.provider.js';
import { searchManifestFingerprint } from '../src/search/index-status.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-search-content-'));
const scope = path.join(root, 'scope');
fs.mkdirSync(path.join(scope, 'docs'), { recursive: true });

const notesPath = path.join(scope, '工作台笔记.md');
const codePath = path.join(scope, 'docs', 'search.ts');
fs.writeFileSync(notesPath, '# 工作台查找\n中文正文内容\nhello search content\n');
fs.writeFileSync(codePath, "export function searchContent() { return 'needle'; }\n");

const settings: SearchSettings = {
  defaultDirs: [scope],
  contentEnabled: true,
  autoRefresh: false,
  index: {
    ...DEFAULT_SEARCH_INDEX_CONFIG,
    typeGroups: ['text', 'code'],
    excludes: [],
    maxTextBytes: 1024 * 1024,
    maxDocBytes: 10 * 1024 * 1024,
  },
};

const fingerprint = searchManifestFingerprint(settings);
const dbPath = path.join(root, 'search-index.db');
const scan = await prescan(settings);
await buildIndex({
  settings,
  fingerprint,
  buildPath: dbPath,
  candidates: scan.candidates,
  signal: new AbortController().signal,
  onProgress: () => {},
});

const makeProvider = (overrides: { dbPath?: string; onQueryError?: (err: Error) => void } = {}) =>
  new ContentProvider({
    dbPath: overrides.dbPath ?? dbPath,
    limits: () => settings.index,
    onQueryError: overrides.onQueryError,
  });

const signal = () => new AbortController().signal;
const search = (
  provider: ContentProvider,
  terms: Array<{ text: string; phrase: boolean }>,
  extra: { dirs?: string[]; types?: SearchTypeGroup[] } = {},
) => provider.search({ terms, dirs: extra.dirs ?? [], types: extra.types ?? [], signal: signal() });

const pathsOf = (hits: Array<{ path: string }>) => hits.map((h) => h.path).sort();

// ============================================================
// 1. 中文短语：连续命中，非连续不命中
// ============================================================
{
  const provider = makeProvider();
  const phrase = await search(provider, [{ text: '工作台查找', phrase: true }]);
  assert.deepEqual(pathsOf(phrase.hits), [notesPath], '中文 bigram 短语命中连续子串');

  const cross = await search(provider, [{ text: '工作内容', phrase: true }]);
  assert.equal(cross.hits.length, 0, '非连续 bigram 不命中');
}

// ============================================================
// 2. 英文标识符：按词命中；类型 / 目录过滤
// ============================================================
{
  const provider = makeProvider();
  const all = await search(provider, [{ text: 'search', phrase: false }]);
  assert.deepEqual(pathsOf(all.hits), [notesPath, codePath].sort(), '英文按词命中两处');

  const codeOnly = await search(provider, [{ text: 'search', phrase: false }], { types: ['code'] });
  assert.deepEqual(pathsOf(codeOnly.hits), [codePath], '类型过滤只保留 code');

  const inScope = await search(provider, [{ text: 'search', phrase: false }], { dirs: [scope] });
  assert.equal(inScope.hits.length, 2, '目录过滤命中默认目录内全部');

  const outScope = await search(provider, [{ text: 'search', phrase: false }], {
    dirs: [path.join(root, 'elsewhere')],
  });
  assert.equal(outScope.hits.length, 0, '目录过滤排除范围外文件');
}

// ============================================================
// 3. 回读剔除假阳性：短语中单字被丢弃后 bigram 相邻
// ============================================================
{
  const provider = makeProvider();
  // "工作 台" 分词后只剩 bigram「工作」，FTS 会命中，但原文不含字面「工作 台」
  const falsePositive = await search(provider, [{ text: '工作 台', phrase: true }]);
  assert.equal(falsePositive.hits.length, 0, '回读字面校验剔除短语假阳性');
}

// ============================================================
// 4. 片段与命中区间
// ============================================================
{
  const provider = makeProvider();
  const result = await search(provider, [{ text: '查找', phrase: false }]);
  assert.equal(result.hits.length, 1);
  const hit = result.hits[0];
  assert.equal(hit.matchedBy, 'content');
  assert.deepEqual(hit.actions, ['open', 'reveal', 'openWith']);
  assert.ok(hit.snippet, '生成正文片段');
  assert.ok(hit.snippet!.text.includes('查找'));
  const [start, end] = hit.snippet!.ranges[0];
  assert.equal(hit.snippet!.text.slice(start, end), '查找', '命中区间对齐片段文本');
}

// ============================================================
// 5. 中文单字：不参与内容检索
// ============================================================
{
  const provider = makeProvider();
  const result = await search(provider, [{ text: '查', phrase: false }]);
  assert.equal(result.hits.length, 0);
  assert.equal(result.reason, '中文单字不参与内容检索');
}

// ============================================================
// 6. 查询异常：上报索引管理器并降级
// ============================================================
{
  let reported: Error | null = null;
  const provider = makeProvider({
    dbPath: path.join(root, 'missing.db'),
    onQueryError: (err) => {
      reported = err;
    },
  });
  const result = await search(provider, [{ text: 'search', phrase: false }]);
  assert.equal(result.hits.length, 0);
  assert.equal(result.reason, '内容索引异常，已降级为仅文件名');
  assert.ok(reported, '查询异常已上报');
}

console.log('search.content.test.ts: OK');
