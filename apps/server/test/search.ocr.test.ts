/**
 * OCR 引擎单测（S11 验收，仅 macOS）：用 Swift 生成含文字的 PDF，
 * 经 Vision 引擎识别后断言文字命中；非 macOS 或缺少 swiftc 时跳过。
 * 运行：pnpm --filter @workbench/server exec tsx test/search.ocr.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createOcrEngine } from '../src/search/ocr/index.js';
import { OcrQueue } from '../src/search/ocr/queue.js';
import { ensureSchema, openIndexDatabase } from '../src/search/index/queries.js';
import { extractPdfFile } from '../src/search/extract/pdf.js';
import { which } from '../src/services/runtime.detector.js';

const execFileP = promisify(execFile);

const GENERATOR = String.raw`import AppKit
import CoreText
let path = CommandLine.arguments[1]
let data = NSMutableData()
let consumer = CGDataConsumer(data: data as CFMutableData)!
var box = CGRect(x: 0, y: 0, width: 595, height: 842)
let ctx = CGContext(consumer: consumer, mediaBox: &box, nil)!
ctx.beginPDFPage(nil)
ctx.setFillColor(NSColor.white.cgColor)
ctx.fill(box)
let attrs: [NSAttributedString.Key: Any] = [
  .font: NSFont.systemFont(ofSize: 56),
  .foregroundColor: NSColor.black
]
let attributed = NSAttributedString(string: "HELLO WORKBENCH 2026", attributes: attrs)
let line = CTLineCreateWithAttributedString(attributed)
ctx.textPosition = CGPoint(x: 50, y: 400)
CTLineDraw(line, ctx)
ctx.endPDFPage()
ctx.closePDF()
try! (data as Data).write(to: URL(fileURLWithPath: path))
`;

async function main(): Promise<void> {
  // 非 macOS / 缺 swiftc：引擎不可用路径
  const engine = createOcrEngine({ platform: 'win', dataDir: os.tmpdir() });
  assert.equal(engine.available, false, 'Windows 引擎不可用');
  assert.ok(engine.reason);

  if (process.platform !== 'darwin' || !which('swiftc')) {
    console.log('search.ocr.test.ts: SKIP (非 macOS 或缺少 swiftc)');
    return;
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-ocr-test-'));
  const genSource = path.join(dir, 'gen.swift');
  const genBinary = path.join(dir, 'gen');
  const pdfPath = path.join(dir, 'sample.pdf');
  fs.writeFileSync(genSource, GENERATOR, 'utf8');
  await execFileP('swiftc', ['-O', '-o', genBinary, genSource], { timeout: 120_000 });
  await execFileP(genBinary, [pdfPath], { timeout: 30_000 });

  // PDF 文字层抽取（pdfjs-dist）：应直接抽到文字，无需 OCR
  const pdfExtract = await extractPdfFile(pdfPath, 10 * 1024 * 1024);
  assert.equal(pdfExtract.state, 'indexed', pdfExtract.error ?? '');
  assert.ok(pdfExtract.text.toUpperCase().includes('HELLO'), 'PDF 文字层抽取命中');

  const vision = createOcrEngine({ platform: 'mac', dataDir: dir });
  assert.equal(vision.available, true, 'macOS Vision 引擎可用');

  const pages = await vision.recognize(pdfPath, { maxPages: 1 });
  assert.ok(pages.length >= 1, '至少识别一页');
  const text = pages.map((p) => p.text).join('\n').toUpperCase();
  assert.ok(text.includes('HELLO'), `识别结果应包含 HELLO，实际：${text.slice(0, 120)}`);
  assert.ok(text.includes('WORKBENCH'), '识别结果应包含 WORKBENCH');

  // OCR 队列：ocr_pending → 识别 → ocr_texts + files_fts + ocr_done
  const dbPath = path.join(dir, 'search-index.db');
  const db = openIndexDatabase(dbPath);
  ensureSchema(db);
  db.prepare(
    `INSERT INTO files(path, name, ext, kind, size, mtime, state) VALUES(?, ?, 'pdf', 'pdf', 1, ?, 'ocr_pending')`,
  ).run(pdfPath, 'sample.pdf', Date.now());
  db.close();

  const queue = new OcrQueue({ dbPath, engine: vision, maxPages: () => 1 });
  const result = await queue.runOnce();
  assert.equal(result.processed, 1, 'OCR 队列处理一页文档');
  assert.equal(result.pending, 0);

  const verify = openIndexDatabase(dbPath, true);
  try {
    const state = verify.prepare('SELECT state FROM files').get() as { state: string };
    assert.equal(state.state, 'ocr_done');
    const ocr = verify.prepare('SELECT text FROM ocr_texts').get() as { text: string };
    assert.ok(ocr.text.toUpperCase().includes('HELLO'), 'OCR 文本已入库');
    const hits = verify
      .prepare('SELECT COUNT(*) AS n FROM files_fts WHERE files_fts MATCH ?')
      .get('"hello"') as { n: number };
    assert.equal(hits.n, 1, 'OCR 文本已写入 FTS');
  } finally {
    verify.close();
  }

  // 引擎不可用：队列不消费
  const noEngine = createOcrEngine({ platform: 'win', dataDir: dir });
  const empty = await new OcrQueue({ dbPath, engine: noEngine, maxPages: () => 1 }).runOnce();
  assert.equal(empty.processed, 0);

  console.log('search.ocr.test.ts: OK');
}

await main();
