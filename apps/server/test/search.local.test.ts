/**
 * 本机检索单测（S4 验收）：类型分组 / 路径校验 / 分层打分 / 编排合并 / 应用拼音匹配。
 * 运行：pnpm --filter @workbench/server exec tsx test/search.local.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppHit, LocalFileHit } from '@workbench/shared';
import { extOf, groupOfFile, isTextLikeGroup } from '../src/search/file-types.js';
import { isWithin, resolveAllowedPath } from '../src/search/paths.js';
import {
  dropFileHitsShadowedByApps,
  mergeFileHits,
  rankFileHitList,
  scoreFileHit,
} from '../src/search/rank.js';
import { SearchOrchestrator, normalizeExts, type ContentProviderLike } from '../src/search/orchestrator.js';
import { AppProvider } from '../src/search/app.provider.js';
import type { InstalledApp, PlatformAdapter } from '../src/platform/adapter.js';
import type { NativeNameProvider } from '../src/search/native-name.provider.js';
import { decodeOutput } from '../src/search/native-name.provider.js';
import type { WalkNameProvider } from '../src/search/walk-name.provider.js';

const throwsAsync = async (fn: () => Promise<unknown>, label: string) => {
  let thrown = false;
  try {
    await fn();
  } catch {
    thrown = true;
  }
  assert.equal(thrown, true, `${label} 应被拒绝`);
};

function fileHit(patch: Partial<LocalFileHit> & Pick<LocalFileHit, 'path' | 'name'>): LocalFileHit {
  return {
    source: 'file',
    kind: 'file',
    matchedBy: 'name',
    score: 0,
    actions: ['open', 'reveal', 'openWith'],
    ...patch,
  };
}

// ============================================================
// 1. 类型分组
// ============================================================
{
  assert.equal(extOf('a.TXT'), 'txt');
  assert.equal(extOf('Dockerfile'), '');
  assert.equal(extOf('.gitignore'), '');

  assert.equal(groupOfFile('Dockerfile'), 'code');
  assert.equal(groupOfFile('Makefile'), 'code');
  assert.equal(groupOfFile('readme.md'), 'text');
  assert.equal(groupOfFile('app.tsx'), 'code');
  assert.equal(groupOfFile('schema.json'), 'code');
  assert.equal(groupOfFile('manual.pdf'), 'pdf');
  assert.equal(groupOfFile('report.DOCX'), 'office');
  assert.equal(groupOfFile('shot.png'), 'image');
  assert.equal(groupOfFile('mystery.unknownext'), undefined);

  assert.equal(isTextLikeGroup('text'), true);
  assert.equal(isTextLikeGroup('code'), true);
  assert.equal(isTextLikeGroup('pdf'), false);
}

// ============================================================
// 2. 路径校验（含符号链接逃逸）
// ============================================================
{
  assert.equal(isWithin('/a/b', '/a'), true);
  assert.equal(isWithin('/a', '/a'), true);
  assert.equal(isWithin('/ab', '/a'), false);
  assert.equal(isWithin('/a', '/a/b'), false);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-search-local-'));
  const inside = path.join(root, 'scope');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(inside, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  const insideFile = path.join(inside, 'note.md');
  fs.writeFileSync(insideFile, 'hello');
  const outsideFile = path.join(outside, 'secret.md');
  fs.writeFileSync(outsideFile, 'secret');

  const ok = await resolveAllowedPath(insideFile, [inside]);
  assert.equal(ok, fs.realpathSync(insideFile));

  await throwsAsync(() => resolveAllowedPath(outsideFile, [inside]), '范围外文件');
  await throwsAsync(() => resolveAllowedPath('relative/note.md', [inside]), '相对路径');
  await throwsAsync(() => resolveAllowedPath(path.join(inside, 'missing.md'), [inside]), '不存在的文件');

  // 符号链接指向范围外：realpath 后越界，必须拒绝
  // Windows 未开启开发者模式时普通用户无法创建 symlink（EPERM），此时跳过该子用例
  const link = path.join(inside, 'escape.md');
  try {
    fs.symlinkSync(outsideFile, link);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS') {
      console.log(`search.local.test.ts: SKIP 符号链接逃逸用例（${code}）`);
    } else {
      throw err;
    }
  }
  if (fs.existsSync(link)) {
    await throwsAsync(() => resolveAllowedPath(link, [inside]), '符号链接逃逸');
  }
}

// ============================================================
// 3. 分层打分与合并
// ============================================================
{
  const dir = '/scope';
  const now = Date.now();

  const exact = scoreFileHit(fileHit({ path: '/scope/notes.md', name: 'notes.md' }), ['notes'], [dir]);
  const prefix = scoreFileHit(fileHit({ path: '/scope/notes-old.md', name: 'notes-old.md' }), ['notes'], [dir]);
  const includes = scoreFileHit(fileHit({ path: '/scope/my-notes.md', name: 'my-notes.md' }), ['notes'], [dir]);
  const pathOnly = scoreFileHit(fileHit({ path: '/scope/notes/a.md', name: 'a.md' }), ['notes'], [dir]);
  const content = scoreFileHit(
    fileHit({ path: '/scope/a.md', name: 'a.md', matchedBy: 'content' }),
    ['notes'],
    [dir],
  );

  assert.ok(exact > prefix, '完全匹配应高于前缀');
  assert.ok(prefix > includes, '前缀应高于包含');
  assert.ok(includes > pathOnly, '文件名命中应高于仅路径命中');
  assert.ok(content >= 500, '内容命中应有内容分');

  // 时间衰减：7 天内加分；深度惩罚：每深一层 -2
  const fresh = scoreFileHit(fileHit({ path: '/scope/a.md', name: 'a.md', mtime: now - 1000 }), ['a'], [dir]);
  const old = scoreFileHit(fileHit({ path: '/scope/a.md', name: 'a.md', mtime: now - 30 * 24 * 3600 * 1000 }), ['a'], [dir]);
  assert.ok(fresh > old, '近期修改应加分');

  // 深度惩罚依赖平台路径分隔符：这里用本机原生路径，避免 POSIX 字符串在 Windows 下不触发分层
  const nativeRoot = path.join(path.sep === '\\' ? 'C:\\' : '/', 'scope');
  const shallow = scoreFileHit(fileHit({ path: path.join(nativeRoot, 'a.md'), name: 'a.md' }), ['a'], [nativeRoot]);
  const deep = scoreFileHit(
    fileHit({ path: path.join(nativeRoot, 'x', 'y', 'z', 'a.md'), name: 'a.md' }),
    ['a'],
    [nativeRoot],
  );
  assert.ok(shallow > deep, '深层文件应被扣分');

  // 同路径合并：分数取 max + 30，matchedBy 提升
  const merged = mergeFileHits(
    [fileHit({ path: '/scope/a.md', name: 'a.md', score: 800, matchedBy: 'name' })],
    [fileHit({ path: '/scope/a.md', name: 'a.md', score: 500, matchedBy: 'content', snippet: { text: 'x', ranges: [[0, 1]] } })],
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].matchedBy, 'content');
  assert.equal(merged[0].score, 830);
  assert.ok(merged[0].snippet, '应保留内容片段');

  // OCR 命中优先标记 ocr
  const mergedOcr = mergeFileHits(
    [fileHit({ path: '/scope/b.png', name: 'b.png', score: 700 })],
    [fileHit({ path: '/scope/b.png', name: 'b.png', score: 480, matchedBy: 'ocr' })],
  );
  assert.equal(mergedOcr[0].matchedBy, 'ocr');

  // 应用路径去重
  const apps: AppHit[] = [{ source: 'app', appId: 'a1', name: 'App', path: '/scope/a.md', score: 1, actions: ['open', 'reveal'] }];
  const dropped = dropFileHitsShadowedByApps(apps, [
    fileHit({ path: '/scope/a.md', name: 'a.md' }),
    fileHit({ path: '/scope/b.md', name: 'b.md' }),
  ]);
  assert.deepEqual(dropped.map((f) => f.name), ['b.md']);

  // 排序与截断
  const ranked = rankFileHitList(
    [
      fileHit({ path: '/scope/low.md', name: 'low.md', score: 10 }),
      fileHit({ path: '/scope/high.md', name: 'high.md', score: 90 }),
      fileHit({ path: '/scope/mid.md', name: 'mid.md', score: 50 }),
    ],
    2,
  );
  assert.deepEqual(ranked.map((f) => f.name), ['high.md', 'mid.md']);
}

// ============================================================
// 4. 编排：合并、去重、内容门禁、降级标记
// ============================================================
{
  const appsFake = {
    search: async () => [
      { source: 'app', appId: 'app-1', name: 'Editor', path: '/scope/editor.app', score: 900, actions: ['open', 'reveal'] },
    ],
  } as unknown as import('../src/search/app.provider.js').AppProvider;

  const nativeFake = {
    available: async () => ({ ok: false }),
    search: async () => ({
      hits: [
        fileHit({ path: '/scope/editor.app', name: 'editor.app' }),
        fileHit({ path: '/scope/notes.md', name: 'notes.md', mtime: Date.now() - 1000 }),
      ],
      timedOut: false,
    }),
  } as unknown as NativeNameProvider;

  const walkFake = {
    search: async () => ({
      hits: [fileHit({ path: '/scope/notes.md', name: 'notes.md', mtime: Date.now() - 1000 })],
      truncated: true,
      timedOut: false,
    }),
  } as unknown as WalkNameProvider;

  const contentFake: ContentProviderLike = {
    search: async () => ({
      hits: [fileHit({ path: '/scope/notes.md', name: 'notes.md', matchedBy: 'content', snippet: { text: 'notes body', ranges: [[0, 5]] } })],
      reason: undefined,
    }),
  };

  const orch = new SearchOrchestrator({ apps: appsFake, native: nativeFake, walk: walkFake, content: contentFake });
  const signal = new AbortController().signal;

  // name 模式：内容不参与，应用路径影子文件被去掉
  const nameOnly = await orch.search({
    terms: [{ text: 'notes', phrase: false }],
    dirs: ['/scope'],
    types: ['text', 'code'],
    mode: 'name',
    signal,
  });
  assert.equal(nameOnly.content.enabled, false);
  assert.deepEqual(nameOnly.files.map((f) => f.path), ['/scope/notes.md']);
  assert.equal(nameOnly.name.truncated, true);
  assert.equal(nameOnly.name.timedOut, false);
  assert.deepEqual(nameOnly.apps.map((a) => a.appId), ['app-1']);
  assert.equal(nameOnly.limit, 30, '默认结果上限为 30');
  assert.equal(nameOnly.hasMore, true, '遍历被截断时提示可能还有更多');

  // 原生索引可用时：不再等待全盘遍历兜底（否则 30s 级延迟会拖慢整体响应）
  const nativeReadyOrch = new SearchOrchestrator({
    apps: appsFake,
    native: {
      available: async () => ({ ok: true }),
      search: async () => ({ hits: [fileHit({ path: '/scope/notes.md', name: 'notes.md' })], timedOut: false }),
    } as unknown as NativeNameProvider,
    walk: {
      search: async () => {
        throw new Error('原生索引可用时不应调用遍历兜底');
      },
    } as unknown as WalkNameProvider,
    content: undefined,
  });
  const nativeReady = await nativeReadyOrch.search({
    terms: [{ text: 'notes', phrase: false }],
    dirs: ['/scope'],
    types: ['text'],
    mode: 'name',
    signal,
  });
  assert.deepEqual(nativeReady.files.map((f) => f.path), ['/scope/notes.md']);
  assert.equal(nativeReady.name.truncated, false, '未走遍历时不产生截断标记');

  // name+content：同路径合并为一条并带片段
  const withContent = await orch.search({
    terms: [{ text: 'notes', phrase: false }],
    dirs: ['/scope'],
    types: ['text', 'code'],
    mode: 'name+content',
    signal,
  });
  assert.equal(withContent.content.enabled, true);
  assert.equal(withContent.files.length, 1);
  assert.equal(withContent.files[0].matchedBy, 'content');
  assert.ok(withContent.files[0].snippet);

  // 单源抛错不影响其他结果
  const broken = new SearchOrchestrator({
    apps: { search: async () => { throw new Error('boom'); } } as unknown as import('../src/search/app.provider.js').AppProvider,
    native: {
      available: async () => ({ ok: false }),
      search: async () => { throw new Error('boom'); },
    } as unknown as NativeNameProvider,
    walk: walkFake,
    content: undefined,
  });
  const survived = await broken.search({
    terms: [{ text: 'notes', phrase: false }],
    dirs: ['/scope'],
    types: ['text'],
    mode: 'name+content',
    signal,
  });
  assert.deepEqual(survived.apps, []);
  assert.equal(survived.files.length, 1);
  assert.equal(survived.name.timedOut, true, '原生源失败按超时降级');
  assert.equal(survived.content.enabled, false, '未接入内容源时强制仅文件名');

  // limit 缩放：传 120 时各上游按比例多取（native 240 / walk 480 / content 120）
  const seen = { native: 0, walk: 0, content: 0 };
  const quotaOrch = new SearchOrchestrator({
    apps: { search: async () => [] } as unknown as import('../src/search/app.provider.js').AppProvider,
    native: {
      available: async () => ({ ok: false }),
      search: async (_dirs: string[], _terms: string[], opts: { limit: number }) => {
        seen.native = opts.limit;
        return { hits: [], timedOut: false };
      },
    } as unknown as NativeNameProvider,
    walk: {
      search: async (_dirs: string[], _terms: string[], opts: { limit: number }) => {
        seen.walk = opts.limit;
        return { hits: [], truncated: false, timedOut: false };
      },
    } as unknown as WalkNameProvider,
    content: {
      search: async (ctx: { limit?: number }) => {
        seen.content = ctx.limit ?? 0;
        return { hits: [] };
      },
    },
  });
  const big = await quotaOrch.search({
    terms: [{ text: 'notes', phrase: false }],
    dirs: ['/scope'],
    types: ['text'],
    mode: 'name+content',
    limit: 120,
    signal,
  });
  assert.equal(big.limit, 120);
  assert.equal(big.hasMore, false, '未达上限且未截断时不提示更多');
  assert.deepEqual(seen, { native: 240, walk: 480, content: 120 }, '上游配额随结果上限缩放');
}

// ============================================================
// 4.1 扩展名收窄：归一化 + 按后缀过滤（文件名 / 内容 / 应用互不影响）
// ============================================================
{
  assert.deepEqual(
    normalizeExts(['.JAVA', 'java', ' .sql ', 'txt,doc', '']),
    ['java', 'sql', 'txt', 'doc'],
    '去点、小写、逗号拆分、去重',
  );
  assert.deepEqual(normalizeExts(['bad/name', 'a.b.c', '中文', '.']), [], '非法后缀被丢弃');

  const appsFake = {
    search: async () => [
      { source: 'app', appId: 'app-1', name: 'Editor', path: '/scope/editor.exe', score: 900, actions: ['open', 'reveal'] },
    ],
  } as unknown as import('../src/search/app.provider.js').AppProvider;
  const nativeFake = {
    available: async () => ({ ok: false }),
    search: async () => ({
      hits: [
        fileHit({ path: '/scope/A.java', name: 'A.java' }),
        fileHit({ path: '/scope/B.sql', name: 'B.sql' }),
        fileHit({ path: '/scope/C.md', name: 'C.md' }),
        fileHit({ path: '/scope/D.doc', name: 'D.doc' }),
      ],
      timedOut: false,
    }),
  } as unknown as NativeNameProvider;
  let contentExts: string[] | undefined;
  const orch = new SearchOrchestrator({
    apps: appsFake,
    native: nativeFake,
    walk: { search: async () => ({ hits: [], truncated: false, timedOut: false }) } as unknown as WalkNameProvider,
    content: {
      search: async (ctx: { exts?: string[] }) => {
        contentExts = ctx.exts;
        return { hits: [fileHit({ path: '/scope/B.sql', name: 'B.sql', matchedBy: 'content' })] };
      },
    },
  });
  const signal = new AbortController().signal;

  const noExt = await orch.search({
    terms: [{ text: 'x', phrase: false }],
    dirs: ['/scope'],
    types: ['text', 'code'],
    mode: 'name',
    signal,
  });
  assert.deepEqual(noExt.files.map((f) => f.name).sort(), ['A.java', 'B.sql', 'C.md', 'D.doc'], '不传后缀时不过滤');

  const javaOnly = await orch.search({
    terms: [{ text: 'x', phrase: false }],
    dirs: ['/scope'],
    types: ['text', 'code'],
    exts: ['java'],
    mode: 'name',
    signal,
  });
  assert.deepEqual(javaOnly.files.map((f) => f.name), ['A.java'], '仅保留指定后缀');

  const multi = await orch.search({
    terms: [{ text: 'x', phrase: false }],
    dirs: ['/scope'],
    types: ['text', 'code'],
    exts: ['java', 'doc'],
    mode: 'name',
    signal,
  });
  assert.deepEqual(multi.files.map((f) => f.name).sort(), ['A.java', 'D.doc'], '多后缀 OR 关系（.doc 也能命中）');
  assert.deepEqual(multi.apps.map((a) => a.appId), ['app-1'], '应用结果不受后缀过滤影响');

  const withContent = await orch.search({
    terms: [{ text: 'x', phrase: false }],
    dirs: ['/scope'],
    types: ['text', 'code'],
    exts: ['sql'],
    mode: 'name+content',
    signal,
  });
  assert.deepEqual(contentExts, ['sql'], '后缀下推给内容 Provider');
  assert.deepEqual(withContent.files.map((f) => f.name), ['B.sql'], '内容命中也按后缀过滤');
}

// ============================================================
// 5. 应用 Provider：拼音 / 短语不触发拼音 / AND / 缓存
// ============================================================
{
  const installed: InstalledApp[] = [
    { appId: 'wx', name: '微信', detail: '/Applications/WeChat.app' },
    { appId: 'code', name: 'Visual Studio Code', detail: '/Applications/Visual Studio Code.app' },
    { appId: 'music', name: 'Music', detail: '/System/Applications/Music.app' },
  ];
  let listCalls = 0;
  const platform = {
    name: 'mac',
    listInstalledApps: async () => {
      listCalls += 1;
      return installed;
    },
  } as unknown as PlatformAdapter;

  const provider = new AppProvider(platform);

  const pinyinHit = await provider.search([{ text: 'wx', allowPinyin: true }]);
  assert.deepEqual(pinyinHit.map((h) => h.appId), ['wx']);

  const phraseMiss = await provider.search([{ text: 'wx', allowPinyin: false }]);
  assert.deepEqual(phraseMiss, [], '短语不允许拼音命中');

  const prefixHit = await provider.search([{ text: 'visual', allowPinyin: false }]);
  assert.deepEqual(prefixHit.map((h) => h.appId), ['code']);

  const detailHit = await provider.search([{ text: 'system/applications', allowPinyin: false }]);
  assert.deepEqual(detailHit.map((h) => h.appId), ['music'], '路径命中');

  const andHit = await provider.search([
    { text: 'visual', allowPinyin: false },
    { text: 'code', allowPinyin: false },
  ]);
  assert.deepEqual(andHit.map((h) => h.appId), ['code']);

  const andMiss = await provider.search([
    { text: 'visual', allowPinyin: false },
    { text: 'music', allowPinyin: false },
  ]);
  assert.deepEqual(andMiss, [], '多词 AND');

  assert.equal(listCalls, 1, '应用列表应缓存复用');

  // 排序：名称前缀命中优先于路径命中
  const ranked = await provider.search([{ text: 'music', allowPinyin: false }]);
  assert.equal(ranked[0].appId, 'music');
  assert.ok(ranked[0].score >= 760);
}

// ============================================================
// 6. 命令行输出解码：GBK（中文 Windows 控制台代码页）兜底
// ============================================================
{
  // 「工作台」的 GBK 编码；中文 Windows 下 es.exe 输出为 GBK，按 UTF-8 解码会变乱码
  const gbk = Buffer.from([0xb9, 0xa4, 0xd7, 0xf7, 0xcc, 0xa8]);
  assert.equal(decodeOutput(gbk), '工作台');
  assert.equal(decodeOutput(Buffer.from('工作台', 'utf8')), '工作台');
}

console.log('search.local.test.ts: OK');
