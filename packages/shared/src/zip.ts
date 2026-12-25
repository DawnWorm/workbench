/**
 * 最小 store ZIP 读写器（无压缩、UTF-8 文件名），前后端共用。
 *
 * 仅支持 PKZIP 规范中的 store（compression method = 0）；不加密、不分卷。
 * 写入：CRC32 + 本地文件头 + 中央目录 + EOCD；读取：EOCD → 中央目录 → 本地头。
 */

export interface ZipEntry {
  /** 条目名（使用 `/` 分隔；UTF-8） */
  name: string;
  data: Uint8Array;
}

/** CRC32 查表（IEEE 802.3 多项式 0xEDB88320） */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/** 计算 CRC32（返回无符号 32 位整数） */
export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const FLAG_UTF8 = 0x0800;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getFullYear());
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  return { time: dosTime & 0xffff, date: dosDate & 0xffff };
}

function writeU16(view: DataView, offset: number, value: number): void {
  view.setUint16(offset, value & 0xffff, true);
}

function writeU32(view: DataView, offset: number, value: number): void {
  view.setUint32(offset, value >>> 0, true);
}

/**
 * 打包为 store ZIP。
 *
 * @param entries 条目列表（按给定顺序写入）
 * @returns ZIP 字节
 */
export function createZip(entries: ZipEntry[]): Uint8Array {
  const { time: dosTime, date: dosDate } = dosDateTime(new Date());
  const encoded = entries.map((entry) => ({ name: encoder.encode(entry.name), data: entry.data }));

  // 先计算总长度
  let localSize = 0;
  let centralSize = 0;
  for (const entry of encoded) {
    localSize += 30 + entry.name.length + entry.data.length;
    centralSize += 46 + entry.name.length;
  }
  const total = localSize + centralSize + 22;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  let offset = 0;
  const localOffsets: number[] = [];
  for (const entry of encoded) {
    localOffsets.push(offset);
    const crc = crc32(entry.data);
    const size = entry.data.length;
    writeU32(view, offset, SIG_LOCAL);
    writeU16(view, offset + 4, 20);
    writeU16(view, offset + 6, FLAG_UTF8);
    writeU16(view, offset + 8, 0); // store
    writeU16(view, offset + 10, dosTime);
    writeU16(view, offset + 12, dosDate);
    writeU32(view, offset + 14, crc);
    writeU32(view, offset + 18, size);
    writeU32(view, offset + 22, size);
    writeU16(view, offset + 26, entry.name.length);
    writeU16(view, offset + 28, 0);
    out.set(entry.name, offset + 30);
    out.set(entry.data, offset + 30 + entry.name.length);
    offset += 30 + entry.name.length + size;
  }

  const centralStart = offset;
  for (let i = 0; i < encoded.length; i += 1) {
    const entry = encoded[i];
    const crc = crc32(entry.data);
    const size = entry.data.length;
    writeU32(view, offset, SIG_CENTRAL);
    writeU16(view, offset + 4, 20); // version made by
    writeU16(view, offset + 6, 20); // version needed
    writeU16(view, offset + 8, FLAG_UTF8);
    writeU16(view, offset + 10, 0); // store
    writeU16(view, offset + 12, dosTime);
    writeU16(view, offset + 14, dosDate);
    writeU32(view, offset + 16, crc);
    writeU32(view, offset + 20, size);
    writeU32(view, offset + 24, size);
    writeU16(view, offset + 28, entry.name.length);
    writeU16(view, offset + 30, 0); // extra
    writeU16(view, offset + 32, 0); // comment
    writeU16(view, offset + 34, 0); // disk start
    writeU16(view, offset + 36, 0); // internal attrs
    writeU32(view, offset + 38, 0); // external attrs
    writeU32(view, offset + 42, localOffsets[i]);
    out.set(entry.name, offset + 46);
    offset += 46 + entry.name.length;
  }

  const centralSizeActual = offset - centralStart;
  writeU32(view, offset, SIG_EOCD);
  writeU16(view, offset + 4, 0);
  writeU16(view, offset + 6, 0);
  writeU16(view, offset + 8, encoded.length);
  writeU16(view, offset + 10, encoded.length);
  writeU32(view, offset + 12, centralSizeActual);
  writeU32(view, offset + 16, centralStart);
  writeU16(view, offset + 20, 0);
  offset += 22;

  return out.subarray(0, offset);
}

/** 校验条目名：拒绝空名、绝对路径与 `..` 路径段 */
function isSafeEntryName(name: string): boolean {
  if (!name) return false;
  if (name.startsWith('/') || name.startsWith('\\')) return false;
  if (/^[A-Za-z]:/.test(name)) return false;
  const parts = name.split(/[\\/]+/);
  return !parts.includes('..');
}

function corrupt(message: string): Error {
  return new Error(`Invalid zip: ${message}`);
}

/**
 * 解析 store ZIP。
 *
 * @param bytes ZIP 字节
 * @returns 条目列表（保持中央目录顺序）
 * @throws 结构损坏、非 store 压缩、条目名不安全时抛错
 */
export function readZip(bytes: Uint8Array): ZipEntry[] {
  if (bytes.length < 22) throw corrupt('too small');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // 从尾部向前定位 EOCD（最多扫描 22 + 65535 字节）
  let eocd = -1;
  const minPos = Math.max(0, bytes.length - 22 - 0xffff);
  for (let i = bytes.length - 22; i >= minPos; i -= 1) {
    if (view.getUint32(i, true) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw corrupt('EOCD not found');

  const totalEntries = view.getUint16(eocd + 10, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (centralOffset >= bytes.length) throw corrupt('central directory out of range');

  const entries: ZipEntry[] = [];
  let pos = centralOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > bytes.length || view.getUint32(pos, true) !== SIG_CENTRAL) {
      throw corrupt('central directory header invalid');
    }
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const nameStart = pos + 46;
    if (nameStart + nameLen > bytes.length) throw corrupt('entry name out of range');
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
    if (!isSafeEntryName(name)) throw corrupt(`unsafe entry name: ${name}`);
    if (method !== 0) throw corrupt(`unsupported compression method: ${method}`);

    // 读取本地文件头以定位数据起点
    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== SIG_LOCAL) {
      throw corrupt('local header invalid');
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length) throw corrupt('entry data out of range');
    const data = bytes.slice(dataStart, dataEnd);
    entries.push({ name, data });

    pos = nameStart + nameLen + extraLen + commentLen;
  }

  return entries;
}
