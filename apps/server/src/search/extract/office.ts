import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import type { ExtractResult } from './text.js';

/**
 * Office 抽取（§10.1）：不引第三方库，直接解压 OOXML（docx/xlsx/pptx）读取 XML 文本。
 * 只保留文本、丢弃格式；加密文档标记 failed。
 */

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
  encrypted: boolean;
}

/** 单个条目解压上限，防止 zip 炸弹 */
const MAX_ENTRY_BYTES = 32 * 1024 * 1024;
const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

function findEocd(buf: Buffer): number {
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  return -1;
}

function readEntries(buf: Buffer): ZipEntry[] {
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('不是有效的 ZIP 文件');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < count && p + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(p) !== CENTRAL_SIG) break;
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const uncompressedSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      localOffset,
      encrypted: (flags & 1) === 1,
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readEntry(buf: Buffer, entry: ZipEntry): Buffer {
  const lo = entry.localOffset;
  if (lo + 30 > buf.length || buf.readUInt32LE(lo) !== LOCAL_SIG) {
    throw new Error('ZIP 条目损坏');
  }
  const nameLen = buf.readUInt16LE(lo + 26);
  const extraLen = buf.readUInt16LE(lo + 28);
  const start = lo + 30 + nameLen + extraLen;
  const data = buf.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return data;
  if (entry.method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES });
  throw new Error('不支持的压缩方式');
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, '&');
}

/** 从 XML 中按标签提取文本节点（标签内不含嵌套标签） */
function textNodes(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'g');
  const out: string[] = [];
  for (const match of xml.matchAll(re)) {
    const value = decodeXmlEntities(match[1]).trim();
    if (value) out.push(value);
  }
  return out;
}

function normalize(text: string): string {
  return text
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function readEntryText(buf: Buffer, entry: ZipEntry): string {
  return readEntry(buf, entry).toString('utf8');
}

function extractDocx(buf: Buffer, entries: ZipEntry[]): string {
  const parts = entries.filter(
    (e) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(e.name),
  );
  const chunks: string[] = [];
  for (const entry of parts) {
    chunks.push(...textNodes(readEntryText(buf, entry), 'w:t'));
  }
  return chunks.join('\n');
}

function extractPptx(buf: Buffer, entries: ZipEntry[]): string {
  const slides = entries
    .filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const chunks: string[] = [];
  for (const entry of slides) {
    chunks.push(...textNodes(readEntryText(buf, entry), 'a:t'));
  }
  return chunks.join('\n');
}

function extractXlsx(buf: Buffer, entries: ZipEntry[]): string {
  const parts = entries.filter((e) => e.name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name));
  const chunks: string[] = [];
  for (const entry of parts) {
    chunks.push(...textNodes(readEntryText(buf, entry), 't'));
  }
  return chunks.join('\n');
}

/** Office 抽取入口（docx / xlsx / pptx） */
export async function extractOfficeFile(file: string, maxBytes: number): Promise<ExtractResult> {
  let size: number;
  try {
    size = (await fs.stat(file)).size;
  } catch {
    return { text: '', state: 'failed', error: '无法读取文件' };
  }
  if (size > maxBytes) return { text: '', state: 'skipped', error: '超过单文件上限' };

  let buf: Buffer;
  try {
    buf = await fs.readFile(file);
  } catch {
    return { text: '', state: 'failed', error: '读取失败' };
  }

  let entries: ZipEntry[];
  try {
    entries = readEntries(buf);
  } catch (err) {
    return { text: '', state: 'failed', error: `无法解析 Office 文件：${(err as Error).message}` };
  }
  if (entries.some((e) => e.encrypted)) {
    return { text: '', state: 'failed', error: '加密文档，无法抽取文本' };
  }

  const ext = path.extname(file).toLowerCase();
  try {
    const text =
      ext === '.docx'
        ? extractDocx(buf, entries)
        : ext === '.pptx'
          ? extractPptx(buf, entries)
          : ext === '.xlsx'
            ? extractXlsx(buf, entries)
            : null;
    if (text === null) return { text: '', state: 'skipped', error: '不支持的 Office 类型' };
    const normalized = normalize(text);
    if (!normalized) return { text: '', state: 'no_text', error: '无文本内容' };
    return { text: normalized, state: 'indexed' };
  } catch (err) {
    return { text: '', state: 'failed', error: `Office 解析失败：${(err as Error).message}` };
  }
}
