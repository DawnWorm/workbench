import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NoteAssetService } from '../src/services/note.asset.service.js';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function main(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-note-asset-'));
  try {
    const service = new NoteAssetService(root);

    // 落在 <notesRoot>/assets
    const saved = service.save({ filename: 'a.png', mime: 'image/png', dataBase64: PNG_BASE64 });
    assert.ok(fs.existsSync(path.join(root, 'assets', saved.filename)), '应落在 notes/assets');

    // 内容相同复用文件名且只落一份
    const again = service.save({ filename: 'b.png', mime: 'image/png', dataBase64: PNG_BASE64 });
    assert.equal(again.filename, saved.filename);
    assert.equal(fs.readdirSync(path.join(root, 'assets')).length, 1);

    // 类型白名单
    assert.throws(
      () => service.save({ filename: 'x.txt', mime: 'text/plain', dataBase64: PNG_BASE64 }),
      /sys:noteAssetTypeInvalid/,
    );

    // 路径穿越拒绝
    assert.throws(
      () => service.save({ filename: '../../etc/passwd', mime: 'image/png', dataBase64: PNG_BASE64 }),
      /sys:noteAssetNameInvalid/,
    );
    assert.equal(service.resolve('../../etc/passwd'), undefined);

    // 体积上限（>5MB）
    const big = Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64');
    assert.throws(
      () => service.save({ filename: 'big.png', mime: 'image/png', dataBase64: big }),
      /sys:noteAssetTooLarge/,
    );

    // preserveName：按原名落盘；同名不同内容冲突
    const keep = service.save({ filename: 'keep.png', mime: 'image/png', dataBase64: PNG_BASE64, preserveName: true });
    assert.equal(keep.filename, 'keep.png');
    assert.ok(fs.existsSync(path.join(root, 'assets', 'keep.png')));
    const other = Buffer.from('different-content').toString('base64');
    assert.throws(
      () => service.save({ filename: 'keep.png', mime: 'image/png', dataBase64: other, preserveName: true }),
      /sys:noteAssetConflict/,
    );

    // 读取与删除
    assert.ok(service.readBase64('keep.png'));
    service.removeFile('keep.png');
    assert.equal(service.resolve('keep.png'), undefined);

    console.log('note.asset.test: OK');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main();
