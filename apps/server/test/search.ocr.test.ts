/**
 * OCR 引擎单测（S11 验收）：
 * - Windows：用 System.Drawing 生成含文字图片，经 Windows.Media.Ocr 识别并走队列；
 * - macOS：用 Swift 生成含文字 PDF，经 Vision 识别并走队列；
 * 非对应平台或引擎不可用时跳过对应用例。
 * 运行：pnpm --filter @workbench/server exec tsx test/search.ocr.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createOcrEngine } from '../src/search/ocr/index.js';
import type { OcrEngine } from '../src/search/ocr/types.js';
import { OcrQueue } from '../src/search/ocr/queue.js';
import { ensureSchema, openIndexDatabase } from '../src/search/index/queries.js';
import { extractPdfFile } from '../src/search/extract/pdf.js';
import { which } from '../src/services/runtime.detector.js';

const execFileP = promisify(execFile);

const WIN_IMAGE_GENERATOR = String.raw`param([string]$Path)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$bitmap = New-Object System.Drawing.Bitmap -ArgumentList 1400, 320
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.Clear([System.Drawing.Color]::White)
$font = New-Object System.Drawing.Font -ArgumentList 'Arial', 72, ([System.Drawing.FontStyle]::Bold)
$graphics.DrawString('HELLO WORKBENCH 2026', $font, [System.Drawing.Brushes]::Black, 30, 100)
$bitmap.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
$graphics.Dispose()
$bitmap.Dispose()
`;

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

async function generateWindowsImage(dir: string): Promise<string> {
  const script = path.join(dir, 'gen-image.ps1');
  const png = path.join(dir, 'sample.png');
  fs.writeFileSync(script, WIN_IMAGE_GENERATOR, 'utf8');
  await execFileP('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, png], {
    timeout: 30_000,
    windowsHide: true,
  });
  return png;
}

/** 生成最小单页文本 PDF（用于验证 Windows.Data.Pdf 渲染路径） */
function makePdf(text: string): Buffer {
  const objects: string[] = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
  objects[3] =
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>';
  const stream = `BT /F1 36 Tf 50 400 Td (${text}) Tj ET`;
  objects[5] = `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`;

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let i = 1; i <= 5; i++) {
    offsets[i] = Buffer.byteLength(pdf);
    pdf += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefStart = Buffer.byteLength(pdf);
  pdf += 'xref\n0 6\n0000000000 65535 f \n';
  for (let i = 1; i <= 5; i++) pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

async function main(): Promise<void> {
  // Windows 引擎：按本机真实可用性分支
  const winEngine = createOcrEngine({ platform: 'win', dataDir: os.tmpdir() });
  if (process.platform !== 'win32') {
    assert.equal(winEngine.available, false, '非 Windows 平台 Windows 引擎不可用');
    assert.ok(winEngine.reason);
  } else if (!winEngine.available) {
    console.log(`search.ocr.test.ts: Windows OCR 不可用（${winEngine.reason}），跳过 Windows 用例`);
  }

  if (process.platform === 'win32' && winEngine.available) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-ocr-win-'));
    const png = await generateWindowsImage(dir);

    const pages = await winEngine.recognize(png, { maxPages: 1 });
    assert.ok(pages.length >= 1, '至少识别一页');
    const text = pages.map((p) => p.text).join('\n').toUpperCase();
    assert.ok(text.includes('HELLO'), `识别结果应包含 HELLO，实际：${text.slice(0, 120)}`);
    assert.ok(text.includes('WORKBENCH'), '识别结果应包含 WORKBENCH');

    // PDF 渲染路径：Windows.Data.Pdf → BitmapDecoder → OCR
    const pdf = path.join(dir, 'sample.pdf');
    fs.writeFileSync(pdf, makePdf('HELLO WORKBENCH 2026'));
    const pdfPages = await winEngine.recognize(pdf, { maxPages: 1 });
    assert.ok(pdfPages.length >= 1, 'PDF 至少识别一页');
    const pdfText = pdfPages.map((p) => p.text).join('\n').toUpperCase();
    assert.ok(pdfText.includes('HELLO'), `PDF 识别结果应包含 HELLO，实际：${pdfText.slice(0, 120)}`);
    assert.ok(pdfText.includes('WORKBENCH'), 'PDF 识别结果应包含 WORKBENCH');

    // OCR 队列：ocr_pending → 识别 → ocr_texts + files_fts + ocr_done
    const dbPath = path.join(dir, 'search-index.db');
    const db = openIndexDatabase(dbPath);
    ensureSchema(db);
    db.prepare(
      `INSERT INTO files(path, name, ext, kind, size, mtime, state) VALUES(?, ?, 'png', 'image', 1, ?, 'ocr_pending')`,
    ).run(png, 'sample.png', Date.now());
    db.close();

    const queue = new OcrQueue({ dbPath, engine: winEngine, maxPages: () => 1 });
    const result = await queue.runOnce();
    assert.equal(result.processed, 1, 'Windows OCR 队列处理一张图片');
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
  }

  // macOS Vision 用例
  if (process.platform !== 'darwin' || !which('swiftc')) {
    console.log('search.ocr.test.ts: SKIP macOS Vision 用例（非 macOS 或缺少 swiftc）');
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
  const noEngine: OcrEngine = {
    name: 'none',
    available: false,
    reason: 'test',
    recognize: async () => [],
  };
  const empty = await new OcrQueue({ dbPath, engine: noEngine, maxPages: () => 1 }).runOnce();
  assert.equal(empty.processed, 0);

  console.log('search.ocr.test.ts: OK');
}

await main();
