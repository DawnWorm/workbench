import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ExternalMdService } from '../src/services/external-md.service.js';

function writeFile(p: string, content: string): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

function main(): void {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-external-md-'));
  try {
    const root = path.join(base, 'root');
    const outside = path.join(base, 'outside');
    fs.mkdirSync(root, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });

    // 正常文件 + 应跳过项
    writeFile(path.join(root, 'a.md'), '# A\n');
    writeFile(path.join(root, 'sub', 'b.md'), '# B\r\n');
    writeFile(path.join(root, '.hidden', 'h.md'), '# H\n');
    writeFile(path.join(root, 'node_modules', 'n.md'), '# N\n');
    writeFile(path.join(root, 'sub', 'pic.png'), 'PNG');
    writeFile(path.join(root, 'sub', 'notes.txt'), 'TXT');
    writeFile(path.join(root, '.secret'), 'secret');
    // 超限文件（maxFileBytes=5，此文件 10 字节）
    writeFile(path.join(root, 'big.md'), 'x'.repeat(10));
    // 逃逸符号链接：root/link.md -> outside/evil.md
    writeFile(path.join(outside, 'evil.md'), '# evil\n');
    fs.symlinkSync(path.join(outside, 'evil.md'), path.join(root, 'link.md'));
    // 指向 root 自身的目录符号链接（防环）
    fs.symlinkSync(root, path.join(root, 'loop'));

    const recentFile = path.join(base, 'recent.json');
    const service = new ExternalMdService({ recentFile, maxFileBytes: 5 });

    // open：递归扫描 + 跳过规则 + 顶层优先
    const opened = service.open(root);
    assert.equal(opened.root, fs.realpathSync(root));
    const rels = opened.files.map((f) => f.relPath);
    assert.ok(rels.includes('a.md'), '应包含顶层 md');
    assert.ok(rels.includes('sub/b.md'), '应包含子目录 md');
    assert.ok(!rels.includes('.hidden/h.md'), '隐藏目录应跳过');
    assert.ok(!rels.includes('node_modules/n.md'), 'node_modules 应跳过');
    assert.ok(!rels.some((r) => r.includes('big.md')), '超限文件应跳过');
    assert.ok(!rels.includes('link.md'), '逃逸符号链接应跳过');
    assert.ok(!rels.some((r) => r.startsWith('loop/')), '自指符号链接不应产生重复项');
    assert.ok(rels.indexOf('a.md') < rels.indexOf('sub/b.md'), '顶层文件应排在子目录前');
    const sid = opened.sessionId;

    // readFile：LF 归一化 + eol
    const a = service.readFile(sid, 'a.md');
    assert.equal(a.body, '# A\n');
    assert.equal(a.eol, 'lf');
    const b = service.readFile(sid, 'sub/b.md');
    assert.equal(b.body, '# B\n', 'CRLF 正文读取时应归一化为 LF');
    assert.equal(b.eol, 'crlf');

    // 越界 / 绝对路径 / 非 md / 符号链接逃逸
    assert.throws(() => service.readFile(sid, '../evil.md'), /sys:externalPathInvalid/);
    assert.throws(() => service.readFile(sid, path.join(outside, 'evil.md')), /sys:externalPathInvalid/);
    assert.throws(() => service.readFile(sid, 'sub/notes.txt'), /sys:externalPathInvalid/);
    assert.throws(() => service.readFile(sid, 'link.md'), /sys:externalPathInvalid/);

    // writeFile：原子写 + CRLF 保留 + 末尾换行保留
    const w = service.writeFile(sid, { path: 'sub/b.md', body: '# B2\nline', expectedMtimeMs: b.mtimeMs });
    assert.equal(typeof w.mtimeMs, 'number');
    const rawB = fs.readFileSync(path.join(root, 'sub', 'b.md'), 'utf8');
    assert.equal(rawB, '# B2\r\nline\r\n', '应保留 CRLF 与末尾换行');
    const leftovers = fs.readdirSync(path.join(root, 'sub')).filter((n) => n.includes('wb-tmp'));
    assert.deepEqual(leftovers, [], '原子写后不应残留临时文件');

    // 冲突：过期 mtime → 409
    assert.throws(
      () => service.writeFile(sid, { path: 'sub/b.md', body: 'x', expectedMtimeMs: b.mtimeMs - 5000 }),
      /sys:externalFileConflict/,
    );

    // readResource：图片 mime、目录 / 隐藏文件 / 越界拒绝
    const res = service.readResource(sid, 'sub/pic.png');
    assert.equal(res.mime, 'image/png');
    assert.ok(fs.existsSync(res.abs));
    assert.throws(() => service.readResource(sid, 'sub'), /sys:externalResourceNotFound/);
    assert.throws(() => service.readResource(sid, '.secret'), /sys:externalResourceNotFound/);
    assert.throws(() => service.readResource(sid, '../evil.md'), /sys:externalResourceNotFound/);

    // listFiles 刷新：新增文件可见
    writeFile(path.join(root, 'c.md'), '# C\n');
    assert.ok(service.listFiles(sid).files.some((f) => f.relPath === 'c.md'));

    // 最近文件夹：仅 path / openedAt
    const recent = service.recentFolders();
    assert.ok(recent.some((r) => r.path === fs.realpathSync(root)));
    assert.ok(recent.every((r) => typeof r.path === 'string' && typeof r.openedAt === 'number'));

    // close：释放会话，后续 404
    service.close(sid);
    assert.throws(() => service.listFiles(sid), /sys:externalSessionNotFound/);

    // open 非目录 / 不存在
    assert.throws(() => service.open(path.join(root, 'a.md')), /sys:externalPathInvalid/);
    assert.throws(() => service.open(path.join(base, 'nope')), /sys:externalPathInvalid/);

    console.log('external-md.service.test: OK');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main();
