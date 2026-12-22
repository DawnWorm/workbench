import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PipelineStep } from '@workbench/shared';
import { PipelinePreviewService } from '../src/services/pipeline.preview.service.js';
import { PipelineStepKindRegistry } from '../src/pipeline/kinds/registry.js';
import {
  createAppKindHandler,
  createBookmarkKindHandler,
  createOpenKindHandler,
} from '../src/pipeline/kinds/open.kinds.js';
import { OpenService } from '../src/services/open.service.js';
import type { PlatformAdapter } from '../src/platform/adapter.js';
import type { SettingsService } from '../src/services/settings.service.js';
import type { ToolService } from '../src/services/tool.service.js';
import type { ToolExecutor } from '../src/services/tool.executor.js';
import type { PipelineScriptRunner } from '../src/engine/pipeline.script.runner.js';
import type { ToolExecutionGate } from '../src/services/tool.gate.js';

function step(kind: string, config: Record<string, unknown>): PipelineStep {
  return { id: `step-${kind}`, name: kind, kind, mode: 'serial', scripts: [], config };
}

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-preview-test-'));
  const existing = path.join(dir, 'a.txt');
  fs.writeFileSync(existing, 'x');

  let openPathCalls = 0;
  const kinds = new PipelineStepKindRegistry();
  kinds.register(createOpenKindHandler());
  kinds.register(createAppKindHandler());
  kinds.register(createBookmarkKindHandler());

  const service = new PipelinePreviewService({
    settings: { get: () => ({ runtime: { home: { path: dir } } }) } as unknown as SettingsService,
    tools: {} as unknown as ToolService,
    executor: {} as unknown as ToolExecutor,
    runner: {} as unknown as PipelineScriptRunner,
    gate: { acquire: async () => {}, release: () => {} } as unknown as ToolExecutionGate,
    kinds,
    open: {
      openPath: async () => {
        openPathCalls += 1;
        return { ok: true, message: 'sys:opened' };
      },
      listOpenWithOptions: async () => [],
      peekOpenWithOptions: () => undefined,
      listInstalledApps: async () => [{ appId: 'app-1', name: 'App' }],
      openApp: async () => ({ ok: true, message: 'sys:opened' }),
      openUrl: async () => ({ ok: true, message: 'sys:opened' }),
    } as never,
  });

  const result = await service.run([
    step('open', { target: 'folder', path: '{{WB_HOME}}' }),
    step('open', { target: 'file', path: existing }),
    step('app', { appId: 'app-1' }),
    step('app', { appId: 'missing' }),
    step('bookmark', { url: 'https://example.com' }),
    step('bookmark', { url: 'not-a-url' }),
  ]);

  assert.equal(openPathCalls, 0, '预执行不应真实打开');
  assert.equal(result.ok, true);
  assert.equal(result.steps.length, 6);
  for (const s of result.steps) {
    assert.equal(s.status, 'succeeded');
    assert.equal(s.scripts.length, 1);
    assert.equal(s.scripts[0].status, 'skipped');
  }
  assert.equal(result.steps[0].scripts[0].error, 'sys:previewPathOk');
  // 候选缓存未命中时不再同步枚举，按路径可用处理（避免预览触发 PowerShell 扫描）
  assert.equal(result.steps[1].scripts[0].error, 'sys:previewPathOk');
  assert.equal(result.steps[2].scripts[0].error, 'sys:previewAppOk');
  assert.match(result.steps[3].scripts[0].error ?? '', /sys:previewAppMissing/);
  assert.equal(result.steps[4].scripts[0].error, 'sys:previewUrlOk');
  assert.match(result.steps[5].scripts[0].error ?? '', /sys:previewUrlInvalid/);

  // OpenService 应用列表 60s 缓存：连续两次只扫描一次
  let scans = 0;
  const adapter = {
    listInstalledApps: async () => {
      scans += 1;
      return [{ appId: 'app-1', name: 'App' }];
    },
  } as unknown as PlatformAdapter;
  const openService = new OpenService(adapter);
  await openService.listInstalledApps();
  await openService.listInstalledApps();
  assert.equal(scans, 1, '60s 缓存应只扫描一次');

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('pipeline.preview.service.test OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
