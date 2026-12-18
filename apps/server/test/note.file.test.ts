import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NoteFileService } from '../src/services/note.file.service.js';

function main(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-note-file-'));
  try {
    const files = new NoteFileService(root);

    // 文件名：中文保留、非法字符过滤、id 后缀
    const file = files.fileOf('我的:笔记*测试', '1234567890abcdef');
    assert.ok(file.endsWith('-12345678.md'), `got ${file}`);
    assert.ok(file.includes('我的笔记测试'), `got ${file}`);
    assert.ok(!/[\\/:*?"<>|]/.test(file));

    // 空名称回退 note
    assert.ok(files.fileOf('   ', 'abcdefgh').startsWith('note-'));

    // 原子写 + 读
    files.write(file, '# 标题\n正文');
    assert.equal(files.read(file), '# 标题\n正文');
    assert.equal(files.read('missing-file.md'), undefined);

    // 路径穿越拒绝
    assert.throws(() => files.write('../evil.md', 'x'), /sys:noteFileInvalid/);
    assert.throws(() => files.read('..\\evil.md'), /sys:noteFileInvalid/);

    // 重命名
    const next = files.fileOf('改名', '1234567890abcdef');
    files.rename(file, next);
    assert.equal(files.read(file), undefined);
    assert.equal(files.read(next), '# 标题\n正文');

    // list 只收 .md，跳过 assets 子目录
    fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(root, 'assets', 'a.png'), 'x');
    const list = files.list();
    assert.deepEqual(list.sort(), [next].sort());

    // 删除
    files.remove(next);
    assert.equal(files.read(next), undefined);

    console.log('note.file.test: OK');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main();
