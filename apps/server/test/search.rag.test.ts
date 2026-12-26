/**
 * RAG 检索单测（tasks 5.1–5.4）：
 * - chunker 边界（空文件 / CRLF / 超长段 / 中文 / 代码行号）
 * - planQuery（关键词 / 长中文滑窗 / 单字无词项 / mode=all）
 * - 覆盖度打分、预算打包、maxPerDoc 去重
 * - 临时索引库：检索主路径、OCR 文本、ocr_pending 跳过、作用域拒绝、降级码、缓存命中
 * 运行：pnpm --filter @workbench/server exec tsx test/search.rag.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_SEARCH_INDEX_CONFIG,
  tokenizeForIndex,
  type IndexStatus,
  type Note,
  type NoteSummary,
  type SearchSettings,
  type Settings,
} from '@workbench/shared';
import { buildIndex } from '../src/search/index/builder.js';
import { prescan } from '../src/search/index/manifest.js';
import { searchManifestFingerprint } from '../src/search/index-status.js';
import { ensureSchema, openIndexDatabase } from '../src/search/index/queries.js';
import { chunkText, normalizeNewlines } from '../src/search/rag/chunker.js';
import { planQuery } from '../src/search/rag/query-planner.js';
import { coverageOf, packBudget, scoreChunk } from '../src/search/rag/scoring.js';
import { RagService } from '../src/search/rag/rag.service.js';
import { resolveScope } from '../src/routes/search.routes.js';

// ============================================================
// 1. chunker 边界
// ============================================================
{
  assert.deepEqual(chunkText('text', ''), [], '空文件不产生分块');
  assert.deepEqual(chunkText('text', '   \n\n  '), [], '纯空白不产生分块');

  const crlf = '# 标题\r\n\r\n第一段内容\r\n\r\n第二段内容\r\n';
  const normalized = normalizeNewlines(crlf);
  const crlfChunks = chunkText('text', crlf);
  assert.ok(crlfChunks.length >= 1);
  for (const chunk of crlfChunks) {
    assert.equal(chunk.text, normalized.slice(chunk.startOffset, chunk.endOffset), 'CRLF 偏移与规范化文本一致');
    assert.equal(chunk.text.includes('\r'), false, '分块文本不含 CR');
  }

  const long = '这是一个用于验证超长段落回退切分的句子。'.repeat(200);
  const longChunks = chunkText('text', long);
  assert.ok(longChunks.length > 1, '超长段落被切成多块');
  for (let i = 0; i < longChunks.length; i++) {
    const chunk = longChunks[i];
    assert.equal(chunk.text, long.slice(chunk.startOffset, chunk.endOffset), '超长段落偏移一致');
    if (i > 0) assert.ok(chunk.startOffset < longChunks[i - 1].endOffset, '相邻块保留重叠');
  }

  const chinese = '# 部署脚本\n\n部署脚本需要先配置环境变量。\n\n然后执行安装命令。\n';
  const chineseChunks = chunkText('text', chinese);
  assert.equal(chineseChunks.length, 1, '短中文文档合并为一块');
  assert.ok(chineseChunks[0].text.includes('部署脚本'));
  assert.equal(chineseChunks[0].startLine, 1);

  const code = Array.from({ length: 130 }, (_, index) => `const line${index + 1} = ${index + 1};`).join('\n');
  const codeChunks = chunkText('code', code);
  assert.equal(codeChunks.length, 3, '130 行按 60 行窗口、10 行重叠切成 3 块');
  assert.equal(codeChunks[0].startLine, 1);
  assert.equal(codeChunks[0].endLine, 60);
  assert.equal(codeChunks[1].startLine, 51);
  assert.equal(codeChunks[1].endLine, 110);
  assert.equal(codeChunks[2].startLine, 101);
  assert.equal(codeChunks[2].endLine, 130);
  const lines = code.split('\n');
  const firstLine = codeChunks[0].text.split('\n')[0];
  assert.equal(firstLine, lines[0], '代码块按行号回读原文一致');
}

// ============================================================
// 2. planQuery
// ============================================================
{
  const keywordsPlan = planQuery('部署脚本怎么配置', ['部署', '脚本']);
  assert.deepEqual(keywordsPlan.keywords, ['部署', '脚本']);
  assert.equal(keywordsPlan.exprs.length, 2);
  assert.equal(keywordsPlan.andExpr?.includes(' AND '), true);
  assert.equal(keywordsPlan.orExpr?.includes(' OR '), true);
  assert.equal(keywordsPlan.mode, 'all', '默认严格 AND');

  const cjkPlan = planQuery('服务网关接口文档');
  assert.deepEqual(cjkPlan.subterms, ['服务网关', '网关接口', '接口文档'], '长中文 4 字窗口、步长 2');
  assert.equal(cjkPlan.exprs.length, 3);
  assert.equal(cjkPlan.keywords[0], '服务网关接口文档', '回显保留原词');

  const single = planQuery('查');
  assert.equal(single.exprs.length, 0, '中文单字无有效词项');
  assert.equal(single.andExpr, null);

  const english = planQuery('HttpGatewayISTTest');
  assert.equal(english.exprs.length, 1);
  assert.equal(english.mode, 'all');
}

// ============================================================
// 3. 覆盖度打分 / 预算打包 / maxPerDoc
// ============================================================
{
  const all = scoreChunk({ text: '部署脚本配置说明', name: 'guide.md', bm25Norm: 1, subterms: ['部署', '脚本'] });
  const half = scoreChunk({ text: '部署说明', name: 'guide.md', bm25Norm: 1, subterms: ['部署', '脚本'] });
  assert.equal(all.coverage, 1);
  assert.equal(half.coverage, 0.5);
  assert.ok(all.score > half.score, '覆盖度越高得分越高');
  assert.deepEqual(all.matchedTerms, ['部署', '脚本']);
  assert.equal(coverageOf('abc', ['a', 'z']), 0.5);

  const items = Array.from({ length: 5 }, (_, index) => ({
    docKey: `doc${index}`,
    score: 1 - index * 0.1,
    chunk: { text: 'x'.repeat(600) },
  }));
  const packed = packBudget(items, { topK: 8, budgetChars: 1000, maxPerDoc: 3 });
  const chars = packed.reduce((total, item) => total + item.chunk.text.length, 0);
  assert.ok(chars <= 1000, '预算截断');
  assert.equal(packed.length, 1, '第二块会超预算，被跳过');

  const sameDoc = Array.from({ length: 3 }, (_, index) => ({
    docKey: 'same',
    score: 1 - index * 0.1,
    chunk: { text: 'y'.repeat(100) },
  }));
  const limited = packBudget(sameDoc, { topK: 8, budgetChars: 8000, maxPerDoc: 2 });
  assert.equal(limited.length, 2, '单文档最多 maxPerDoc 块');
  assert.ok(limited[1].score < sameDoc[1].score, '同文档后续块施加多样性惩罚');
}

// ============================================================
// 4. 临时索引库：检索主路径 / OCR / 降级 / 缓存
// ============================================================
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-rag-'));
const scope = path.join(root, 'scope');
fs.mkdirSync(path.join(scope, 'docs'), { recursive: true });
fs.writeFileSync(
  path.join(scope, 'docs', 'deploy.md'),
  '# 部署脚本\n\n部署脚本需要先配置环境变量。\n\n执行安装命令后重启服务。\n',
);
fs.writeFileSync(
  path.join(scope, 'docs', 'deploy.ts'),
  'export function deployScript() {\n  // 部署脚本入口\n  return "deploy";\n}\n',
);

const search: SearchSettings = {
  defaultDirs: [scope],
  contentEnabled: true,
  autoRefresh: false,
  index: {
    ...DEFAULT_SEARCH_INDEX_CONFIG,
    typeGroups: ['text', 'code'],
    excludes: [],
    maxTextBytes: 1024 * 1024,
  },
};
const fingerprint = searchManifestFingerprint(search);
const dbPath = path.join(root, 'search-index.db');
const scan = await prescan(search);
await buildIndex({
  settings: search,
  fingerprint,
  buildPath: dbPath,
  candidates: scan.candidates,
  signal: new AbortController().signal,
  onProgress: () => {},
});

const insertRow = (
  db: ReturnType<typeof openIndexDatabase>,
  row: { file: string; name: string; kind: string; state: string; text?: string },
): number => {
  const info = db
    .prepare(
      `INSERT INTO files(path, name, ext, kind, size, mtime, state) VALUES(?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(row.file, row.name, path.extname(row.name).replace('.', ''), row.kind, 1, Date.now(), row.state);
  const id = Number(info.lastInsertRowid);
  if (row.text) {
    db.prepare('INSERT INTO files_fts(rowid, body) VALUES(?, ?)').run(id, tokenizeForIndex(row.text).join(' '));
  }
  return id;
};

const ocrFile = path.join(scope, 'scan.png');
const pendingFile = path.join(scope, 'pending.png');
const failedFile = path.join(scope, 'missing.txt');
{
  const db = openIndexDatabase(dbPath);
  ensureSchema(db);
  const ocrId = insertRow(db, {
    file: ocrFile,
    name: 'scan.png',
    kind: 'image',
    state: 'ocr_done',
    text: '扫描件里的部署说明',
  });
  db.prepare('INSERT INTO ocr_texts(file_id, text, pages_done, created_at) VALUES(?, ?, ?, ?)').run(
    ocrId,
    '扫描件里的部署说明',
    1,
    Date.now(),
  );
  db.close();
}

const note: Note = {
  id: 'note-1',
  name: '部署笔记',
  description: '',
  body: '# 部署\n\n部署脚本需要先配置环境变量，然后执行安装命令。\n',
  createdAt: Date.now(),
  updatedAt: Date.now(),
};
const noteSummary: NoteSummary = note;
// 派生（fork）笔记：正文含 fork 围栏，快照命令里的唯一标记不应进入 RAG 分块
const forkSnap = {
  v: 1,
  kind: 'tool',
  tool: {
    sourceId: 't-rag',
    name: 'RAG 本地副本',
    type: 'command',
    command: {
      start: {
        steps: [
          {
            name: 's',
            type: 'inline',
            command: 'echo FORKRAGTOKEN-smoke',
            shell: 'bash',
            timeout: 0,
            display: 'background',
            onFail: 'abort',
          },
        ],
      },
      stop: { steps: [] },
      healthChecks: [],
    },
  },
};
const forkNote: Note = {
  id: 'note-fork',
  name: '派生笔记',
  description: '',
  body: [
    '# 部署派生',
    '',
    '```wb-tool',
    'id=t-rag',
    'name=RAG 本地副本',
    'mode=fork',
    'unit=u-rag',
    'origin=t-rag',
    'originName=RAG 本地副本',
    '---',
    JSON.stringify(forkSnap, null, 2),
    '```',
    '',
    '普通正文：部署与派生说明',
  ].join('\n'),
  createdAt: Date.now(),
  updatedAt: Date.now(),
};
const notes = {
  list: () => [noteSummary, forkNote],
  get: (id: string) => {
    if (id === note.id) return note;
    if (id === forkNote.id) return forkNote;
    throw new Error('not found');
  },
};

const baseStatus: IndexStatus = {
  state: 'ready',
  serving: true,
  servingVersion: 'current',
  filesIndexed: 2,
  sizeBytes: 1,
  manifestFingerprint: fingerprint,
  ocr: { available: true, pending: 0, done: 1 },
};

const makeService = (overrides: { search?: Partial<SearchSettings>; status?: IndexStatus; timeBudgetMs?: number } = {}) => {
  const current = { ...search, ...overrides.search };
  const settings = { get: () => ({ search: current }) as Settings };
  return new RagService({
    dbPath,
    settings,
    indexStatus: () => overrides.status ?? baseStatus,
    notes,
    timeBudgetMs: overrides.timeBudgetMs,
  });
};

const rag = makeService();

// 4.1 主路径：文件分块 + 引用 + 计划
{
  const result = await rag.retrieve(
    { query: '部署脚本怎么配置', keywords: ['部署', '脚本'], includeNotes: false, includeOcr: false },
    { dirs: [scope], types: ['text', 'code'] },
  );
  assert.ok(result.chunks.length > 0, '关键词命中文件分块');
  assert.ok(result.stats.candidates > 0);
  for (const chunk of result.chunks) {
    assert.ok(chunk.text.length > 0);
    assert.ok(chunk.citation.includes('#L'));
    assert.equal(chunk.source, 'file');
    assert.ok(chunk.endOffset > chunk.startOffset);
  }
  assert.equal(result.degraded, null);
  assert.equal(result.plan.keywords.length, 2);
}

// 4.2 缓存命中
{
  await rag.retrieve({ query: '部署', keywords: ['部署'], includeNotes: false, includeOcr: false }, {
    dirs: [scope],
    types: ['text', 'code'],
  });
  const second = await rag.retrieve(
    { query: '部署', keywords: ['部署'], includeNotes: false, includeOcr: false },
    { dirs: [scope], types: ['text', 'code'] },
  );
  assert.ok(second.stats.cacheHits >= 1, '同文件二次检索命中缓存');
}

// 4.3 OCR 文本路径
{
  const result = await rag.retrieve(
    { query: '部署', keywords: ['部署'], includeNotes: false, includeOcr: true },
    { dirs: [scope], types: ['text', 'code', 'image'] },
  );
  const ocrChunk = result.chunks.find((chunk) => chunk.source === 'ocr');
  assert.ok(ocrChunk, 'OCR 完成文件从 ocr_texts 回读');
  assert.equal(ocrChunk?.path, ocrFile);
  assert.ok(ocrChunk?.text.includes('扫描件里的部署说明'));
}

// 4.4 笔记纳入
{
  const result = await rag.retrieve(
    { query: '部署', keywords: ['部署'], includeNotes: true, includeOcr: false },
    { dirs: [scope], types: ['text', 'code'] },
  );
  const noteChunk = result.chunks.find((chunk) => chunk.source === 'note');
  assert.ok(noteChunk, '笔记正文纳入检索');
  assert.equal(noteChunk?.noteId, note.id);
  assert.ok(noteChunk?.citation.startsWith(`note:${note.id}#L`));
  assert.ok(result.docs.some((doc) => doc.noteId === note.id));
}

// 4.4b 派生（fork）笔记：快照内容不进入 RAG 分块（唯一标记不命中；普通正文仍可命中）
{
  const result = await rag.retrieve(
    { query: 'FORKRAGTOKEN', keywords: ['FORKRAGTOKEN'], includeNotes: true, includeOcr: false },
    { dirs: [scope], types: ['text', 'code'] },
  );
  assert.equal(result.chunks.some((chunk) => chunk.source === 'note' && chunk.noteId === forkNote.id), false, 'fork 快照内容不入 RAG 分块');
  assert.equal(result.chunks.some((chunk) => chunk.text.includes('FORKRAGTOKEN')), false);
  // 同笔记普通正文仍可命中
  const plain = await rag.retrieve(
    { query: '派生说明', keywords: ['派生说明'], includeNotes: true, includeOcr: false },
    { dirs: [scope], types: ['text', 'code'] },
  );
  const hit = plain.chunks.find((chunk) => chunk.source === 'note' && chunk.noteId === forkNote.id);
  assert.ok(hit, 'fork 笔记普通正文仍可被 RAG 命中');
  assert.ok(hit?.text.includes('派生说明'));
  assert.equal(hit?.text.includes('FORKRAGTOKEN'), false);
}

// 4.5 ocr_pending 跳过 + 降级
{
  const db = openIndexDatabase(dbPath);
  ensureSchema(db);
  insertRow(db, { file: pendingFile, name: 'pending.png', kind: 'image', state: 'ocr_pending', text: '部署待识别' });
  db.close();
  const result = await rag.retrieve(
    { query: '部署', keywords: ['部署'], includeNotes: false, includeOcr: true },
    { dirs: [scope], types: ['text', 'code', 'image'] },
  );
  assert.equal(result.chunks.some((chunk) => chunk.path === pendingFile), false, 'ocr_pending 文件被跳过');
  assert.equal(result.degraded?.code, 'ocr_pending');
}

// 4.6 抽取失败 + 降级
{
  const db = openIndexDatabase(dbPath);
  ensureSchema(db);
  insertRow(db, { file: failedFile, name: 'missing.txt', kind: 'text', state: 'indexed', text: '部署缺失文件' });
  db.close();
  const result = await rag.retrieve(
    { query: '部署', keywords: ['部署'], includeNotes: false, includeOcr: false },
    { dirs: [scope], types: ['text', 'code'] },
  );
  assert.equal(result.degraded?.code, 'extract_failed');
}

// 4.7 其余降级码
{
  const disabled = await makeService({ search: { contentEnabled: false } }).retrieve(
    { query: '部署', keywords: ['部署'] },
    { dirs: [scope], types: ['text'] },
  );
  assert.equal(disabled.degraded?.code, 'content_disabled');

  const notReady = await makeService({
    status: { ...baseStatus, state: 'not_built', serving: false },
  }).retrieve({ query: '部署', keywords: ['部署'] }, { dirs: [scope], types: ['text'] });
  assert.equal(notReady.degraded?.code, 'index_not_ready');

  const noTerm = await rag.retrieve({ query: '查' }, { dirs: [scope], types: ['text'] });
  assert.equal(noTerm.degraded?.code, 'no_effective_term');

  const emptyScope = await rag.retrieve({ query: '部署', keywords: ['部署'] }, { dirs: [scope], types: [] });
  assert.equal(emptyScope.degraded?.code, 'scope_empty');

  const timedOut = await makeService({ timeBudgetMs: -1 }).retrieve(
    { query: '部署', keywords: ['部署'] },
    { dirs: [scope], types: ['text', 'code'] },
  );
  assert.equal(timedOut.degraded?.code, 'timed_out');
}

// 4.8 作用域拒绝（复用 resolveScope 语义）
{
  const settings = { search } as Settings;
  assert.throws(() => resolveScope(settings, [path.join(root, 'elsewhere')], []), /目录不存在|不在检索范围/);
  assert.throws(() => resolveScope(settings, [], ['image']), /文件类型未启用/);
  assert.throws(() => resolveScope(settings, [], ['unknown']), /未知的文件类型/);
  const ok = resolveScope(settings, [], ['text']);
  assert.deepEqual(ok.types, ['text']);
  assert.equal(ok.dirs.length, 1);
}

// 4.9 多概念关键词：OR 兜底后允许只命中部分关键词（与检索页单关键词结果对齐）
{
  const termsFile = path.join(scope, 'docs', 'contract-terms.md');
  const termsText = '# 合同条款\n\n本条款自签署之日起生效，变更需双方书面确认。\n';
  fs.writeFileSync(termsFile, termsText);
  const db = openIndexDatabase(dbPath);
  ensureSchema(db);
  insertRow(db, {
    file: termsFile,
    name: 'contract-terms.md',
    kind: 'text',
    state: 'indexed',
    text: termsText,
  });
  db.close();

  const result = await rag.retrieve(
    {
      query: '电子协议条款相关的知识',
      keywords: ['电子', '协议', '条款'],
      includeNotes: false,
      includeOcr: false,
    },
    { dirs: [scope], types: ['text', 'code'] },
  );
  assert.equal(result.plan.mode, 'any', '无同时含全部关键词的文档时降级为 OR');
  const chunk = result.chunks.find((item) => item.path === termsFile);
  assert.ok(chunk, '只含部分关键词的文档仍被召回（不再被覆盖度过半门槛滤掉）');
  assert.deepEqual(chunk?.matchedTerms, ['条款'], 'matchedTerms 标注实际命中的子词');
}

console.log('search.rag.test.ts: OK');
