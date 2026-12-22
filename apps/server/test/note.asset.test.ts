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

    // 落在 <notesRoot>/assets；图片 kind=image、原名保留
    const saved = service.save({ filename: 'a.png', mime: 'image/png', dataBase64: PNG_BASE64 });
    assert.ok(fs.existsSync(path.join(root, 'assets', saved.filename)), '应落在 notes/assets');
    assert.equal(saved.kind, 'image');
    assert.equal(saved.originalName, 'a.png');
    assert.equal(saved.mime, 'image/png');

    // 内容相同复用文件名且只落一份
    const again = service.save({ filename: 'b.png', mime: 'image/png', dataBase64: PNG_BASE64 });
    assert.equal(again.filename, saved.filename);
    assert.equal(fs.readdirSync(path.join(root, 'assets')).length, 1);

    // 中文 / 空格原名：落盘名恒 ASCII，原名保留
    const chinese = service.save({ filename: '中文 图.png', mime: 'image/png', dataBase64: PNG_BASE64 });
    assert.match(chinese.filename, /^[A-Za-z0-9._-]+$/);
    assert.equal(chinese.originalName, '中文 图.png');

    // mime 空串：按扩展名兜底
    const noMime = service.save({ filename: 'fallback.png', mime: '', dataBase64: PNG_BASE64 });
    assert.equal(noMime.mime, 'image/png');

    // 危险扩展名与未知扩展名拒绝
    assert.throws(
      () => service.save({ filename: 'evil.exe', mime: 'application/octet-stream', dataBase64: PNG_BASE64 }),
      /sys:noteAssetTypeInvalid/,
    );
    assert.throws(
      () => service.save({ filename: 'unknown.xyz', mime: 'application/octet-stream', dataBase64: PNG_BASE64 }),
      /sys:noteAssetTypeInvalid/,
    );

    // 附件（txt）：kind=attachment，50MB 上限
    const txt = service.save({
      filename: '说明.txt',
      mime: 'text/plain',
      dataBase64: Buffer.from('hello attachment').toString('base64'),
    });
    assert.equal(txt.kind, 'attachment');
    assert.equal(txt.originalName, '说明.txt');
    assert.match(txt.filename, /\.txt$/);

    // 分类策略：图片 5MB / 附件 50MB / 危险拒绝 / 仅下载
    assert.equal(NoteAssetService.classify('a.png', 'image/png').limit, 5 * 1024 * 1024);
    assert.equal(NoteAssetService.classify('a.zip', 'application/zip').limit, 50 * 1024 * 1024);
    assert.equal(NoteAssetService.classify('a.exe', 'application/octet-stream').rejected, true);
    assert.equal(NoteAssetService.classify('a.html', 'text/html').downloadOnly, true);

    // 路径穿越拒绝
    assert.throws(
      () => service.save({ filename: '../../etc/passwd', mime: 'image/png', dataBase64: PNG_BASE64 }),
      /sys:noteAssetNameInvalid/,
    );
    assert.equal(service.resolve('../../etc/passwd'), undefined);

    // 图片体积上限（>5MB）
    const big = Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64');
    assert.throws(
      () => service.save({ filename: 'big.png', mime: 'image/png', dataBase64: big }),
      /sys:noteAssetTooLarge/,
    );

    // 附件体积上限（>50MB）
    const bigAttachment = Buffer.alloc(50 * 1024 * 1024 + 1).toString('base64');
    assert.throws(
      () => service.save({ filename: 'big.zip', mime: 'application/zip', dataBase64: bigAttachment }),
      /sys:noteAttachmentTooLarge/,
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
