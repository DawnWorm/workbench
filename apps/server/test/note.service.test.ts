import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NoteTransferPackage } from '@workbench/shared';
import { Store } from '../src/store/store.js';
import { NoteFileService } from '../src/services/note.file.service.js';
import { NoteAssetService } from '../src/services/note.asset.service.js';
import { NoteService } from '../src/services/note.service.js';
import { NotebookService } from '../src/services/notebook.service.js';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function tempDir(tag: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `wb-note-${tag}-`));
}

function main(): void {
  const dataDir = tempDir('svc');
  const store = new Store(dataDir);
  const notesRoot = path.join(dataDir, 'notes');
  const files = new NoteFileService(notesRoot);
  const assets = new NoteAssetService(notesRoot);
  const service = new NoteService(store, files, assets);
  const notebooks = new NotebookService(store);

  try {
    // create：正文落盘、get 可读
    const note = service.create({ name: '第一篇', body: '# Hello', description: 'desc' });
    assert.equal(service.get(note.id).body, '# Hello');
    assert.equal(files.list().length, 1);

    // 正文文件缺失兜底
    const noteFile = files.list()[0];
    fs.unlinkSync(path.join(notesRoot, noteFile));
    const missing = service.get(note.id);
    assert.equal(missing.body, '');
    assert.equal(missing.bodyMissing, true);

    // update 改名触发文件重命名
    const renamed = service.update(note.id, { name: '第二篇', body: 'new body' });
    assert.equal(renamed.name, '第二篇');
    assert.equal(service.get(note.id).body, 'new body');
    assert.ok(files.list().some((f) => f.includes('第二篇')));

    // 共享图片：删一篇不删文件，删最后一篇才清理
    const other = service.create({ name: '另一篇', body: '' });
    const saved = assets.save({ filename: 'shared.png', mime: 'image/png', dataBase64: PNG_BASE64 });
    service.addAsset(note.id, saved);
    service.addAsset(other.id, saved);
    const abs = path.join(notesRoot, 'assets', saved.filename);
    assert.ok(fs.existsSync(abs));
    service.remove(note.id);
    assert.ok(fs.existsSync(abs), '仍被另一篇引用时不能删');
    service.remove(other.id);
    assert.ok(!fs.existsSync(abs), '最后一篇删除后应清理图片');

    // 删除笔记同时清理正文文件
    const third = service.create({ name: '第三篇', body: 'x' });
    service.remove(third.id);
    assert.equal(files.list().length, 0);

    // importMeta：同名加后缀 + 笔记本复用/新建 + noteIdMap
    const nb = notebooks.create({ name: '导入笔记本' });
    service.create({ name: '同名', body: '' });
    const pkg: NoteTransferPackage = {
      version: 1,
      exportedAt: new Date().toISOString(),
      notebooks: [{ ...nb, id: 'old-nb', name: '导入笔记本', createdAt: 1, updatedAt: 1 }],
      notes: [
        {
          id: 'old-1',
          name: '同名',
          description: '',
          body: 'body-1',
          notebookId: 'old-nb',
          createdAt: 100,
          updatedAt: 100,
        },
      ],
      assets: [],
    };
    const res = service.importMeta(pkg);
    assert.equal(res.importedNotes, 1);
    assert.equal(res.createdNotebooks, 0, '同名笔记本应复用');
    const newId = res.noteIdMap['old-1'];
    assert.ok(newId);
    const imported = service.get(newId);
    assert.equal(imported.name, '同名 (2)');
    assert.equal(imported.body, 'body-1');
    assert.equal(imported.notebookId, nb.id, '旧笔记本 id 应映射到既有 id');
    assert.equal(imported.createdAt, 100, 'createdAt 保留');

    // 非法 version：不写库、不落文件
    const before = service.list().length;
    const fileCount = files.list().length;
    assert.throws(
      () => service.importMeta({ ...pkg, version: 2 as unknown as 1 }),
      /sys:noteImportInvalid/,
    );
    assert.equal(service.list().length, before);
    assert.equal(files.list().length, fileCount);

    // 两批连续导入：noteIdMap 不冲突
    const r1 = service.importMeta({ ...pkg, notes: [{ ...pkg.notes[0], id: 'batch-1' }] });
    const r2 = service.importMeta({ ...pkg, notes: [{ ...pkg.notes[0], id: 'batch-1' }] });
    assert.notEqual(r1.noteIdMap['batch-1'], r2.noteIdMap['batch-1']);

    // 导出：资源条目带 originalName / kind；未登记资源按 filename + image 回退
    const exportNote = service.create({ name: '导出笔记', body: '' });
    const img = assets.save({ filename: '中文图.png', mime: 'image/png', dataBase64: PNG_BASE64 });
    service.addAsset(exportNote.id, img);
    const att = assets.save({
      filename: '说明.txt',
      mime: 'text/plain',
      dataBase64: Buffer.from('hi').toString('base64'),
    });
    service.addAsset(exportNote.id, att);
    // 未登记资源：直接落盘，模拟旧数据/外部放入
    const orphanName = 'orphan.png';
    fs.writeFileSync(path.join(notesRoot, 'assets', orphanName), Buffer.from(PNG_BASE64, 'base64'));
    service.update(exportNote.id, {
      body: `![图](assets/${img.filename}) [附件](assets/${att.filename}) ![旧](assets/${orphanName})`,
    });
    const exported = service.export([exportNote.id]);
    assert.equal(exported.missingAssets.length, 0);
    const imgEntry = exported.payload.assets.find((a) => a.filename === img.filename);
    const attEntry = exported.payload.assets.find((a) => a.filename === att.filename);
    const orphanEntry = exported.payload.assets.find((a) => a.filename === orphanName);
    assert.equal(imgEntry?.originalName, '中文图.png');
    assert.equal(imgEntry?.kind, 'image');
    assert.equal(attEntry?.originalName, '说明.txt');
    assert.equal(attEntry?.kind, 'attachment');
    assert.equal(orphanEntry?.originalName, orphanName, '未登记资源原名回退 filename');
    assert.equal(orphanEntry?.kind, 'image', '未登记资源类别回退 image');

    console.log('note.service.test: OK');
  } finally {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  // create 失败补偿：DB 抛错时删除已写文件
  {
    const dir = tempDir('comp');
    const localFiles = new NoteFileService(path.join(dir, 'notes'));
    const localAssets = new NoteAssetService(path.join(dir, 'notes'));
    const failingStore = {
      listNotes: () => [],
      createNote: () => { throw new Error('db down'); },
    } as unknown as Store;
    const svc = new NoteService(failingStore, localFiles, localAssets);
    assert.throws(() => svc.create({ name: '会失败', body: 'x' }), /db down/);
    assert.equal(localFiles.list().length, 0, 'DB 失败应清理已写文件');
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main();
