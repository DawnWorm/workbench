import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PipelineDef, PipelineStep } from '@workbench/shared';
import { Store } from '../src/store/store.js';
import { PipelineRunService } from '../src/services/pipeline.run.service.js';
import { ToolExecutionGate } from '../src/services/tool.gate.js';
import { PipelineStepKindRegistry } from '../src/pipeline/kinds/registry.js';
import {
  createAppKindHandler,
  createBookmarkKindHandler,
  createOpenKindHandler,
} from '../src/pipeline/kinds/open.kinds.js';
import type { OpenService } from '../src/services/open.service.js';
import type { PipelineService } from '../src/services/pipeline.service.js';
import type { ToolService } from '../src/services/tool.service.js';
import type { ToolExecutor } from '../src/services/tool.executor.js';
import type { SettingsService } from '../src/services/settings.service.js';
import type { PipelineScriptRunner } from '../src/engine/pipeline.script.runner.js';

function step(id: string, kind: string, config: Record<string, unknown>, onFail?: 'abort' | 'continue'): PipelineStep {
  return { id, name: id, kind, mode: 'serial', scripts: [], config, ...(onFail ? { onFail } : {}) };
}

const openCalls: string[] = [];
let needOpenWith = false;

const fakeOpen = {
  openPath: async (p: string, opts?: { openWith?: string }) => {
    openCalls.push(`${p}|${opts?.openWith ?? ''}`);
    if (needOpenWith && !opts?.openWith) {
      return {
        ok: false,
        message: 'sys:noOpenWith',
        needsOpenWith: true,
        openWithOptions: [{ label: 'X', command: 'open -a X' }],
      };
    }
    return { ok: true, message: 'sys:opened' };
  },
  openApp: async (id: string) =>
    id === 'bad' ? { ok: false, message: 'sys:appMissing' } : { ok: true, message: 'sys:opened' },
  openUrl: async () => ({ ok: true, message: 'sys:opened' }),
  listOpenWithOptions: async () => [],
  listInstalledApps: async () => [],
} as unknown as OpenService;

async function waitFor<T>(fn: () => T | undefined | null, label: string): Promise<T> {
  for (let i = 0; i < 400; i++) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timeout: ${label}`);
}

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-open-run-test-'));
  const store = new Store(dir);
  const kinds = new PipelineStepKindRegistry();
  kinds.register(createOpenKindHandler());
  kinds.register(createAppKindHandler());
  kinds.register(createBookmarkKindHandler());

  const pipeline: PipelineDef = {
    id: 'p1',
    name: 'P',
    description: '',
    steps: [
      step('s1', 'open', { target: 'folder', path: '{{WB_HOME}}/proj' }),
      step('s2', 'app', { appId: 'good', displayName: 'Good' }),
      step('s3', 'bookmark', { url: 'https://example.com' }),
    ],
    createdAt: 1,
    updatedAt: 1,
  };
  store.createPipeline(pipeline);

  const service = new PipelineRunService({
    store,
    pipelines: { get: (id: string) => store.getPipeline(id) } as unknown as PipelineService,
    tools: {} as unknown as ToolService,
    executor: {} as unknown as ToolExecutor,
    runner: {} as unknown as PipelineScriptRunner,
    gate: new ToolExecutionGate(10),
    settings: {
      get: () => ({ runtime: { home: { path: '/home' } } }),
    } as unknown as SettingsService,
    kinds,
    open: fakeOpen,
    logRoot: path.join(dir, 'logs'),
  });

  // 1) 打开类步骤：虚拟条目 + 正常执行
  openCalls.length = 0;
  const { runId } = await service.start('p1');
  const done = await waitFor(() => {
    const r = store.getRun(runId);
    return r && r.status !== 'running' ? r : null;
  }, 'run done');
  assert.equal(done.status, 'succeeded');
  assert.equal(done.steps[0].scripts[0].virtual, true);
  assert.equal(done.steps[0].scripts[0].scriptId, 's1');
  assert.deepEqual(openCalls, ['/home/proj|']);

  // 2) 执行期挂起：awaitingInput → provideInput 恢复
  store.createPipeline({
    ...pipeline,
    id: 'p2',
    steps: [step('s1', 'open', { target: 'file', path: '/tmp/a.txt', openPolicy: 'ask' })],
  });
  needOpenWith = true;
  openCalls.length = 0;
  const { runId: run2 } = await service.start('p2');
  await waitFor(() => {
    const r = store.getRun(run2);
    return r?.steps[0]?.scripts[0]?.status === 'awaitingInput' ? true : null;
  }, 'awaitingInput');
  const accepted = service.provideInput(run2, 's1', 'open -a X');
  assert.equal(accepted.accepted, true);
  const done2 = await waitFor(() => {
    const r = store.getRun(run2);
    return r && r.status !== 'running' ? r : null;
  }, 'run2 done');
  assert.equal(done2.status, 'succeeded');
  assert.deepEqual(openCalls, ['/tmp/a.txt|', '/tmp/a.txt|open -a X']);
  needOpenWith = false;

  // 3) 挂起期间取消：运行结束且无悬挂
  store.createPipeline({
    ...pipeline,
    id: 'p3',
    steps: [step('s1', 'open', { target: 'file', path: '/tmp/a.txt', openPolicy: 'ask' })],
  });
  needOpenWith = true;
  const { runId: run3 } = await service.start('p3');
  await waitFor(() => {
    const r = store.getRun(run3);
    return r?.steps[0]?.scripts[0]?.status === 'awaitingInput' ? true : null;
  }, 'awaitingInput-3');
  assert.equal(service.cancel(run3).cancelled, true);
  const done3 = await waitFor(() => {
    const r = store.getRun(run3);
    return r && r.status !== 'running' ? r : null;
  }, 'run3 done');
  assert.equal(done3.status, 'cancelled');
  assert.equal(service.provideInput(run3, 's1', 'open -a X').accepted, false, '取消后不应再接受输入');
  needOpenWith = false;

  // 4) 步骤级 onFail=continue：失败后继续后续步骤
  store.createPipeline({
    ...pipeline,
    id: 'p4',
    steps: [
      step('s1', 'app', { appId: 'bad' }, 'continue'),
      step('s2', 'bookmark', { url: 'https://example.com' }),
    ],
  });
  const { runId: run4 } = await service.start('p4');
  const done4 = await waitFor(() => {
    const r = store.getRun(run4);
    return r && r.status !== 'running' ? r : null;
  }, 'run4 done');
  assert.equal(done4.steps[0].status, 'failed');
  assert.equal(done4.steps[1].status, 'succeeded');
  assert.equal(done4.status, 'succeeded');

  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('pipeline.open.run.test OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
