import assert from 'node:assert/strict';
import type { Step } from '@workbench/shared';
import type { PlatformAdapter } from '../src/platform/adapter.js';
import { PipelineRunner } from '../src/engine/pipeline.runner.js';
import { clearWhichCache } from '../src/services/runtime.detector.js';

// 假适配器：不关心 shell，直接 node -e 执行 command（与 tool.run.test.ts 一致）
const adapter = {
  buildSpawnArgs: (step: Step) => ({ cmd: process.execPath, args: ['-e', step.command] }),
} as unknown as PlatformAdapter;

function step(command: string, patch: Partial<Step> = {}): Step {
  return {
    name: 'test',
    type: 'inline',
    command,
    shell: process.platform === 'win32' ? 'cmd' : 'bash',
    timeout: 60,
    display: 'background',
    onFail: 'abort',
    ...patch,
  };
}

async function main(): Promise<void> {
  // once 成功：进程退出即返回，不等 500ms 观察窗
  {
    const runner = new PipelineRunner(adapter);
    let exitAt = 0;
    const results = await runner.run(
      { steps: [step('process.exit(0)', { lifecycle: 'once' })] },
      { onStepExit: () => { exitAt = Date.now(); } },
    );
    const resolvedAt = Date.now();
    assert.equal(results[0].ok, true, '一次性脚本退出码 0 应判成功');
    assert.ok(exitAt > 0, '应收到真实退出回调');
    // 返回时刻与进程退出时刻几乎重合，证明没有额外等待固定观察窗
    assert.ok(resolvedAt - exitAt < 100, `退出后应立刻返回，延迟 ${resolvedAt - exitAt}ms`);
  }

  // once 非零退出：判失败，错误串为 sys:scriptExited
  {
    const runner = new PipelineRunner(adapter);
    const results = await runner.run({ steps: [step('process.exit(3)', { lifecycle: 'once' })] });
    assert.equal(results[0].ok, false, '非零退出应判失败');
    assert.ok(results[0].error?.startsWith('sys:scriptExited'), `got ${results[0].error}`);
  }

  // once 超时：终止进程树并判失败
  {
    const runner = new PipelineRunner(adapter);
    const startedAt = Date.now();
    const results = await runner.run({
      steps: [step('setInterval(() => {}, 1000)', { lifecycle: 'once', timeout: 1 })],
    });
    assert.equal(results[0].ok, false, '超时应判失败');
    assert.ok(results[0].error?.startsWith('sys:scriptTimeout'), `got ${results[0].error}`);
    // Windows 的 taskkill /T /F 同步执行较慢（本机约 2~3s），阈值放宽但确保没有挂死
    assert.ok(Date.now() - startedAt < 10_000, '超时后应返回');
  }

  // once 超时设为 0：不启动定时器，等待脚本自行结束
  {
    const runner = new PipelineRunner(adapter);
    const results = await runner.run({
      steps: [step('setTimeout(() => process.exit(0), 700)', { lifecycle: 'once', timeout: 0 })],
    });
    assert.equal(results[0].ok, true, 'timeout=0 时不超时，正常退出应成功');
  }

  // daemon 行为不变：500ms 后返回成功，进程仍在后台存活
  {
    const runner = new PipelineRunner(adapter);
    const startedAt = Date.now();
    const results = await runner.run({ steps: [step('setInterval(() => {}, 1000)')] });
    const elapsed = Date.now() - startedAt;
    assert.equal(results[0].ok, true, 'daemon 拉起即成功');
    assert.ok(elapsed >= 450, `daemon 应保留 500ms 观察窗，实际 ${elapsed}ms`);
    assert.equal(runner.listProcesses().length, 1, 'daemon 进程应登记在案');
    assert.equal(runner.stopProcess('test'), true, '停止后应清理登记');
    assert.equal(runner.listProcesses().length, 0);
  }

  // skipPreflight：调用方已预检时，runner 内不再拦截
  {
    const originalPath = process.env.PATH;
    // 构造当前平台预检必然拒绝的步骤（命令同时是合法 JS，便于假适配器执行）
    const tail = process.platform === 'win32' ? '.sh' : '.bat';
    const unsupported: Step = { ...step(`process.exit(0)//x${tail}`), type: 'script-file' };
    try {
      if (process.platform === 'win32') {
        // 清空 PATH 让 which 找不到 bash，确保预检失败可复现
        process.env.PATH = '';
        clearWhichCache();
      }
      const runner = new PipelineRunner(adapter);
      const blocked = await runner.run({ steps: [unsupported] });
      assert.equal(blocked[0].ok, false, '未跳过预检时应拦截');
      assert.ok(blocked[0].error?.startsWith('sys:need'), `got ${blocked[0].error}`);

      const skipped = await runner.run({ steps: [unsupported] }, { skipPreflight: true });
      assert.equal(skipped[0].ok, true, 'skipPreflight 后不应再做预检');
    } finally {
      process.env.PATH = originalPath;
      clearWhichCache();
    }
  }

  console.log('pipeline.runner.test: OK');
}

await main();
