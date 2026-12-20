import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BackupService } from '../src/services/backup.service.js';

async function main(): Promise<void> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-backup-'));
  try {
    const dir = path.join(base, 'backups');
    const service = new BackupService(dir);

    // 1) 保存：持久目录、文件内容含完整快照
    const tool = { id: 'tool-1', name: '编译代码', type: 'command', command: { start: { steps: [] } } };
    const first = service.save('tool', tool);
    assert.ok(first.file.startsWith('tool-tool-1-'));
    const backupPath = path.join(dir, first.file);
    assert.ok(fs.existsSync(backupPath));
    const raw = JSON.parse(fs.readFileSync(backupPath, 'utf8')) as {
      version: number;
      kind: string;
      entityId: string;
      name: string;
      entity: { type: string };
    };
    assert.equal(raw.version, 1);
    assert.equal(raw.kind, 'tool');
    assert.equal(raw.entityId, 'tool-1');
    assert.equal(raw.name, '编译代码');
    assert.equal(raw.entity.type, 'command');

    // 2) 列表：倒序 + 摘要字段 + 持久目录
    await new Promise((r) => setTimeout(r, 5));
    const second = service.save('note', { id: 'note-1', name: '部署笔记', body: '# hi' });
    const listed = service.list();
    assert.equal(listed.dir, dir);
    assert.equal(listed.items.length, 2);
    assert.equal(listed.items[0].file, second.file);
    assert.equal(listed.items[0].kind, 'note');
    assert.equal(listed.items[1].file, first.file);

    // 3) 读取：按文件名返回完整记录
    const read = service.read(first.file);
    assert.equal(read.record.entityId, 'tool-1');
    assert.deepEqual(read.record.entity, tool);

    // 4) 非法文件名 / 路径穿越拒绝
    assert.throws(() => service.read('../evil.json'), /backupInvalid/);
    assert.throws(() => service.read('notes.txt'), /backupInvalid/);
    assert.throws(() => service.read('not-exist.json'), /backupNotFound/);

    // 5) 损坏文件不阻断列表
    fs.writeFileSync(path.join(dir, 'broken.json'), '{oops', 'utf8');
    assert.equal(service.list().items.length, 2);

    // 6) 恢复成功后移除备份（已恢复条目不再出现在最近删除）
    service.remove(second.file);
    assert.equal(service.list().items.length, 1);
    assert.equal(service.list().items[0].file, first.file);
    assert.throws(() => service.remove(second.file), /backupNotFound/);

    console.log('backup.service.test: OK');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

await main();
