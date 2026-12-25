/**
 * 最小 store ZIP 读写器单测（无测试框架，按仓库既有约定用 node:assert 直跑）。
 *
 * 运行：pnpm --filter @workbench/server exec tsx ../../packages/shared/src/zip.test.ts
 * 覆盖：CRC32 / writer / reader / 空文件 / 长文件名 / UTF-8 / 损坏包。
 */
import assert from 'node:assert/strict';
import { crc32, createZip, readZip } from './zip';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

// ---------- CRC32 已知向量 ----------
assert.equal(crc32(new Uint8Array(0)), 0);
assert.equal(crc32(encoder.encode('123456789')), 0xcbf43926);
assert.equal(crc32(encoder.encode('hello')), 0x3610a686);

// ---------- 空包 ----------
{
  const bytes = createZip([]);
  assert.equal(bytes.length, 22);
  // EOCD 签名
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(0, true), 0x06054b50);
  assert.deepEqual(readZip(bytes), []);
}

// ---------- 往返：多条目、顺序、二进制、空内容 ----------
{
  const bin = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) bin[i] = i;
  const entries = [
    { name: 'notes/n1.md', data: encoder.encode('# 笔记一\n正文') },
    { name: 'empty.txt', data: new Uint8Array(0) },
    { name: 'assets/pic.bin', data: bin },
    { name: 'a.json', data: encoder.encode('{"k":1}') },
  ];
  const bytes = createZip(entries);
  // 本地头 / EOCD 签名与 UTF-8 标志位
  assert.equal(new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true), 0x04034b50);
  assert.equal(new DataView(bytes.buffer, bytes.byteOffset).getUint16(6, true), 0x0800);
  assert.equal(
    new DataView(bytes.buffer, bytes.byteOffset).getUint32(bytes.length - 22, true),
    0x06054b50,
  );

  const back = readZip(bytes);
  assert.equal(back.length, entries.length);
  assert.deepEqual(
    back.map((e) => e.name),
    entries.map((e) => e.name),
  );
  for (let i = 0; i < entries.length; i += 1) {
    assert.deepEqual(back[i].data, entries[i].data);
  }
}

// ---------- UTF-8 文件名与内容 ----------
{
  const name = '笔记/中文名称-🚀.md';
  const content = '你好，世界！こんにちは';
  const bytes = createZip([{ name, data: encoder.encode(content) }]);
  const back = readZip(bytes);
  assert.equal(back.length, 1);
  assert.equal(back[0].name, name);
  assert.equal(decoder.decode(back[0].data), content);
}

// ---------- 长文件名 ----------
{
  const longName = `${'a'.repeat(200)}/${'目录'.repeat(20)}/${'b'.repeat(120)}.txt`;
  const bytes = createZip([{ name: longName, data: encoder.encode('long') }]);
  const back = readZip(bytes);
  assert.equal(back[0].name, longName);
  assert.equal(decoder.decode(back[0].data), 'long');
}

// ---------- 损坏包 ----------
{
  const valid = createZip([{ name: 'a.txt', data: encoder.encode('abc') }]);
  const copy = (src: Uint8Array): Uint8Array => src.slice();
  const centralOffset = new DataView(valid.buffer, valid.byteOffset, valid.byteLength).getUint32(
    valid.length - 22 + 16,
    true,
  );

  // 过短
  assert.throws(() => readZip(new Uint8Array(0)), /Invalid zip: too small/);
  assert.throws(() => readZip(new Uint8Array(21)), /Invalid zip: too small/);
  // 无 EOCD
  assert.throws(() => readZip(new Uint8Array(64).fill(1)), /Invalid zip: EOCD not found/);
  // 中央目录越界
  {
    const bad = copy(valid);
    new DataView(bad.buffer, bad.byteOffset).setUint32(bad.length - 22 + 16, 0xffff, true);
    assert.throws(() => readZip(bad), /Invalid zip: central directory out of range/);
  }
  // 中央目录头签名损坏
  {
    const bad = copy(valid);
    bad[centralOffset] = 0;
    assert.throws(() => readZip(bad), /Invalid zip: central directory header invalid/);
  }
  // 非 store 压缩方法
  {
    const bad = copy(valid);
    new DataView(bad.buffer, bad.byteOffset).setUint16(centralOffset + 10, 8, true);
    assert.throws(() => readZip(bad), /Invalid zip: unsupported compression method: 8/);
  }
  // 本地头签名损坏
  {
    const bad = copy(valid);
    bad[0] = 0;
    assert.throws(() => readZip(bad), /Invalid zip: local header invalid/);
  }
  // 条目数据越界
  {
    const bad = copy(valid);
    new DataView(bad.buffer, bad.byteOffset).setUint32(centralOffset + 20, 0xffff, true);
    assert.throws(() => readZip(bad), /Invalid zip: entry data out of range/);
  }
  // 条目名长度越界
  {
    const bad = copy(valid);
    new DataView(bad.buffer, bad.byteOffset).setUint16(centralOffset + 28, 0xffff, true);
    assert.throws(() => readZip(bad), /Invalid zip: entry name out of range/);
  }
}

// ---------- 不安全条目名 ----------
{
  const data = encoder.encode('x');
  for (const name of ['../evil.txt', 'a/../../evil.txt', '/abs/path.txt', '\\win\\abs.txt', 'C:/win.txt']) {
    const bytes = createZip([{ name, data }]);
    assert.throws(() => readZip(bytes), /Invalid zip: unsafe entry name/);
  }
  // 正常相对路径不受影响
  assert.equal(readZip(createZip([{ name: 'dir/ok.txt', data }]))[0].name, 'dir/ok.txt');
}

console.log('zip.test: OK');
