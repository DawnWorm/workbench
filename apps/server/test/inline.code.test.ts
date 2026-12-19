import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ResolvedRuntime, Step } from '@workbench/shared';
import {
  classifyJavaCode,
  guessNodeFilename,
  inferJavaClassName,
  materializeInlineCode,
  sweepStaleInlineDirs,
  wrapJavaSnippet,
} from '../src/engine/inline.code.js';

function inlineStep(kind: 'python' | 'node' | 'java', code: string, cwd: string): Step {
  return {
    name: 'code',
    type: 'inline',
    command: code,
    shell: 'bash',
    runtime: { kind },
    cwd,
    timeout: 60,
    display: 'background',
    onFail: 'abort',
  };
}

function runtime(kind: 'python' | 'node' | 'java'): ResolvedRuntime {
  return {
    kind,
    interpreter: kind === 'python' ? 'python3' : kind === 'node' ? 'node' : 'java',
    vmArgs: [],
    classpath: [],
    modulePath: [],
    entry: '',
    env: {},
  };
}

async function main(): Promise<void> {
  // 1) Java 片段 / 完整源码识别（忽略注释与字符串）
  assert.equal(classifyJavaCode('System.out.print("hello world");'), 'snippet');
  assert.equal(classifyJavaCode('// class Fake\nSystem.out.print(1);'), 'snippet');
  assert.equal(classifyJavaCode('String s = "class Fake";'), 'snippet');
  assert.equal(
    classifyJavaCode('public class Main { public static void main(String[] a) {} }'),
    'source',
  );

  // 2) 类名提取与非法边界
  assert.equal(inferJavaClassName('public class Hello { }'), 'Hello');
  assert.equal(inferJavaClassName('class A {}'), 'A');
  assert.equal(inferJavaClassName('System.out.print(1);'), null);
  assert.equal(inferJavaClassName('public class 中文 { }'), null);

  // 3) 片段包装
  const wrapped = wrapJavaSnippet('System.out.print("hi");');
  assert.match(wrapped, /public class Main/);
  assert.match(wrapped, /System\.out\.print\("hi"\);/);

  // 4) Node 模块格式推断
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-inline-test-'));
  assert.equal(guessNodeFilename('import x from "x";', dir), '.mjs');
  assert.equal(guessNodeFilename('const x = require("x");', dir), '.cjs');
  assert.equal(guessNodeFilename('console.log(1);', dir), '.js');

  // 5) Python 落盘 + cleanup
  const py = materializeInlineCode(inlineStep('python', 'print("hi")', dir), runtime('python'));
  assert.ok(py);
  assert.equal(py!.step.type, 'script-file');
  assert.match(py!.step.command, /main\.py$/);
  assert.equal(py!.runtime.entry, py!.step.command);
  assert.equal(fs.readFileSync(py!.step.command, 'utf8'), 'print("hi")\n');
  py!.cleanup();
  assert.equal(fs.existsSync(path.dirname(py!.step.command)), false);

  // 6) Node 落盘（.cjs）
  const nd = materializeInlineCode(
    inlineStep('node', 'const x = require("fs");', dir),
    runtime('node'),
  );
  assert.ok(nd);
  assert.match(nd!.step.command, /main\.cjs$/);
  nd!.cleanup();

  // 7) Java 片段 → Main.java + entryKind=source
  const js = materializeInlineCode(
    inlineStep('java', 'System.out.print("hello world");', dir),
    runtime('java'),
  );
  assert.ok(js);
  assert.match(js!.step.command, /Main\.java$/);
  assert.equal(js!.runtime.entryKind, 'source');
  assert.match(fs.readFileSync(js!.step.command, 'utf8'), /public class Main/);
  js!.cleanup();

  // 8) Java 完整源码 → 类名文件
  const jf = materializeInlineCode(
    inlineStep('java', 'public class Hello { public static void main(String[] a) {} }', dir),
    runtime('java'),
  );
  assert.ok(jf);
  assert.match(jf!.step.command, /Hello\.java$/);
  jf!.cleanup();

  // 9) manifest 追加 / 移除
  const manifest = path.join(dir, 'manifest.json');
  const withManifest = materializeInlineCode(
    inlineStep('python', 'print(1)', dir),
    runtime('python'),
    { manifestPath: manifest, runId: 'run-1' },
  );
  assert.ok(withManifest);
  const entries = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { dir: string }[];
  assert.equal(entries.length, 1);
  withManifest!.cleanup();
  assert.deepEqual(JSON.parse(fs.readFileSync(manifest, 'utf8')), []);

  // 10) 启动 sweep 清理过期目录
  const staleDir = path.join(dir, '.wb-inline-stale');
  fs.mkdirSync(staleDir, { recursive: true });
  fs.writeFileSync(
    manifest,
    JSON.stringify([{ dir: staleDir, createdAt: Date.now() - 48 * 60 * 60 * 1000 }]),
    'utf8',
  );
  sweepStaleInlineDirs(manifest);
  assert.equal(fs.existsSync(staleDir), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(manifest, 'utf8')), []);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('inline.code.test OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
