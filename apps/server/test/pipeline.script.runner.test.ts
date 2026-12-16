import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess, spawn } from 'node:child_process';
import type { Step } from '@workbench/shared';
import type { PlatformAdapter } from '../src/platform/adapter.js';
import { PipelineScriptRunner } from '../src/engine/pipeline.script.runner.js';

/** 假子进程：pid=0 使 kill() 直接 no-op，避免误杀真实进程 */
class FakeChild extends EventEmitter {
  pid = 0;
  exitCode: number | null = null;
  signalCode: string | null = null;
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill(): boolean {
    this.signalCode = 'SIGTERM';
    return true;
  }
}

const fakeAdapter = {
  buildSpawnArgs: () => ({ cmd: 'node', args: ['-e', ''] }),
} as unknown as PlatformAdapter;

const step: Step = {
  name: 's',
  type: 'inline',
  command: 'echo hi',
  shell: 'bash',
  timeout: 60,
  display: 'background',
  onFail: 'abort',
};

const makeRunner = (child: FakeChild) =>
  new PipelineScriptRunner(fakeAdapter, ((() => child) as unknown) as typeof spawn);

async function main(): Promise<void> {
  // 1) 退出码 0 → 成功；输出被采集
  {
    const child = new FakeChild();
    const runner = makeRunner(child);
    const p = runner.run({ step, timeoutMs: 0 });
    child.stdout.emit('data', Buffer.from('hello'));
    child.exitCode = 0;
    child.emit('close', 0);
    const res = await p;
    assert.equal(res.ok, true);
    assert.equal(res.output, 'hello');
  }

  // 2) 非零退出码 → sys:scriptExited
  {
    const child = new FakeChild();
    const runner = makeRunner(child);
    const p = runner.run({ step, timeoutMs: 0 });
    child.exitCode = 2;
    child.emit('close', 2);
    const res = await p;
    assert.equal(res.ok, false);
    assert.ok(res.error?.startsWith('sys:scriptExited'), `got ${res.error}`);
  }

  // 3) spawn 抛错 → sys:spawnFailed
  {
    const runner = new PipelineScriptRunner(
      fakeAdapter,
      ((() => {
        throw new Error('boom');
      }) as unknown) as typeof spawn,
    );
    const res = await runner.run({ step, timeoutMs: 0 });
    assert.equal(res.ok, false);
    assert.ok(res.error?.startsWith('sys:spawnFailed'), `got ${res.error}`);
  }

  // 4) 取消信号为真 → 不 spawn，返回 cancelled
  {
    let called = false;
    const runner = new PipelineScriptRunner(
      fakeAdapter,
      ((() => {
        called = true;
        return new FakeChild();
      }) as unknown) as typeof spawn,
    );
    const res = await runner.run({ step, timeoutMs: 0, signal: { cancelled: true } });
    assert.equal(called, false, '取消时不应 spawn');
    assert.equal(res.error, 'sys:pipelineCancelled');
  }

  // 5) 超时 → sys:scriptTimeout（pid=0 使 kill no-op）
  {
    const child = new FakeChild();
    const runner = makeRunner(child);
    const res = await runner.run({ step, timeoutMs: 15 });
    assert.equal(res.ok, false);
    assert.ok(res.error?.startsWith('sys:scriptTimeout'), `got ${res.error}`);
  }

  // 6) foreground 被降级为后台（仍走 spawnFn，close 0 即成功）
  {
    const child = new FakeChild();
    const runner = makeRunner(child);
    const p = runner.run({ step: { ...step, display: 'foreground' }, timeoutMs: 0 });
    child.exitCode = 0;
    child.emit('close', 0);
    const res = await p;
    assert.equal(res.ok, true, 'foreground 应降级为后台执行');
  }

  console.log('pipeline.script.runner.test OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
