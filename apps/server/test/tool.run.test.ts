import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Step } from '@workbench/shared';
import type { PlatformAdapter } from '../src/platform/adapter.js';
import { PipelineRunner } from '../src/engine/pipeline.runner.js';
import { ToolRunRegistry } from '../src/services/tool.run.registry.js';

// 假适配器：不关心 shell，直接 node -e 执行 command（用于验证退出回调）
const adapter = {
  buildSpawnArgs: (step: Step) => ({ cmd: process.execPath, args: ['-e', step.command] }),
} as unknown as PlatformAdapter;

function step(command: string): Step {
  return {
    name: 'test',
    type: 'inline',
    command,
    shell: process.platform === 'win32' ? 'cmd' : 'bash',
    timeout: 60,
    display: 'background',
    onFail: 'abort',
  };
}

async function main(): Promise<void> {
  // 快速失败：500ms 观察窗内退出，run 返回失败，且 onStepExit 收到真实退出码
  {
    const runner = new PipelineRunner(adapter);
    const exits: number[] = [];
    const results = await runner.run(
      { steps: [step('process.exit(3)')] },
      { onStepExit: (_i, _s, code) => exits.push(code ?? -1) },
    );
    assert.equal(results[0].ok, false, '非零退出应判失败');
    assert.deepEqual(exits, [3], 'onStepExit 应收到真实退出码');
  }

  // 慢速成功：run 在 500ms 后返回成功，但真实退出回调稍后才触发（证明监控的是进程结束）
  {
    const runner = new PipelineRunner(adapter);
    // 子进程在 runner 内部已 unref；用 ref 定时器保持父进程事件循环，等待真实退出回调
    const keepAlive = setInterval(() => {}, 1000);
    const exitCode = await new Promise<number>((resolve) => {
      void runner.run(
        { steps: [step('setTimeout(() => process.exit(0), 900)')] },
        { onStepExit: (_i, _s, code) => resolve(code ?? -1) },
      );
    });
    clearInterval(keepAlive);
    assert.equal(exitCode, 0, '进程真正退出后才回调，退出码为 0');
  }

  // 运行记录：创建 → 更新终态 → 可查询
  {
    const registry = new ToolRunRegistry();
    const record = registry.create({ toolId: 't1', toolName: 'T', script: 'echo hi' });
    assert.equal(record.status, 'running');
    assert.equal(record.script, 'echo hi');
    registry.update(record.id, { status: 'succeeded', endedAt: Date.now(), exitCode: 0 });
    assert.equal(registry.get(record.id)?.status, 'succeeded');
    assert.equal(registry.get('missing'), undefined);
  }

  // 执行日志落盘：元数据 + 输出可跨实例（服务重启）查询
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-runs-'));
    try {
      const registry = new ToolRunRegistry(200, root);
      const run = registry.create({ toolId: 't2', toolName: 'T2', script: 'echo hi' });
      registry.appendOutput(run.id, 'hello\n');
      registry.appendOutput(run.id, 'world\n');
      registry.finish(run.id, { status: 'succeeded', endedAt: Date.now(), exitCode: 0 });

      assert.deepEqual(registry.readOutput(run.id), { log: 'hello\nworld\n', truncated: false });

      // 新实例模拟服务重启：从磁盘读取历史与日志
      const reloaded = new ToolRunRegistry(200, root);
      const list = reloaded.listByTool('t2');
      assert.equal(list.length, 1, '磁盘记录应可被新实例列出');
      assert.equal(list[0].id, run.id);
      assert.equal(list[0].status, 'succeeded');
      assert.equal(list[0].script, 'echo hi');
      assert.deepEqual(reloaded.readOutput(run.id), { log: 'hello\nworld\n', truncated: false });

      // 只返回该工具的记录
      assert.equal(reloaded.listByTool('other').length, 0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  console.log('tool.run.test: OK');
}

await main();
