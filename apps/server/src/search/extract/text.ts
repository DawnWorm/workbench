import fs from 'node:fs/promises';
import type { Stats } from 'node:fs';

export type ExtractState = 'indexed' | 'no_text' | 'ocr_pending' | 'failed' | 'skipped';

export interface ExtractResult {
  text: string;
  state: ExtractState;
  error?: string;
}

const SNIFF_BYTES = 8192;

/** 二进制嗅探：前 8KB 含 NUL 视为二进制（§10.1） */
export function sniffBinary(buf: Buffer): boolean {
  return buf.subarray(0, SNIFF_BYTES).includes(0);
}

/** 编码识别：BOM → UTF-8 严格 → GB18030 回退（中文 Windows 老文件） */
export function decodeBuffer(buf: Buffer): string | null {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(buf.subarray(3));
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf.subarray(2));
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buf.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    /* 继续尝试 GB18030 */
  }
  try {
    return new TextDecoder('gb18030').decode(buf);
  } catch {
    return null;
  }
}

/** 文本 / 代码抽取：直读 + 编码识别；超上限 / 二进制 / 空文本分别标记（§10.1） */
export async function extractTextFile(file: string, maxBytes: number): Promise<ExtractResult> {
  let stat: Stats;
  try {
    stat = await fs.stat(file);
  } catch {
    return { text: '', state: 'failed', error: '无法读取文件' };
  }
  if (stat.size > maxBytes) {
    return { text: '', state: 'skipped', error: '超过单文件上限' };
  }
  let buf: Buffer;
  try {
    buf = await fs.readFile(file);
  } catch {
    return { text: '', state: 'failed', error: '读取失败' };
  }
  if (sniffBinary(buf)) {
    return { text: '', state: 'skipped', error: '二进制文件' };
  }
  const text = decodeBuffer(buf);
  if (text === null) {
    return { text: '', state: 'failed', error: '无法识别文本编码' };
  }
  const trimmed = text.trim();
  if (!trimmed) {
    return { text: '', state: 'no_text' };
  }
  return { text: trimmed, state: 'indexed' };
}
