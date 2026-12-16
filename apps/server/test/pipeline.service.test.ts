import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PipelineDef, Step, Tool } from '@workbench/shared';
import { Store } from '../src/store/store.js';
import { PipelineService } from '../src/services/pipeline.service.js';
import { PipelineStepKindRegistry } from '../src/pipeline/kinds/registry.js';
import { createScriptKindHandler } from '../src/pipeline/kinds/script.kind.js';
import type { ToolService } from '../src/services/tool.service.js';
import type { SettingsService } from '../src/services/settings.service.js';

const inlineStep: Step = {
  name: 'c',
  type: 'inline',
  command: 'echo hi',
  shell: 'bash',
  timeout: 60,
  display: 'background',
  onFail: 'abort',
};

const params = [{ name: 'U', type: 'string' as const, required: true, mode: 'user' as const }];

function makePipeline(): PipelineDef {
  return {
    id: 'p1',
    name: 'P',
    description: '',
    steps: [
      {
        id: 's1',
        name: 'S',
        kind: 'script',
        mode: 'serial',
        scripts: [{ id: 'sc1', source: 'inline', label: 'L', step: inlineStep, params }],
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  };
}

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-pipe-test-'));
  const store = new Store(dir);
  const kinds = new PipelineStepKindRegistry();
  kinds.register(createScriptKindHandler());

  const createdTools: unknown[] = [];
  const fakeTools = {
    get: (id: string): Tool => {
      if (id === 'tool-x') {
        return {
          id: 'tool-x',
          name: 'T',
          description: '',
          aliases: [],
          type: 'command',
          command: {
            start: { steps: [] },
            stop: { steps: [] },
            healthChecks: [],
            params: [
              { name: 'U', type: 'string', required: true, mode: 'user' },
              { name: 'F', type: 'string', required: false, mode: 'fixed', value: 'v' },
            ],
          },
          createdAt: 0,
          updatedAt: 0,
        };
      }
      throw new Error('not found');
    },
    create: async (input: { name: string; command?: unknown }): Promise<Tool> => {
      createdTools.push(input);
      return { id: 'tool-1', name: input.name, type: 'command', command: input.command } as unknown as Tool;
    },
  } as unknown as ToolService;

  const service = new PipelineService(store, fakeTools, kinds, {
    get: () => ({ theme: 'system', navPosition: 'left', runtime: {} }),
  } as unknown as SettingsService);

  // 名称为空
  await assert.rejects(() => service.create({ name: '  ' }), /pipelineNameRequired/);
  // 危险程度非法
  await assert.rejects(
    () => service.create({ name: 'R', risk: 'zzz' as never }),
    /pipelineRiskInvalid/,
  );
  // 保存空步骤流水线成功
  const empty = await service.create({ name: 'E' });
  assert.equal(empty.steps.length, 0);
  // 未注册 kind
  await assert.rejects(
    () =>
      service.create({
        name: 'K',
        steps: [{ id: 's', name: 'S', kind: 'nope', mode: 'serial', scripts: [] }],
      }),
    /unknownStepKind/,
  );

  // 复制：独立 id、脚本 id 重新生成、不带执行记录
  store.createPipeline(makePipeline());
  const dup = await service.duplicate('p1', 'Copy');
  assert.notEqual(dup.id, 'p1');
  assert.notEqual(dup.steps[0].id, 's1');
  assert.notEqual(dup.steps[0].scripts[0].id, 'sc1');
  assert.equal(store.listPipelines().length >= 2, true);
  assert.equal(store.listRuns(dup.id).length, 0, '副本不应携带执行记录');

  // saveScriptAsTool 组装的 ToolInput
  const tool = await service.saveScriptAsTool('p1', 'sc1');
  assert.equal(tool.type, 'command');
  const input = createdTools[0] as { type: string; command: { start: { steps: unknown[] }; params: unknown } };
  assert.equal(input.type, 'command');
  assert.equal(input.command.start.steps.length, 1);
  assert.deepEqual(input.command.params, params);

  // requiredParams：仅未设值且 mode=user；key = scriptId.paramName
  const p2: PipelineDef = {
    id: 'p2',
    name: 'P2',
    description: '',
    steps: [
      {
        id: 's2',
        name: 'S2',
        kind: 'script',
        mode: 'serial',
        scripts: [{ id: 'scT', source: 'tool', toolId: 'tool-x', label: 'T' }],
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  };
  store.createPipeline(p2);
  const req = service.requiredParams('p2');
  assert.equal(req.length, 1);
  assert.equal(req[0].key, 'scT.U');
  assert.equal(req[0].param.name, 'U');

  // 已设值则不再要求
  const p3 = structuredClone(p2);
  p3.id = 'p3';
  p3.steps[0].scripts[0].args = { U: 'set' };
  store.createPipeline(p3);
  assert.equal(service.requiredParams('p3').length, 0);

  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('pipeline.service.test OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
