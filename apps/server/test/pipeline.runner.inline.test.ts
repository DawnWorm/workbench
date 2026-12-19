import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Settings, Step } from '@workbench/shared';
import { PipelineRunner } from '../src/engine/pipeline.runner.js';
import { createPlatformAdapter } from '../src/platform/index.js';
import { which } from '../src/services/runtime.detector.js';

async function main(): Promise<void> {
  const bin = which('python3');
  if (!bin) {
    console.log('pipeline.runner.inline.test: skip（python3 不存在）');
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-runner-inline-'));
  const manifest = path.join(dir, 'manifest.json');
  const step: Step = {
    name: 'py',
    type: 'inline',
    command: 'print("hi-runner")',
    shell: 'bash',
    runtime: { kind: 'python', interpreter: bin },
    cwd: dir,
    timeout: 20,
    display: 'background',
    onFail: 'abort',
    lifecycle: 'once',
  };

  const runner = new PipelineRunner(createPlatformAdapter(), path.join(dir, 'logs'), manifest);
  const results = await runner.run(
    { steps: [step] },
    { settings: { runtime: { home: { path: dir } } } as unknown as Settings },
  );
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, true, `执行失败：${results[0].error ?? ''}`);
  assert.match(results[0].output, /hi-runner/);

  // once 模式退出后应清理临时目录与 manifest
  const leftovers = fs.readdirSync(dir).filter((n) => n.startsWith('.wb-inline-'));
  assert.deepEqual(leftovers, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(manifest, 'utf8')), []);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('pipeline.runner.inline.test OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
