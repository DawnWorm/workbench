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

    // 7) 批量永久删除：去重 / 不存在进 missing / 非法名整体拒绝 / 空数组 no-op
    const delA = service.save('tool', { id: 'tool-a', name: 'A' });
    const delB = service.save('note', { id: 'note-b', name: 'B' });
    const missingName = 'note-missing-1.json';

    // 7.1 正常批量删除（含重复文件名去重、不存在条目）
    const res1 = service.removeMany([delA.file, delA.file, delB.file, missingName]);
    assert.equal(res1.deleted, 2);
    assert.deepEqual(res1.missing, [missingName]);
    assert.equal(fs.existsSync(path.join(dir, delA.file)), false);
    assert.equal(fs.existsSync(path.join(dir, delB.file)), false);
    // 未提交删除的备份保持不变
    assert.ok(fs.existsSync(path.join(dir, first.file)));

    // 7.2 重复提交已删除文件 → 幂等
    const res2 = service.removeMany([delA.file]);
    assert.equal(res2.deleted, 0);
    assert.deepEqual(res2.missing, [delA.file]);

    // 7.3 非法文件名整体拒绝，且同批合法文件不被误删
    const keep = service.save('pipeline', { id: 'pipe-keep', name: 'K' });
    for (const bad of [['../evil.json'], ['notes.txt'], [''], [keep.file, '../evil.json']]) {
      assert.throws(() => service.removeMany(bad), /backupInvalid/);
    }
    assert.throws(() => service.removeMany(null as unknown as string[]), /backupInvalid/);
    assert.ok(fs.existsSync(path.join(dir, keep.file)));

    // 7.4 空数组 no-op
    assert.deepEqual(service.removeMany([]), { deleted: 0, missing: [] });

    console.log('backup.service.test: OK');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

await main();
