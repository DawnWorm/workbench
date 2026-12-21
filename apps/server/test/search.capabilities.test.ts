/**
 * 能力检测 + 内置攻略笔记单测（S10 验收）：幂等种子、不覆盖用户改动、能力结构。
 * 运行：pnpm --filter @workbench/server exec tsx test/search.capabilities.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store/store.js';
import { NoteFileService } from '../src/services/note.file.service.js';
import { GuideNoteService } from '../src/search/guide-notes.service.js';
import { CapabilitiesService } from '../src/search/capabilities.service.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-search-cap-'));
const store = new Store(dataDir);
const files = new NoteFileService(path.join(dataDir, 'notes'));
const platform = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux';
const guides = new GuideNoteService({ store, files, platform });
const expectedKeys =
  platform === 'mac'
    ? ['ocr.mac-version']
    : platform === 'win'
      ? ['native.everything', 'ocr.win-zh']
      : ['ocr.linux-pdftoppm', 'ocr.linux-tesseract'];

// ============================================================
// 1. 攻略笔记：按平台幂等种子 + 清理其它平台 + 不覆盖用户改动
// ============================================================
{
  guides.ensure();
  const ids = guides.guideNoteIds();
  assert.deepEqual(Object.keys(ids).sort(), [...expectedKeys].sort(), '仅种下当前平台的攻略');
  const nb = store.findNotebookByBuiltinKey('env-setup');
  assert.ok(nb, '内置笔记本已创建');
  assert.equal(nb?.name, 'workbench环境准备', '内置笔记本已更名');
  assert.equal(store.listNotes().length, expectedKeys.length);

  const note = store.findNoteByBuiltinKey(expectedKeys[0]);
  assert.ok(note);
  assert.equal(note.executable, true, '攻略笔记可执行');
  assert.ok(note.file.endsWith('.md'));

  // 用户编辑后再次 ensure：内容保持不变，id 不变，不重复创建
  files.write(note.file, '# 用户改写的内容');
  guides.ensure();
  assert.deepEqual(guides.guideNoteIds(), ids, 'id 稳定');
  assert.equal(store.listNotes().length, expectedKeys.length, '不重复创建');
  assert.equal(files.read(note.file), '# 用户改写的内容', '不覆盖用户改动');
}

// 1b. 其它平台的历史内置笔记会被清理（正文文件一并删除）
{
  const otherKey = platform === 'linux' ? 'ocr.win-zh' : 'ocr.linux-tesseract';
  const base = store.findNoteByBuiltinKey(expectedKeys[0]);
  assert.ok(base);
  const legacyFile = files.fileOf('legacy', 'legacy0000');
  files.write(legacyFile, 'legacy');
  store.createBuiltinNote({ ...base!, id: 'legacy0000', file: legacyFile }, otherKey);
  assert.equal(store.listNotesByBuiltinKey(otherKey).length, 1, '已构造历史遗留笔记');

  guides.ensure();
  assert.equal(store.listNotesByBuiltinKey(otherKey).length, 0, '清理其它平台历史笔记');
  assert.equal(files.read(legacyFile), undefined, '清理正文文件');
  assert.equal(store.listNotes().length, expectedKeys.length, '清理后数量恢复');
}

// ============================================================
// 2. 能力检测：结构完整，OCR 当前不可用且检查项带攻略 id
// ============================================================
{
  const caps = new CapabilitiesService({ platform, guides });
  const info = await caps.get();
  const ids = guides.guideNoteIds();

  assert.equal(info.platform, platform);
  assert.equal(typeof info.pdf.available, 'boolean');
  assert.equal(typeof info.nativeName.available, 'boolean');
  assert.equal(info.ocr.available, false, '当前版本未接入 OCR 引擎');
  assert.ok(info.ocr.reason && info.ocr.reason.length > 0);
  assert.ok(info.ocr.checks.length >= 1, '至少一个环境检查项');
  assert.ok(info.ocr.checks.every((c) => typeof c.key === 'string' && typeof c.ok === 'boolean'));

  const expectedGuide =
    platform === 'mac' ? ids['ocr.mac-version'] : platform === 'win' ? ids['ocr.win-zh'] : ids['ocr.linux-tesseract'];
  assert.ok(
    info.ocr.checks.some((c) => c.guideNoteId === expectedGuide),
    '检查项关联对应平台攻略笔记',
  );

  // 缓存命中返回同一对象
  const cached = await caps.get();
  assert.equal(cached, info, '30s 内命中缓存');
  const forced = await caps.get(true);
  assert.notEqual(forced, info, 'force 重新探测');

  // 注入可用引擎：capabilities.ocr.available 反映引擎状态
  const capsWithEngine = new CapabilitiesService({
    platform,
    guides,
    ocrEngine: { name: 'vision', available: true, recognize: async () => [] },
  });
  const withEngine = await capsWithEngine.get();
  assert.equal(withEngine.ocr.available, true, '引擎可用时能力为 true');
  assert.equal(withEngine.ocr.reason, undefined);
}

// ============================================================
// 2b. Windows：OCR 检查项反映真实引擎状态
// ============================================================
if (platform === 'win') {
  const ids = guides.guideNoteIds();
  const available = new CapabilitiesService({
    platform: 'win',
    guides,
    ocrEngine: { name: 'windows', available: true, recognize: async () => [] },
  });
  const infoAvailable = await available.get(true);
  const okCheck = infoAvailable.ocr.checks.find((c) => c.key === 'win-ocr-lang');
  assert.ok(okCheck, '存在 Windows OCR 检查项');
  assert.equal(okCheck?.ok, true, '引擎可用时检查项通过');
  assert.equal(okCheck?.detail, '已安装中文 OCR 语言包');
  assert.equal(okCheck?.guideNoteId, ids['ocr.win-zh'], '仍关联 Windows 安装攻略');

  const missing = new CapabilitiesService({
    platform: 'win',
    guides,
    ocrEngine: {
      name: 'windows',
      available: false,
      reason: '未检测到中文 OCR 语言包',
      recognize: async () => [],
    },
  });
  const infoMissing = await missing.get(true);
  const missingCheck = infoMissing.ocr.checks.find((c) => c.key === 'win-ocr-lang');
  assert.ok(missingCheck);
  assert.equal(missingCheck?.ok, false, '引擎不可用时检查项不通过');
  assert.equal(missingCheck?.detail, '未检测到中文 OCR 语言包');
}

// ============================================================
// 3. Windows：Everything 手动关联 / 常见目录自动探测 / 不可用攻略
// ============================================================
{
  const es = path.join(dataDir, 'es.exe');
  fs.writeFileSync(es, 'stub');

  const caps = new CapabilitiesService({ platform: 'win', guides, esPath: () => es });
  const info = await caps.get(true);
  assert.equal(info.nativeName.available, true, '手动关联后原生文件名搜索可用');
  assert.equal(info.nativeName.backend, 'everything (manual)');

  // 路径被清除后不再走手动关联（是否自动探测到 es 取决于本机环境）
  const cleared = new CapabilitiesService({ platform: 'win', guides, esPath: () => undefined });
  const info2 = await cleared.get(true);
  assert.notEqual(info2.nativeName.backend, 'everything (manual)', '清除后不再使用手动关联');
  if (fs.existsSync('C:\\Program Files\\Everything\\es.exe')) {
    assert.equal(info2.nativeName.available, true, '常见目录自动探测到 es.exe');
    assert.equal(info2.nativeName.backend, 'everything');
  }

  // 完全不可用：返回原因与 Everything 攻略 id
  const ids = guides.guideNoteIds();
  const missing = new CapabilitiesService({
    platform: 'win',
    guides,
    esPath: () => undefined,
    findCli: () => undefined,
  });
  const info3 = await missing.get(true);
  assert.equal(info3.nativeName.available, false, '完全不可用时原生文件名不可用');
  assert.ok(info3.nativeName.reason && info3.nativeName.reason.length > 0, '给出不可用原因');
  assert.equal(info3.nativeName.guideNoteId, ids['native.everything'], '关联 Everything 安装攻略');
}

console.log('search.capabilities.test.ts: OK');
