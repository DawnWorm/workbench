/**
 * 查找功能共享契约单测（无测试框架，按仓库既有约定用 node:assert 直跑）。
 *
 * 运行：pnpm --filter @workbench/server exec tsx ../../packages/shared/src/search.test.ts
 * 覆盖：分词器 / 查询语法解析 / 清单指纹 / 门禁判定 / 状态机迁移（设计 §13 测试要点）。
 */
import assert from 'node:assert/strict';
import {
  buildFtsQuery,
  buildManifestCanonical,
  buildMatchExpr,
  buildPhraseExpr,
  cjkBigrams,
  contentAvailable,
  DEFAULT_SEARCH_INDEX_CONFIG,
  identifierParts,
  indexServing,
  manifestFingerprint,
  parseSearchQuery,
  hasQuotedPhrase,
  servingVersionOf,
  sha256Hex,
  tokenizeForIndex,
  tombstoneRatio,
  transitionIndexState,
} from './search';

// ---------- SHA-256 已知向量（保证纯 TS 实现正确） ----------
assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
assert.equal(
  sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
  '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
);

// ---------- 分词：CJK 重叠二元组 ----------
assert.deepEqual(cjkBigrams('快速检索'), ['快速', '速检', '检索']);
assert.deepEqual(cjkBigrams('重'), []);
assert.deepEqual(tokenizeForIndex('快速检索'), ['快速', '速检', '检索']);
// 单字不产生词项
assert.deepEqual(tokenizeForIndex('重'), []);
// 中文与英文混排
assert.deepEqual(tokenizeForIndex('查找 Search'), ['查找', 'search']);

// ---------- 分词：英文标识符细分 ----------
assert.deepEqual(identifierParts('BiliNote').sort(), ['bili', 'bilinote', 'note']);
assert.deepEqual(identifierParts('read_file').sort(), ['file', 'read', 'read_file']);
// 单字母片段不产生词项
assert.deepEqual(identifierParts('a'), ['a']);
assert.deepEqual(identifierParts('a_b'), ['a_b']);
// 写入侧对整段文本的分词：大小写归一
assert.deepEqual(tokenizeForIndex('Notebook'), ['notebook']);
assert.deepEqual(tokenizeForIndex('BiliNote').sort(), ['bili', 'bilinote', 'note']);

// ---------- 查询表达式（detail='full'：CJK 走短语查询） ----------
assert.equal(buildMatchExpr('工作台').expr, '"工作 作台"');
assert.deepEqual(buildMatchExpr('重'), { expr: null, reason: 'cjk-single-char' });
assert.equal(buildMatchExpr('note').expr, 'note*');
assert.equal(buildMatchExpr('BiliNote').expr, 'bilinote* AND bili* AND note*');
assert.deepEqual(buildMatchExpr('!!!'), { expr: null, reason: 'no-term' });
// 多关键词：每个 CJK 段各自成短语，之间 AND
assert.equal(buildMatchExpr('工作台 更新').expr, '"工作 作台" AND "更新"');
// 中英混排：CJK 短语 + 英文前缀
assert.equal(buildMatchExpr('工作台v2').expr, '"工作 作台" AND v2*');

// ---------- 精确短语表达式 ----------
assert.equal(buildPhraseExpr('XXX XXXX'), '"xxx xxxx"');
assert.equal(buildPhraseExpr('工作台'), '"工作 作台"');
assert.equal(buildPhraseExpr('BiliNote'), '"bilinote bili note"');
assert.equal(buildPhraseExpr('重'), null);

// ---------- 组装完整 FTS 查询 ----------
{
  const res = buildFtsQuery(parseSearchQuery('工作台 "前端 代码" note'));
  assert.equal(res.expr, '"工作 作台" AND "前端 代码" AND note*');
  assert.deepEqual(res.skipped, []);
}
{
  const res = buildFtsQuery(parseSearchQuery('重 note'));
  assert.equal(res.expr, 'note*');
  assert.deepEqual(res.skipped, [{ text: '重', reason: 'cjk-single-char' }]);
}
{
  const res = buildFtsQuery(parseSearchQuery('重'));
  assert.equal(res.expr, null);
  assert.deepEqual(res.skipped, [{ text: '重', reason: 'cjk-single-char' }]);
}

// ---------- 查询语法解析 ----------
assert.deepEqual(parseSearchQuery(''), []);
assert.deepEqual(parseSearchQuery('   '), []);
assert.deepEqual(parseSearchQuery('工作台 更新'), [
  { text: '工作台', phrase: false },
  { text: '更新', phrase: false },
]);
// 双引号 = 精确短语（含空格不拆分）
assert.deepEqual(parseSearchQuery('"XXX XXXX"'), [{ text: 'XXX XXXX', phrase: true }]);
assert.deepEqual(parseSearchQuery('工作台 "前端 代码"'), [
  { text: '工作台', phrase: false },
  { text: '前端 代码', phrase: true },
]);
// 未闭合引号：到结尾都按短语处理
assert.deepEqual(parseSearchQuery('"未闭合 短语'), [{ text: '未闭合 短语', phrase: true }]);
// 空引号不产生词项
assert.deepEqual(parseSearchQuery('""'), []);
assert.equal(hasQuotedPhrase('工作台 更新'), false);
assert.equal(hasQuotedPhrase('"工作台 更新"'), true);

// ---------- 清单指纹 ----------
const baseManifest = {
  dirs: ['/Users/a/Documents', '/Users/a/Desktop'],
  typeGroups: ['text', 'code', 'pdf', 'office'] as const,
  excludes: ['node_modules', '.git'],
  ocr: false,
  maxTextBytes: DEFAULT_SEARCH_INDEX_CONFIG.maxTextBytes,
  maxDocBytes: DEFAULT_SEARCH_INDEX_CONFIG.maxDocBytes,
  ocrMaxPages: DEFAULT_SEARCH_INDEX_CONFIG.ocrMaxPages,
  maxFiles: DEFAULT_SEARCH_INDEX_CONFIG.maxFiles,
};
const fp1 = manifestFingerprint({ ...baseManifest, typeGroups: [...baseManifest.typeGroups] });
// 顺序无关（目录、排除、类型组）
const fp2 = manifestFingerprint({
  ...baseManifest,
  dirs: [...baseManifest.dirs].reverse(),
  excludes: [...baseManifest.excludes].reverse(),
  typeGroups: ['office', 'pdf', 'code', 'text'],
});
assert.equal(fp1, fp2);
assert.equal(fp1.length, 64);
// 任一语义字段变化 → 指纹变化
for (const patch of [
  { dirs: [...baseManifest.dirs, '/Users/a/Downloads'] },
  { typeGroups: ['text', 'code', 'pdf'] as const },
  { excludes: ['node_modules'] },
  { ocr: true },
  { maxTextBytes: 1024 },
  { maxDocBytes: 1024 },
  { ocrMaxPages: 10 },
  { maxFiles: 1000 },
  { tokenizerVersion: 2 },
  { schemaVersion: 2 },
]) {
  assert.notEqual(manifestFingerprint({ ...baseManifest, typeGroups: [...baseManifest.typeGroups], ...patch }), fp1);
}
// 规范化串稳定（可作为调试/落库证据）
assert.equal(
  buildManifestCanonical({ ...baseManifest, typeGroups: ['office', 'text', 'code', 'pdf'] }),
  buildManifestCanonical({ ...baseManifest, typeGroups: ['text', 'code', 'pdf', 'office'] }),
);

// ---------- 内容检索门禁 ----------
assert.equal(contentAvailable(false, { serving: true }), false);
assert.equal(contentAvailable(true, { serving: false }), false);
assert.equal(contentAvailable(true, { serving: true }), true);
assert.equal(contentAvailable(false, { serving: false }), false);

// ---------- 状态机迁移 ----------
// 正常主链路
assert.equal(transitionIndexState('disabled', 'enable'), 'unconfigured');
assert.equal(transitionIndexState('unconfigured', 'configure'), 'not_built');
assert.equal(transitionIndexState('not_built', 'build'), 'building');
assert.equal(transitionIndexState('building', 'buildDone'), 'ready');
assert.equal(transitionIndexState('ready', 'configChanged'), 'stale');
assert.equal(transitionIndexState('stale', 'rebuild'), 'rebuilding');
assert.equal(transitionIndexState('rebuilding', 'buildDone'), 'ready');
// 失败与重试（有/无旧版）
assert.equal(transitionIndexState('building', 'buildFail'), 'failed');
assert.equal(transitionIndexState('failed', 'rebuild'), 'rebuilding');
assert.equal(transitionIndexState('failed', 'build'), 'building');
assert.equal(transitionIndexState('failed', 'build', { hasPreviousIndex: true }), 'rebuilding');
// 暂停 / 继续 / 取消
assert.equal(transitionIndexState('building', 'pause'), 'paused');
assert.equal(transitionIndexState('rebuilding', 'pause'), 'paused');
assert.equal(transitionIndexState('paused', 'resume'), 'rebuilding');
assert.equal(transitionIndexState('building', 'cancel'), 'not_built');
assert.equal(transitionIndexState('rebuilding', 'cancel'), 'stale');
assert.equal(transitionIndexState('paused', 'cancel'), 'not_built');
assert.equal(transitionIndexState('paused', 'cancel', { hasPreviousIndex: true }), 'stale');
// 索引异常惰性降级
assert.equal(transitionIndexState('ready', 'indexError'), 'not_built');
assert.equal(transitionIndexState('stale', 'indexError'), 'not_built');
// 关开关 / 清理
assert.equal(transitionIndexState('ready', 'disable'), 'disabled');
assert.equal(transitionIndexState('ready', 'clear'), 'not_built');
// 非法事件返回 null
assert.equal(transitionIndexState('disabled', 'build'), null);
assert.equal(transitionIndexState('not_built', 'buildDone'), null);
assert.equal(transitionIndexState('building', 'configChanged'), null);

// ---------- serving / servingVersion ----------
assert.equal(indexServing('ready'), true);
assert.equal(indexServing('stale'), true);
assert.equal(indexServing('building'), false);
assert.equal(indexServing('rebuilding'), false);
assert.equal(indexServing('rebuilding', true), true);
assert.equal(indexServing('paused', true), true);
assert.equal(indexServing('failed', false), false);
assert.equal(indexServing('disabled', true), false);
assert.equal(servingVersionOf('ready'), 'current');
assert.equal(servingVersionOf('stale'), 'current');
assert.equal(servingVersionOf('rebuilding', true), 'previous');
assert.equal(servingVersionOf('rebuilding', false), null);
assert.equal(servingVersionOf('disabled'), null);

// ---------- 墓碑膨胀比 ----------
assert.equal(tombstoneRatio({ sizeBytes: 100, baselineSizeBytes: 0 }), null);
assert.equal(tombstoneRatio({ sizeBytes: 100 }), null);
assert.equal(tombstoneRatio({ sizeBytes: 150, baselineSizeBytes: 100 }), 1.5);

console.log('search contract tests: OK');
