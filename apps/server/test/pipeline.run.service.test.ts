import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PipelineDef, PipelineStep, Step } from '@workbench/shared';
import { Store } from '../src/store/store.js';
import { PipelineRunService } from '../src/services/pipeline.run.service.js';
import { ToolExecutionGate } from '../src/services/tool.gate.js';
import type { PipelineService } from '../src/services/pipeline.service.js';
import type { ToolService } from '../src/services/tool.service.js';
import type { ToolExecutor } from '../src/services/tool.executor.js';
import type { SettingsService } from '../src/services/settings.service.js';
import type { PipelineScriptRunner } from '../src/engine/pipeline.script.runner.js';
import type { PipelineStepKindRegistry } from '../src/pipeline/kinds/registry.js';

const runStep: Step = {
  name: 'c',
  type: 'script-file',
  command: 'app.py',
  shell: 'bash',
  timeout: 60,
  display: 'background',
  onFail: 'abort',
};

// 共享执行计划
let order: string[] = [];
let failSet = new Set<string>();

const fakeKinds = {
  get: () => ({
    kind: 'script',
    labelKey: '',
    normalize: (s: PipelineStep) => s,
    resolve: async (step: PipelineStep) =>
      step.scripts.map((sc) => ({
        scriptId: sc.id,
        label: sc.label,
        run: async () => {
          order.push(`start:${sc.id}`);
          await new Promise((r) => setTimeout(r, 1));
          order.push(`end:${sc.id}`);
          if (failSet.has(sc.id)) return { ok: false, error: 'sys:scriptExited:{"p1":"1"}' };
          return { ok: true, exitCode: 0 };
        },
      })),
  }),
  list: () => [],
} as unknown as PipelineStepKindRegistry;

async function waitDone(store: Store, runId: string) {
  for (let i = 0; i < 400; i++) {
    const r = store.getRun(runId);
    if (r && r.status !== 'running') return r;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('run did not finish');
}

function script(id: string) {
  return { id, source: 'inline' as const, label: id, step: runStep };
}

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-run-test-'));
  const logRoot = path.join(dir, 'logs');
  const store = new Store(dir);

  const p1: PipelineDef = {
    id: 'r1',
    name: 'P1',
    description: '',
    steps: [
      { id: 's1', name: 'S1', kind: 'script', mode: 'serial', scripts: [script('a'), script('b')] },
      { id: 's2', name: 'S2', kind: 'script', mode: 'serial', scripts: [script('c')] },
    ],
    createdAt: 1,
    updatedAt: 1,
  };
  store.createPipeline(p1);
  const p2: PipelineDef = { ...structuredClone(p1), id: 'r2' };
  store.createPipeline(p2);
  store.createPipeline({ id: 'empty', name: 'E', description: '', steps: [], createdAt: 1, updatedAt: 1 });

  const gate = new ToolExecutionGate(10);
  const fakePipelines = { get: (id: string) => store.getPipeline(id) } as unknown as PipelineService;
  const fakeTools = { get: () => { throw new Error('no tools'); } } as unknown as ToolService;
  const fakeSettings = {
    get: () => ({ theme: 'system', navPosition: 'left', runtime: { home: { path: '/home', source: 'custom' } } }),
  } as unknown as SettingsService;

  const runService = new PipelineRunService({
    store,
    pipelines: fakePipelines,
    tools: fakeTools,
    executor: {} as unknown as ToolExecutor,
    runner: {} as unknown as PipelineScriptRunner,
    gate,
    settings: fakeSettings,
    kinds: fakeKinds,
    open: {} as never,
    logRoot,
  });

  // 1) 步骤串行 + 步骤内串行顺序
  order = [];
  failSet = new Set();
  const { runId: run1 } = await runService.start('r1');
  const done1 = await waitDone(store, run1);
  assert.deepEqual(order, ['start:a', 'end:a', 'start:b', 'end:b', 'start:c', 'end:c'], `order=${order.join(',')}`);
  assert.equal(done1.status, 'succeeded');
  assert.equal(gate.active, 0, '闸门不应泄漏');

  // 2) 失败终止：失败步骤 failed、后续步骤 cancelled、同步骤其余脚本 cancelled
  order = [];
  failSet = new Set(['a']);
  const { runId: run2 } = await runService.start('r2');
  const done2 = await waitDone(store, run2);
  assert.equal(done2.status, 'failed');
  assert.equal(done2.steps[0].status, 'failed');
  assert.equal(done2.steps[0].scripts[0].status, 'failed');
  assert.equal(done2.steps[0].scripts[1].status, 'cancelled', '同步骤其余脚本应 cancelled');
  assert.equal(done2.steps[1].status, 'cancelled', '后续步骤应 cancelled');
  assert.equal(done2.steps[1].scripts[0].status, 'cancelled');
  assert.equal(gate.active, 0, '失败路径闸门也不应泄漏');

  // 3) 取消已完成运行 → cancelled:false
  assert.equal(runService.cancel(run1).cancelled, false);

  // 4) 无步骤 → 同步抛 pipelineNoSteps
  await assert.rejects(() => runService.start('empty'), /pipelineNoSteps/);

  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('pipeline.run.service.test OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
