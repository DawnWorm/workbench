import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PipelineStep } from '@workbench/shared';
import { createScriptKindHandler } from '../src/pipeline/kinds/script.kind.js';
import { PipelineScriptRunner } from '../src/engine/pipeline.script.runner.js';
import { createPlatformAdapter } from '../src/platform/index.js';
import { which } from '../src/services/runtime.detector.js';
import type { KindDeps } from '../src/pipeline/kinds/registry.js';
import type { SettingsService } from '../src/services/settings.service.js';
import type { ToolService } from '../src/services/tool.service.js';
import type { ToolExecutor } from '../src/services/tool.executor.js';
import type { OpenService } from '../src/services/open.service.js';

function pipelineStep(kind: 'python' | 'node' | 'java', code: string, interpreter: string, cwd: string): PipelineStep {
  return {
    id: 'step-1',
    name: 'code',
    kind: 'script',
    mode: 'serial',
    scripts: [
      {
        id: 'sc-1',
        source: 'inline',
        label: 'code',
        step: {
          name: 'code',
          type: 'inline',
          command: code,
          shell: 'bash',
          runtime: { kind, interpreter },
          cwd,
          timeout: 20,
          display: 'background',
          onFail: 'abort',
        },
      },
    ],
  };
}

async function runOne(kind: 'python' | 'node' | 'java', code: string, expect: string, dir: string): Promise<void> {
  const bin = which(kind === 'python' ? 'python3' : kind === 'node' ? 'node' : 'java');
  if (!bin) {
    console.log(`inline.code.exec.test: skip ${kind}（解释器不存在）`);
    return;
  }
  const handler = createScriptKindHandler();
  const normalized = handler.normalize(pipelineStep(kind, code, bin, dir));
  const deps = {
    settings: {
      get: () => ({ runtime: { home: { path: dir } } }),
    } as unknown as SettingsService,
    tools: {} as unknown as ToolService,
    executor: {} as unknown as ToolExecutor,
    runner: new PipelineScriptRunner(createPlatformAdapter()),
    open: {} as unknown as OpenService,
  } as KindDeps;
  const actions = await handler.resolve(normalized, deps);
  assert.equal(actions.length, 1);
  let log = '';
  const result = await actions[0].run({
    runId: 'test-run',
    stepIndex: 0,
    scriptIndex: 0,
    logPath: '',
    onLog: (line) => {
      log += line;
    },
    signal: { cancelled: false },
  });
  assert.equal(result.ok, true, `执行失败：${result.error ?? ''}\n${log}`);
  assert.match(log, new RegExp(expect));
  // 临时目录应已清理
  const leftovers = fs.readdirSync(dir).filter((n) => n.startsWith('.wb-inline-'));
  assert.deepEqual(leftovers, []);
}

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-inline-exec-'));
  await runOne('python', 'print("hi-python")', 'hi-python', dir);
  await runOne('node', 'console.log("hi-node")', 'hi-node', dir);
  await runOne('java', 'System.out.print("hi-java");', 'hi-java', dir);
  await runOne(
    'java',
    'public class Hello { public static void main(String[] args) { System.out.print("hi-java-class"); } }',
    'hi-java-class',
    dir,
  );
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('inline.code.exec.test OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
