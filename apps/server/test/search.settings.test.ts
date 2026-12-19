/**
 * 查找设置校验与索引状态骨架单测（S2 验收）。
 * 运行：pnpm --filter @workbench/server exec tsx test/search.settings.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SEARCH_INDEX_CONFIG, type SearchSettings } from '@workbench/shared';
import { normalizeSearchSettings, withSearchDefaults } from '../src/services/search.settings.js';
import { deriveIndexStatus, searchManifestFingerprint } from '../src/search/index-status.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-search-settings-'));
const dirA = path.join(root, 'a');
const dirAB = path.join(root, 'a', 'b');
const dirC = path.join(root, 'c');
const file = path.join(root, 'file.txt');
fs.mkdirSync(dirA, { recursive: true });
fs.mkdirSync(dirAB, { recursive: true });
fs.mkdirSync(dirC, { recursive: true });
fs.writeFileSync(file, 'x');

const throws = (fn: () => unknown, label: string) => {
  let thrown = false;
  try {
    fn();
  } catch {
    thrown = true;
  }
  assert.equal(thrown, true, `${label} 应被拒绝`);
};

// ---------- 默认值 ----------
{
  const res = normalizeSearchSettings({});
  assert.deepEqual(res.defaultDirs, []);
  assert.equal(res.contentEnabled, false);
  assert.deepEqual(res.index.typeGroups, [...DEFAULT_SEARCH_INDEX_CONFIG.typeGroups]);
  assert.equal(res.index.maxFiles, DEFAULT_SEARCH_INDEX_CONFIG.maxFiles);
}

// ---------- 周期性扫描开关（默认关闭） ----------
{
  assert.equal(normalizeSearchSettings({}).autoRefresh, false, '默认关闭');
  assert.equal(normalizeSearchSettings({ autoRefresh: true }).autoRefresh, true);
  throws(() => normalizeSearchSettings({ autoRefresh: 'yes' as unknown as boolean }), '周期性扫描非布尔值');
  // 旧版本持久化数据缺字段：读取回退为关闭
  const legacy = {
    defaultDirs: [],
    contentEnabled: true,
    index: DEFAULT_SEARCH_INDEX_CONFIG,
  } as unknown as SearchSettings;
  assert.equal(withSearchDefaults({ search: legacy }).autoRefresh, false, '旧数据缺字段回退关闭');
}

// ---------- Everything 手动关联（Windows） ----------
{
  assert.equal(normalizeSearchSettings({}).everythingPath, undefined, '默认未关联');
  assert.equal(normalizeSearchSettings({ everythingPath: ` ${file} ` }).everythingPath, file, '绝对路径文件可用');
  assert.equal(normalizeSearchSettings({ everythingPath: '' }).everythingPath, undefined, '空串清除关联');
  throws(() => normalizeSearchSettings({ everythingPath: 'relative/es.exe' }), 'Everything 相对路径');
  throws(() => normalizeSearchSettings({ everythingPath: path.join(root, 'missing.exe') }), 'Everything 不存在');
  throws(() => normalizeSearchSettings({ everythingPath: dirA }), 'Everything 指向目录');
  const persisted = withSearchDefaults({
    search: { ...normalizeSearchSettings({}), everythingPath: file },
  });
  assert.equal(persisted.everythingPath, file, '读取时透传手动关联路径');
}

// ---------- 目录：绝对路径 / 存在 / 非根 / 目录 ----------
throws(() => normalizeSearchSettings({ defaultDirs: ['relative/path'] }), '相对路径');
throws(() => normalizeSearchSettings({ defaultDirs: [path.parse(root).root] }), '文件系统根目录');
throws(() => normalizeSearchSettings({ defaultDirs: [path.join(root, 'missing')] }), '不存在的目录');
throws(() => normalizeSearchSettings({ defaultDirs: [file] }), '文件而非目录');

// ---------- 目录：去重 + 移除被父目录包含的子目录 ----------
{
  const res = normalizeSearchSettings({ defaultDirs: [dirAB, dirA, dirA, dirC] });
  assert.deepEqual(res.defaultDirs, [dirA, dirC]);
}

// ---------- 类型组 ----------
throws(() => normalizeSearchSettings({ index: { typeGroups: [] } }), '空类型组');
throws(() => normalizeSearchSettings({ index: { typeGroups: ['unknown'] } }), '未知类型组');
{
  // 去重 + 按固定顺序
  const res = normalizeSearchSettings({ index: { typeGroups: ['pdf', 'text', 'pdf'] } });
  assert.deepEqual(res.index.typeGroups, ['text', 'pdf']);
}

// ---------- OCR 与 image 联动 ----------
throws(
  () => normalizeSearchSettings({ index: { ocr: false, typeGroups: ['text', 'image'] } }),
  '关闭 OCR 时启用 image',
);
{
  const res = normalizeSearchSettings({ index: { ocr: true, typeGroups: ['text', 'image'] } });
  assert.deepEqual(res.index.typeGroups, ['text', 'image']);
  assert.equal(res.index.ocr, true);
}

// ---------- 排除规则 ----------
throws(() => normalizeSearchSettings({ index: { excludes: ['/abs/path'] } }), '绝对路径排除');
throws(() => normalizeSearchSettings({ index: { excludes: ['../secret'] } }), '包含 .. 的排除');
throws(() => normalizeSearchSettings({ index: { excludes: ['x'.repeat(201)] } }), '超长排除规则');
throws(
  () => normalizeSearchSettings({ index: { excludes: Array.from({ length: 201 }, (_, i) => `dir${i}`) } }),
  '排除规则数量超限',
);
{
  const res = normalizeSearchSettings({ index: { excludes: [' node_modules ', 'node_modules', ''] } });
  assert.deepEqual(res.index.excludes, ['node_modules']);
}

// ---------- 数值范围 ----------
throws(() => normalizeSearchSettings({ index: { maxTextBytes: 1024 } }), '文本上限过小');
throws(() => normalizeSearchSettings({ index: { maxDocBytes: 999 * 1024 * 1024 } }), '文档上限过大');
throws(() => normalizeSearchSettings({ index: { ocrMaxPages: 0 } }), 'OCR 页数过小');
throws(() => normalizeSearchSettings({ index: { maxFiles: 999 } }), '文件数上限过小');
throws(() => normalizeSearchSettings({ index: { maxFiles: 1000.5 } }), '文件数非整数');

// ---------- 读取默认值补齐 ----------
{
  const filled = withSearchDefaults({});
  assert.deepEqual(filled.defaultDirs, []);
  assert.equal(filled.contentEnabled, false);
  assert.deepEqual(filled.index.typeGroups, [...DEFAULT_SEARCH_INDEX_CONFIG.typeGroups]);
}

// ---------- 索引状态骨架 ----------
{
  // 未配置 search → 默认关闭
  const status = deriveIndexStatus({ theme: 'light', navPosition: 'left' });
  assert.equal(status.state, 'disabled');
  assert.equal(status.serving, false);
  assert.equal(status.manifestFingerprint, null);
  assert.equal(status.ocr.available, false);
}
{
  // 开关开但无目录 → unconfigured
  const status = deriveIndexStatus({
    theme: 'light',
    navPosition: 'left',
    search: normalizeSearchSettings({ contentEnabled: true, defaultDirs: [], index: { typeGroups: ['text'] } }),
  });
  assert.equal(status.state, 'unconfigured');
  assert.equal(status.manifestFingerprint, null);
}
{
  // 开关开 + 目录 + 类型 → not_built，指纹稳定
  const search = normalizeSearchSettings({ defaultDirs: [dirA], contentEnabled: true });
  const settings = { theme: 'light' as const, navPosition: 'left' as const, search };
  const status = deriveIndexStatus(settings);
  assert.equal(status.state, 'not_built');
  assert.equal(status.serving, false);
  assert.equal(status.filesIndexed, 0);
  assert.equal(status.sizeBytes, 0);
  assert.equal(status.manifestFingerprint?.length, 64);
  assert.equal(status.manifestFingerprint, searchManifestFingerprint(search));
}

// ---------- 清理临时目录 ----------
fs.rmSync(root, { recursive: true, force: true });

console.log('search settings tests: OK');
