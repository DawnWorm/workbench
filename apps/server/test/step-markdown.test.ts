import assert from 'node:assert/strict';
import type { PipelineStep } from '@workbench/shared';

// i18n 模块在加载时会调用 detectLocale()（依赖浏览器 localStorage），先打桩。
// navigator 由 Node 提供（只读），无需打桩。
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

function step(name: string): PipelineStep {
  return {
    id: name,
    name,
    kind: 'script',
    mode: 'serial',
    scripts: [{ id: `${name}s`, source: 'inline', label: `${name}L` }],
  };
}

async function main(): Promise<void> {
  const { syncStepMarkdown } = await import('../../web/src/pipeline/step-markdown.js');

  // 1) 无标记 → 末尾追加标记块，保留已有内容
  const out1 = syncStepMarkdown('用户内容', [step('A')]);
  assert.ok(out1.startsWith('用户内容'), '已有内容应保留');
  assert.ok(out1.includes('<!-- wb:steps:start -->'));
  assert.ok(out1.includes('<!-- wb:steps:end -->'));
  assert.ok(out1.includes('A'));

  // 2) 有标记 → 仅重写块内，块外内容保留
  const desc = '前\n<!-- wb:steps:start -->\nold\n<!-- wb:steps:end -->\n后';
  const out2 = syncStepMarkdown(desc, [step('B')]);
  assert.ok(out2.includes('前'), '块前内容应保留');
  assert.ok(out2.includes('后'), '块后内容应保留');
  assert.ok(!out2.includes('old'), '块内旧内容应被重写');
  assert.ok(out2.includes('B'));

  // 3) 步骤顺序变更 → 块内顺序同步
  const out3 = syncStepMarkdown(out2, [step('X'), step('Y')]);
  assert.ok(out3.indexOf('X') < out3.indexOf('Y'), '步骤顺序应同步');

  // 4) applyProgressToRun：进度合并 + 步骤替换 + 终态
  const { applyProgressToRun } = await import('../../web/src/api/pipelineRunReducer.js');
  const baseRun = {
    id: 'r',
    pipelineId: 'p',
    pipelineName: 'P',
    status: 'running' as const,
    currentStepIndex: 0,
    totalSteps: 2,
    startedAt: 0,
    steps: [
      { stepId: 's1', index: 0, name: 'S1', kind: 'script', status: 'pending' as const, scripts: [] },
      { stepId: 's2', index: 1, name: 'S2', kind: 'script', status: 'pending' as const, scripts: [] },
    ],
  };
  const mid = applyProgressToRun(baseRun, {
    runId: 'r',
    pipelineId: 'p',
    status: 'running',
    currentStepIndex: 1,
    totalSteps: 2,
    step: { stepId: 's2', index: 1, name: 'S2', kind: 'script', status: 'running', scripts: [] },
  });
  assert.equal(mid.currentStepIndex, 1);
  assert.equal(mid.steps[1].status, 'running');
  assert.equal(mid.steps[0].status, 'pending');
  const term = applyProgressToRun(mid, {
    runId: 'r',
    pipelineId: 'p',
    status: 'succeeded',
    currentStepIndex: 2,
    totalSteps: 2,
  });
  assert.equal(term.status, 'succeeded');

  console.log('step-markdown.test OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
