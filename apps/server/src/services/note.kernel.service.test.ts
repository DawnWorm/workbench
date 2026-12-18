import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { ResolvedRuntime, Settings, ToolRuntimeOverride } from '@workbench/shared';
import { NoteKernelService } from './note.kernel.service.js';
import { createNoteExecOverride, resolveNoteExecRuntime } from './note.exec.runtime.js';

function runtime(kind: 'python' | 'node' | 'java' = 'python'): ResolvedRuntime {
  return {
    kind,
    interpreter: kind === 'python' ? 'python3' : kind === 'node' ? 'node' : 'java',
    vmArgs: [],
    classpath: [],
    modulePath: [],
    entry: '',
    env: {},
  };
}

interface FakeProc {
  proc: ChildProcess;
  stdout: EventEmitter;
  stderr: EventEmitter;
  writes: string[];
  state: { killed: boolean };
}

/** 假子进程：stdout/stderr 事件驱动，stdin 记录写入，kill 异步触发 exit */
function fakeProc(): FakeProc {
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const proc = new EventEmitter() as unknown as ChildProcess & EventEmitter;
  const writes: string[] = [];
  const state = { killed: false };
  (proc as unknown as { stdout: EventEmitter }).stdout = stdout;
  (proc as unknown as { stderr: EventEmitter }).stderr = stderr;
  (proc as unknown as { stdin: { write: (chunk: string) => boolean } }).stdin = {
    write: (chunk: string) => {
      writes.push(chunk);
      return true;
    },
  };
  (proc as unknown as { kill: () => void }).kill = () => {
    state.killed = true;
    setTimeout(() => proc.emit('exit', 0), 0);
  };
  return { proc, stdout, stderr, writes, state };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function makeService(spawnFn: () => ChildProcess, existsFn?: (p: string) => boolean): NoteKernelService {
  return new NoteKernelService({
    limits: { kernelIdleMs: 60000, kernelMax: 4 },
    spawnFn: (() => spawnFn()) as unknown as typeof import('node:child_process').spawn,
    existsFn,
  });
}

// 就绪 + 分片输出 + done
{
  const fake = fakeProc();
  const svc = makeService(() => fake.proc);
  const logs: string[] = [];
  const promise = svc.run('n1', 'python', 'print(1)', {
    timeoutMs: 1000,
    runtime: runtime('python'),
    onLog: (chunk) => logs.push(chunk),
  });
  await tick();
  fake.stdout.emit('data', Buffer.from('{"type":"ready"}\n'));
  await tick();
  fake.stdout.emit('data', Buffer.from('{"seq":1,"type":"std'));
  fake.stdout.emit('data', Buffer.from('out","data":"hi"}\n{"seq":1,"type":"done","ok":true}\n'));
  const result = await promise;
  assert.equal(result.ok, true);
  assert.equal(result.output, 'hi');
  assert.deepEqual(logs, ['hi']);
  assert.ok(fake.writes[0].includes('"seq":1'));
  svc.disposeAll();
}

// 非 JSON 行丢弃 + done.ok=false 不退出进程
{
  const fake = fakeProc();
  const svc = makeService(() => fake.proc);
  const promise = svc.run('n2', 'python', 'bad', { timeoutMs: 1000, runtime: runtime('python') });
  await tick();
  fake.stdout.emit('data', Buffer.from('garbage line\n{"type":"ready"}\n'));
  await tick();
  fake.stdout.emit('data', Buffer.from('{"seq":1,"type":"done","ok":false,"error":"boom"}\n'));
  const result = await promise;
  assert.equal(result.ok, false);
  assert.equal(result.error, 'boom');
  svc.disposeAll();
}

// seq 不匹配的输出不归属当前片段
{
  const fake = fakeProc();
  const svc = makeService(() => fake.proc);
  const promise = svc.run('n3', 'python', '1', { timeoutMs: 1000, runtime: runtime('python') });
  await tick();
  fake.stdout.emit('data', Buffer.from('{"type":"ready"}\n'));
  await tick();
  fake.stdout.emit(
    'data',
    Buffer.from('{"seq":9,"type":"stdout","data":"wrong"}\n{"seq":1,"type":"done","ok":true}\n'),
  );
  const result = await promise;
  assert.equal(result.output, '');
  assert.equal(result.ok, true);
  svc.disposeAll();
}

// 进程退出 → 当前片段失败，下次执行重建内核
{
  const procs: FakeProc[] = [];
  const svc = makeService(() => {
    const fake = fakeProc();
    procs.push(fake);
    return fake.proc;
  });
  const first = svc.run('n4', 'python', '1', { timeoutMs: 1000, runtime: runtime('python') });
  await tick();
  procs[0].stdout.emit('data', Buffer.from('{"type":"ready"}\n'));
  await tick();
  procs[0].proc.emit('exit', 1);
  const firstResult = await first;
  assert.equal(firstResult.error, 'sys:noteKernelRestarted');

  const second = svc.run('n4', 'python', '2', { timeoutMs: 1000, runtime: runtime('python') });
  await tick();
  procs[1].stdout.emit('data', Buffer.from('{"type":"ready"}\n'));
  await tick();
  procs[1].stdout.emit('data', Buffer.from('{"seq":1,"type":"done","ok":true}\n'));
  const secondResult = await second;
  assert.equal(secondResult.ok, true);
  assert.equal(procs.length, 2);
  svc.disposeAll();
}

// 超时 → 杀内核并返回超时错误
{
  const fake = fakeProc();
  const svc = makeService(() => fake.proc);
  const promise = svc.run('n5', 'python', 'while True: pass', {
    timeoutMs: 10,
    runtime: runtime('python'),
  });
  await tick();
  fake.stdout.emit('data', Buffer.from('{"type":"ready"}\n'));
  // 保持事件循环存活，等待 unref 的超时定时器触发
  await new Promise((resolve) => setTimeout(resolve, 40));
  const result = await promise;
  assert.equal(result.error, 'sys:noteExecTimeout');
  assert.equal(fake.state.killed, true);
  svc.disposeAll();
}

// Java 内核形态：javaHome 优先于解释器目录；无 jshell → process
{
  const withShell = makeService(() => fakeProc().proc, (target) => target.endsWith('jshell') || target.endsWith('jshell.exe'));
  assert.equal(withShell.javaMode('/opt/jdk17'), 'jshell');
  assert.equal(withShell.javaMode('/opt/jdk17', '/other/bin/java'), 'jshell');
  assert.equal(withShell.javaMode(undefined, '/usr/bin/java'), 'jshell');
  assert.equal(withShell.javaMode(), 'process');
  withShell.disposeAll();

  const noShell = makeService(() => fakeProc().proc, () => false);
  assert.equal(noShell.javaMode('/opt/jdk8'), 'process');
  noShell.disposeAll();
}

// JDK 8 独立进程：javac → java，首行提示上下文不共享
{
  const spawnFn = (cmd: string) => {
    const fake = fakeProc();
    if (String(cmd).includes('javac')) {
      setTimeout(() => fake.proc.emit('close', 0), 0);
    } else {
      setTimeout(() => {
        fake.stdout.emit('data', Buffer.from('1\n'));
        fake.proc.emit('close', 0);
      }, 0);
    }
    return fake.proc;
  };
  const svc = new NoteKernelService({
    limits: { kernelIdleMs: 60000, kernelMax: 4 },
    spawnFn: spawnFn as unknown as typeof import('node:child_process').spawn,
    existsFn: () => false,
  });
  const result = await svc.run('n6', 'java', 'System.out.println(1);', {
    timeoutMs: 5000,
    runtime: runtime('java'),
    javaHome: '/opt/jdk8',
  });
  assert.equal(result.ok, true);
  assert.ok(result.output.includes('sys:noteJavaNoSharedContext'));
  assert.ok(result.output.includes('1'));
  svc.disposeAll();
}

// 执行环境解析：javaHome 优先于 runtimeOverrides.java；锁定快照不读系统默认
{
  const jdk = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-jdk-'));
  fs.mkdirSync(path.join(jdk, 'bin'), { recursive: true });
  const exe = process.platform === 'win32' ? 'java.exe' : 'java';
  fs.writeFileSync(path.join(jdk, 'bin', exe), '');

  const lockedJava: ToolRuntimeOverride = {
    locked: true,
    lockedAt: 1,
    resolved: {
      kind: 'java',
      interpreter: '/locked/java',
      vmArgs: [],
      classpath: [],
      modulePath: [],
      entry: '',
      env: {},
    },
  };
  const settings = {} as Settings;
  const resolved = await resolveNoteExecRuntime(
    'java',
    { javaHome: jdk, runtimeOverrides: { java: lockedJava } },
    settings,
  );
  assert.equal(resolved.interpreter, path.join(jdk, 'bin', exe));

  const lockedPy: ToolRuntimeOverride = {
    ...lockedJava,
    resolved: {
      kind: 'python',
      interpreter: '/locked/python',
      vmArgs: ['-X'],
      classpath: [],
      modulePath: [],
      entry: '',
      env: { A: '1' },
    },
  };
  const python = await resolveNoteExecRuntime(
    'python',
    { runtimeOverrides: { python: lockedPy } },
    settings,
  );
  assert.equal(python.interpreter, '/locked/python');
  assert.deepEqual(python.vmArgs, ['-X']);

  // 返回快照副本：调用方修改不污染配置
  python.vmArgs.push('-Y');
  assert.deepEqual(lockedPy.resolved.vmArgs, ['-X']);
}

// 版本选择：interpreters 指定解释器；锁定快照记录所选版本
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-py-'));
  const py = path.join(dir, process.platform === 'win32' ? 'python.exe' : 'python3');
  fs.writeFileSync(py, '');
  const settings = {} as Settings;

  const resolved = await resolveNoteExecRuntime('python', { interpreters: { python: py } }, settings);
  assert.equal(resolved.interpreter, py);

  const override = await createNoteExecOverride('python', settings, py);
  assert.equal(override.locked, true);
  assert.equal(override.resolved.interpreter, py);
}

console.log('note.kernel.service.test: OK');
