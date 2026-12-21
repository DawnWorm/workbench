/**
 * Office / PDF 抽取单测（S9 验收）：docx/xlsx/pptx 文本、加密与损坏、PDF 依赖缺失降级、
 * 预扫描纳入 pdf/office 类型。
 * 运行：pnpm --filter @workbench/server exec tsx test/search.extract.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SEARCH_INDEX_CONFIG, type SearchSettings } from '@workbench/shared';
import { extractOfficeFile } from '../src/search/extract/office.js';
import { extractPdfFile } from '../src/search/extract/pdf.js';
import { extractByKind } from '../src/search/extract/index.js';
import { prescan } from '../src/search/index/manifest.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-search-extract-'));

/** 生成最小 ZIP（stored 方式；本测试的读取器不校验 CRC） */
function makeZip(entries: Array<{ name: string; content: string; encrypted?: boolean }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.content, 'utf8');
    const flags = entry.encrypted ? 1 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const write = (name: string, buf: Buffer): string => {
  const file = path.join(root, name);
  fs.writeFileSync(file, buf);
  return file;
};

const LIMIT = 10 * 1024 * 1024;

// ============================================================
// 1. docx：读取 document.xml 的 w:t 文本
// ============================================================
{
  const docx = write(
    'report.docx',
    makeZip([
      {
        name: 'word/document.xml',
        content:
          '<w:document><w:body><w:p><w:r><w:t>项目报告</w:t></w:r></w:p>' +
          '<w:p><w:r><w:t>Hello Office &amp; More</w:t></w:r></w:p></w:body></w:document>',
      },
    ]),
  );
  const result = await extractOfficeFile(docx, LIMIT);
  assert.equal(result.state, 'indexed');
  assert.ok(result.text.includes('项目报告'));
  assert.ok(result.text.includes('Hello Office & More'), '解码 XML 实体');
}

// ============================================================
// 2. xlsx：sharedStrings 与内联文本
// ============================================================
{
  const xlsx = write(
    'sales.xlsx',
    makeZip([
      {
        name: 'xl/sharedStrings.xml',
        content: '<sst><si><t>销售额</t></si><si><t>Sales</t></si></sst>',
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        content: '<worksheet><sheetData><row><c t="inlineStr"><is><t>季度汇总</t></is></c></row></sheetData></worksheet>',
      },
    ]),
  );
  const result = await extractOfficeFile(xlsx, LIMIT);
  assert.equal(result.state, 'indexed');
  assert.ok(result.text.includes('销售额'));
  assert.ok(result.text.includes('Sales'));
  assert.ok(result.text.includes('季度汇总'));
}

// ============================================================
// 3. pptx：slides 的 a:t 文本
// ============================================================
{
  const pptx = write(
    'deck.pptx',
    makeZip([
      { name: 'ppt/slides/slide1.xml', content: '<p:sld><a:t>标题一</a:t><a:t>要点 A</a:t></p:sld>' },
      { name: 'ppt/slides/slide2.xml', content: '<p:sld><a:t>标题二</a:t></p:sld>' },
    ]),
  );
  const result = await extractOfficeFile(pptx, LIMIT);
  assert.equal(result.state, 'indexed');
  assert.ok(result.text.includes('标题一'));
  assert.ok(result.text.includes('要点 A'));
  assert.ok(result.text.includes('标题二'));
}

// ============================================================
// 4. 加密 / 损坏 / 无文本 / 超限
// ============================================================
{
  const encrypted = write(
    'secret.docx',
    makeZip([{ name: 'word/document.xml', content: '<w:t>secret</w:t>', encrypted: true }]),
  );
  assert.equal((await extractOfficeFile(encrypted, LIMIT)).state, 'failed');
  assert.match((await extractOfficeFile(encrypted, LIMIT)).error ?? '', /加密/);

  const broken = write('broken.docx', Buffer.from('not a zip'));
  assert.equal((await extractOfficeFile(broken, LIMIT)).state, 'failed');

  const empty = write(
    'empty.docx',
    makeZip([{ name: 'word/document.xml', content: '<w:document><w:body></w:body></w:document>' }]),
  );
  assert.equal((await extractOfficeFile(empty, LIMIT)).state, 'no_text');

  assert.equal((await extractOfficeFile(empty, 10)).state, 'skipped', '超过上限跳过');
}

// ============================================================
// 5. PDF：无效文件解析失败且不抛错（真实文字层抽取见 search.ocr.test）
// ============================================================
{
  const pdf = write('manual.pdf', Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n%%EOF'));
  const result = await extractPdfFile(pdf, LIMIT);
  assert.equal(result.state, 'failed');
  assert.ok(result.error && result.error.length > 0);
}

// ============================================================
// 6. 预扫描纳入 pdf / office 类型
// ============================================================
{
  const scope = path.join(root, 'scope');
  fs.mkdirSync(scope, { recursive: true });
  fs.writeFileSync(path.join(scope, 'a.docx'), makeZip([{ name: 'word/document.xml', content: '<w:t>x</w:t>' }]));
  fs.writeFileSync(path.join(scope, 'b.pdf'), Buffer.from('%PDF-1.4'));
  fs.writeFileSync(path.join(scope, 'c.txt'), 'plain');
  const settings: SearchSettings = {
    defaultDirs: [scope],
    contentEnabled: true,
    autoRefresh: false,
    index: { ...DEFAULT_SEARCH_INDEX_CONFIG, typeGroups: ['pdf', 'office'], excludes: [] },
  };
  const scan = await prescan(settings);
  assert.deepEqual(scan.candidates.map((c) => c.name).sort(), ['a.docx', 'b.pdf']);
  assert.equal(scan.byKind.office, 1);
  assert.equal(scan.byKind.pdf, 1);
}

// ============================================================
// 7. 图片：OCR 开启进入待识别，关闭时跳过
// ============================================================
{
  const image = write('photo.png', Buffer.from('not a real png'));
  const withOcr = await extractByKind('image', image, { ...DEFAULT_SEARCH_INDEX_CONFIG, ocr: true });
  assert.equal(withOcr.state, 'ocr_pending', 'OCR 开启时图片进入待识别');
  const withoutOcr = await extractByKind('image', image, { ...DEFAULT_SEARCH_INDEX_CONFIG, ocr: false });
  assert.equal(withoutOcr.state, 'skipped', 'OCR 关闭时图片跳过');
}

// ============================================================
// 8. 预扫描在 OCR 开启时纳入图片类型
// ============================================================
{
  const scope = path.join(root, 'image-scope');
  fs.mkdirSync(scope, { recursive: true });
  fs.writeFileSync(path.join(scope, 'd.png'), 'x');
  const settings: SearchSettings = {
    defaultDirs: [scope],
    contentEnabled: true,
    autoRefresh: false,
    index: { ...DEFAULT_SEARCH_INDEX_CONFIG, typeGroups: ['image'], ocr: true, excludes: [] },
  };
  const scan = await prescan(settings);
  assert.deepEqual(scan.candidates.map((c) => c.name), ['d.png']);
  assert.equal(scan.byKind.image, 1);
}

console.log('search.extract.test.ts: OK');
