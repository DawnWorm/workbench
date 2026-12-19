import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PipelineDef } from '@workbench/shared';
import { Store } from '../src/store/store.js';
import { ToolService } from '../src/services/tool.service.js';
import { PipelineService } from '../src/services/pipeline.service.js';
import { PipelineStepKindRegistry } from '../src/pipeline/kinds/registry.js';
import { createScriptKindHandler } from '../src/pipeline/kinds/script.kind.js';
import { ToolExecutor } from '../src/services/tool.executor.js';
import { ToolExecutionGate } from '../src/services/tool.gate.js';
import { ToolRunRegistry } from '../src/services/tool.run.registry.js';
import { createPlatformAdapter } from '../src/platform/index.js';
import { which } from '../src/services/runtime.detector.js';
import type { SettingsService } from '../src/services/settings.service.js';

async function main(): Promise<void> {
  const bin = which('python3');
  if (!bin) {
    console.log('pipeline.save.tool.inline.test: skip（python3 不存在）');
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-save-tool-'));
  const store = new Store(dir);
  const settings = {
    get: () => ({ runtime: { home: { path: dir } } }),
  } as unknown as SettingsService;
  const tools = new ToolService(store, settings);
  const kinds = new PipelineStepKindRegistry();
  kinds.register(createScriptKindHandler());
  const pipelines = new PipelineService(
    store,
    tools,
    kinds,
    settings,
    path.join(dir, 'logs', 'pipeline-runs'),
  );

  // 1) 保存含 Python 内联代码的流水线
  const created: PipelineDef = await pipelines.create({
    name: 'P',
    steps: [
      {
        id: 'step-1',
        name: 'S',
        kind: 'script',
        mode: 'serial',
        scripts: [
          {
            id: 'sc-1',
            source: 'inline',
            label: 'py',
            step: {
              name: 'py',
              type: 'inline',
              command: 'print("hi-tool")',
              shell: 'bash',
              runtime: { kind: 'python', interpreter: bin },
              cwd: dir,
              timeout: 20,
              display: 'background',
              onFail: 'abort',
            },
            params: [],
          },
        ],
      },
    ],
  });
  assert.equal(created.steps[0].scripts[0].step?.type, 'inline');

  // 2) 另存为工具
  const tool = await pipelines.saveScriptAsTool(created.id, 'sc-1');
  assert.equal(tool.type, 'command');
  const toolStep = tool.command?.start.steps?.[0];
  assert.equal(toolStep?.type, 'inline');
  assert.equal(toolStep?.runtime?.kind, 'python');

  // 3) 工具执行链路（PipelineRunner 落盘）真实运行
  const runs = new ToolRunRegistry();
  const executor = new ToolExecutor(
    createPlatformAdapter(),
    settings,
    path.join(dir, 'logs'),
    new ToolExecutionGate(4),
    runs,
    path.join(dir, 'inline-manifest.json'),
  );
  const res = await executor.execute(tool);
  assert.equal(res.ok, true, `工具启动失败：${res.message}`);
  assert.ok(res.runId);

  let record = runs.get(res.runId!);
  for (let i = 0; i < 400 && record?.status === 'running'; i++) {
    await new Promise((r) => setTimeout(r, 10));
    record = runs.get(res.runId!);
  }
  assert.equal(record?.status, 'succeeded');
  assert.match(record?.outputTail ?? '', /hi-tool/);

  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('pipeline.save.tool.inline.test OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
