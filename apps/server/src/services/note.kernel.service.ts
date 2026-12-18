import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExecLanguage, ResolvedRuntime } from '@workbench/shared';
import { RuntimeError } from '../errors.js';

const KERNEL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../engine/kernel');
/** 内核就绪等待上限（启动解释器/驱动的时间预算） */
const READY_TIMEOUT_MS = 15000;
/** 空闲扫描间隔上限（避免定时器过密） */
const IDLE_SCAN_MS = 30000;

export interface NoteKernelLimits {
  kernelIdleMs: number;
  kernelMax: number;
}

export interface NoteKernelDeps {
  limits: NoteKernelLimits;
  /** 可注入 spawn（单测用假子进程） */
  spawnFn?: typeof spawn;
  /** 可注入文件存在性探测（JDK / jshell） */
  existsFn?: (target: string) => boolean;
  /** 驱动脚本目录（默认 apps/server/src/engine/kernel） */
  driverDir?: string;
  now?: () => number;
}

export interface KernelRunOptions {
  timeoutMs: number;
  onLog?: (chunk: string) => void;
  signal?: { cancelled: boolean };
  runtime: ResolvedRuntime;
  env?: Record<string, string>;
  cwd?: string;
  programArgs?: string[];
  /** 笔记级 JDK 路径（决定 JShell / 独立进程形态） */
  javaHome?: string;
}

export interface KernelRunResult {
  ok: boolean;
  exitCode: number | null;
  output: string;
  error?: string;
}

interface PendingRun {
  seq: number;
  output: string;
  settled: boolean;
  resolve: (result: KernelRunResult) => void;
  timer?: ReturnType<typeof setTimeout>;
  onLog?: (chunk: string) => void;
}

interface ReadyWaiter {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface KernelEntry {
  key: string;
  child: ChildProcess;
  ready: boolean;
  dead: boolean;
  buffer: string;
  seq: number;
  lastActiveAt: number;
  waiters: ReadyWaiter[];
  pending?: PendingRun;
}

/**
 * 可执行笔记的共享内核服务。
 *
 * - 键为 `noteId:language`，同笔记同语言跨片段共享上下文；
 * - 驱动通过 stdin/stdout 逐行 JSON 通信（见 `engine/kernel/*.driver.*`）；
 * - 空闲回收 + 全局上限淘汰；进程异常退出后下次重建并提示内核已重启。
 */
export class NoteKernelService {
  private readonly kernels = new Map<string, KernelEntry>();
  private readonly spawnFn: typeof spawn;
  private readonly exists: (target: string) => boolean;
  private readonly driverDir: string;
  private readonly now: () => number;
  private readonly reapTimer: ReturnType<typeof setInterval>;

  constructor(private readonly deps: NoteKernelDeps) {
    this.spawnFn = deps.spawnFn ?? spawn;
    this.exists = deps.existsFn ?? ((target) => fs.existsSync(target));
    this.driverDir = deps.driverDir ?? KERNEL_DIR;
    this.now = deps.now ?? (() => Date.now());
    this.reapTimer = setInterval(
      () => this.reapIdle(),
      Math.min(deps.limits.kernelIdleMs, IDLE_SCAN_MS),
    );
    this.reapTimer.unref?.();
  }

  /** 执行一个代码片段（Python / JS / Java） */
  async run(
    noteId: string,
    language: ExecLanguage,
    code: string,
    opts: KernelRunOptions,
  ): Promise<KernelRunResult> {
    if (opts.signal?.cancelled) {
      return { ok: false, exitCode: null, output: '', error: 'sys:noteExecCancelled' };
    }
    if (language === 'java' && this.javaMode(opts.javaHome, opts.runtime.interpreter) === 'process') {
      return this.runJavaProcess(code, opts);
    }
    const entry = await this.acquire(noteId, language, opts);
    return this.execInKernel(entry, code, opts);
  }

  /** Java 内核形态：所选 JDK 存在 jshell → 共享内核；否则独立进程 */
  javaMode(javaHome?: string, javaInterpreter?: string): 'jshell' | 'process' {
    const binDir = javaHome
      ? path.join(javaHome, 'bin')
      : javaInterpreter
        ? path.dirname(javaInterpreter)
        : '';
    if (!binDir) return 'process';
    const jshell = path.join(binDir, process.platform === 'win32' ? 'jshell.exe' : 'jshell');
    return this.exists(jshell) ? 'jshell' : 'process';
  }

  dispose(noteId: string, language?: ExecLanguage): void {
    const prefix = `${noteId}:`;
    for (const [key, entry] of [...this.kernels.entries()]) {
      if (!key.startsWith(prefix)) continue;
      if (language && key !== `${noteId}:${language}`) continue;
      this.kill(entry);
    }
  }

  disposeAll(): void {
    clearInterval(this.reapTimer);
    for (const entry of [...this.kernels.values()]) this.kill(entry);
  }

  // ---------- 内核生命周期 ----------

  private async acquire(
    noteId: string,
    language: ExecLanguage,
    opts: KernelRunOptions,
  ): Promise<KernelEntry> {
    const key = `${noteId}:${language}`;
    const existing = this.kernels.get(key);
    if (existing && !existing.dead) {
      await this.waitReady(existing);
      existing.lastActiveAt = this.now();
      return existing;
    }
    this.evictIfNeeded();
    const entry = this.spawnKernel(key, language, opts);
    this.kernels.set(key, entry);
    try {
      await this.waitReady(entry);
    } catch (err) {
      this.kill(entry);
      throw err;
    }
    return entry;
  }

  private spawnKernel(key: string, language: ExecLanguage, opts: KernelRunOptions): KernelEntry {
    let cmd = opts.runtime.interpreter;
    let args: string[];
    if (language === 'python') {
      args = ['-u', path.join(this.driverDir, 'python.driver.py')];
    } else if (language === 'js') {
      args = [path.join(this.driverDir, 'js.driver.mjs')];
    } else {
      // Java：Node 驱动再拉起 jshell（保持 JSON 行协议统一）
      cmd = process.execPath;
      args = [path.join(this.driverDir, 'java.driver.js')];
    }
    args.push(...(opts.programArgs ?? []));

    const env: Record<string, string> = { ...opts.runtime.env, ...(opts.env ?? {}) };
    if (language === 'java') env.WB_JAVA_HOME = opts.javaHome ?? '';

    const child = this.spawnFn(cmd, args, {
      cwd: opts.cwd,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const entry: KernelEntry = {
      key,
      child,
      ready: false,
      dead: false,
      buffer: '',
      seq: 0,
      lastActiveAt: this.now(),
      waiters: [],
    };

    child.stdout?.on('data', (chunk: Buffer) => this.consume(entry, chunk.toString()));
    child.stderr?.on('data', (chunk: Buffer) => this.consume(entry, chunk.toString()));
    child.on('exit', (code) => this.onExit(entry, code));
    child.on('error', () => this.onExit(entry, null));
    return entry;
  }

  private waitReady(entry: KernelEntry): Promise<void> {
    if (entry.ready) return Promise.resolve();
    if (entry.dead) return Promise.reject(new RuntimeError('sys:noteKernelRestarted'));
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        entry.waiters = entry.waiters.filter((w) => w.timer !== timer);
        reject(new RuntimeError('sys:noteExecRuntimeMissing'));
      }, READY_TIMEOUT_MS);
      timer.unref?.();
      entry.waiters.push({ resolve, reject, timer });
    });
  }

  private consume(entry: KernelEntry, text: string): void {
    entry.buffer += text;
    let index = entry.buffer.indexOf('\n');
    while (index >= 0) {
      const line = entry.buffer.slice(0, index).trim();
      entry.buffer = entry.buffer.slice(index + 1);
      if (line) this.handleLine(entry, line);
      index = entry.buffer.indexOf('\n');
    }
  }

  private handleLine(entry: KernelEntry, line: string): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line) as Record<string, unknown>;
    } catch {
      // 非协议行（驱动自身的异常输出）丢弃，避免污染片段结果
      return;
    }
    if (message.type === 'ready') {
      entry.ready = true;
      entry.lastActiveAt = this.now();
      const waiters = entry.waiters;
      entry.waiters = [];
      for (const waiter of waiters) {
        clearTimeout(waiter.timer);
        waiter.resolve();
      }
      return;
    }

    const pending = entry.pending;
    if (!pending || pending.seq !== message.seq) return;

    if (message.type === 'stdout' || message.type === 'stderr') {
      const data = String(message.data ?? '');
      pending.output += data;
      pending.onLog?.(data);
      return;
    }
    if (message.type === 'done') {
      this.settle(pending, {
        ok: Boolean(message.ok),
        exitCode: null,
        output: pending.output,
        error: typeof message.error === 'string' && message.error ? message.error : undefined,
      });
    }
  }

  private onExit(entry: KernelEntry, code: number | null): void {
    entry.dead = true;
    entry.ready = false;
    this.kernels.delete(entry.key);
    for (const waiter of entry.waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(new RuntimeError('sys:noteKernelRestarted'));
    }
    entry.waiters = [];
    if (entry.pending) {
      this.settle(entry.pending, {
        ok: false,
        exitCode: code,
        output: entry.pending.output,
        error: 'sys:noteKernelRestarted',
      });
    }
  }

  private execInKernel(entry: KernelEntry, code: string, opts: KernelRunOptions): Promise<KernelRunResult> {
    return new Promise<KernelRunResult>((resolve) => {
      if (opts.signal?.cancelled) {
        resolve({ ok: false, exitCode: null, output: '', error: 'sys:noteExecCancelled' });
        return;
      }
      const seq = entry.seq + 1;
      entry.seq = seq;
      entry.lastActiveAt = this.now();

      const pending: PendingRun = {
        seq,
        output: '',
        settled: false,
        resolve,
        onLog: opts.onLog,
      };
      entry.pending = pending;

      try {
        entry.child.stdin?.write(
          `${JSON.stringify({ seq, code, timeoutMs: opts.timeoutMs })}\n`,
        );
      } catch {
        this.settle(pending, {
          ok: false,
          exitCode: null,
          output: '',
          error: 'sys:noteKernelRestarted',
        });
        return;
      }

      if (opts.timeoutMs > 0) {
        pending.timer = setTimeout(() => {
          // 片段超时直接杀内核（上下文重置），避免死循环拖垮整篇
          this.kill(entry);
          this.settle(pending, {
            ok: false,
            exitCode: null,
            output: pending.output,
            error: 'sys:noteExecTimeout',
          });
        }, opts.timeoutMs);
        pending.timer.unref?.();
      }
    });
  }

  private settle(pending: PendingRun, result: KernelRunResult): void {
    if (pending.settled) return;
    pending.settled = true;
    if (pending.timer) clearTimeout(pending.timer);
    pending.resolve(result);
  }

  private kill(entry: KernelEntry): void {
    entry.dead = true;
    entry.ready = false;
    this.kernels.delete(entry.key);
    try {
      entry.child.kill();
    } catch {
      // 进程已退出：忽略
    }
  }

  private evictIfNeeded(): void {
    const max = this.deps.limits.kernelMax;
    while (this.kernels.size >= max) {
      let victim: KernelEntry | undefined;
      for (const entry of this.kernels.values()) {
        if (entry.pending) continue;
        if (!victim || entry.lastActiveAt < victim.lastActiveAt) victim = entry;
      }
      if (!victim) {
        throw new RuntimeError('sys:noteExecBusy');
      }
      this.kill(victim);
    }
  }

  private reapIdle(): void {
    const idleMs = this.deps.limits.kernelIdleMs;
    const now = this.now();
    for (const entry of [...this.kernels.values()]) {
      if (entry.pending) continue;
      if (now - entry.lastActiveAt >= idleMs) this.kill(entry);
    }
  }

  // ---------- Java 独立进程形态（无 jshell 的 JDK） ----------

  private runJavaProcess(code: string, opts: KernelRunOptions): Promise<KernelRunResult> {
    const javaHome = opts.javaHome;
    const binDir = javaHome
      ? path.join(javaHome, 'bin')
      : path.dirname(opts.runtime.interpreter);
    const javac = path.join(binDir, process.platform === 'win32' ? 'javac.exe' : 'javac');
    const java = opts.runtime.interpreter;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-note-java-'));
    const source = path.join(tempDir, 'WbSnippet.java');
    const indented = code
      .split('\n')
      .map((line) => `    ${line}`)
      .join('\n');
    const sourceCode = `public class WbSnippet {\n  public static void main(String[] args) throws Exception {\n${indented}\n  }\n}\n`;

    const cleanup = () => {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // 临时目录清理失败不影响执行结果
      }
    };

    return new Promise<KernelRunResult>((resolve) => {
      let settled = false;
      let output = '';
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (result: KernelRunResult) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        cleanup();
        resolve(result);
      };
      const cancelCheck = () => {
        if (opts.signal?.cancelled) {
          finish({ ok: false, exitCode: null, output, error: 'sys:noteExecCancelled' });
          return true;
        }
        return false;
      };

      if (cancelCheck()) return;
      try {
        fs.writeFileSync(source, sourceCode, 'utf8');
      } catch (err) {
        finish({
          ok: false,
          exitCode: null,
          output: '',
          error: `sys:scriptExited:${JSON.stringify({ p1: 'javac', p2: (err as Error).message })}`,
        });
        return;
      }

      if (opts.timeoutMs > 0) {
        timer = setTimeout(() => {
          finish({
            ok: false,
            exitCode: null,
            output,
            error: 'sys:noteExecTimeout',
          });
        }, opts.timeoutMs);
        timer.unref?.();
      }

      const compile = this.spawnFn(javac, ['-encoding', 'UTF-8', '-d', tempDir, source], {
        cwd: tempDir,
        env: { ...process.env, ...opts.runtime.env, ...(opts.env ?? {}) },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      compile.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString();
        output += text;
        opts.onLog?.(text);
      });
      compile.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString();
        output += text;
        opts.onLog?.(text);
      });
      compile.on('error', (err) => {
        finish({
          ok: false,
          exitCode: null,
          output,
          error: `sys:scriptExited:${JSON.stringify({ p1: 'javac', p2: err.message })}`,
        });
      });
      compile.on('close', (compileCode) => {
        if (settled) return;
        if (cancelCheck()) return;
        if (compileCode !== 0) {
          finish({
            ok: false,
            exitCode: compileCode,
            output,
            error: `sys:scriptExited:${JSON.stringify({ p1: 'javac', p2: output.slice(-300) })}`,
          });
          return;
        }

        const run = this.spawnFn(java, ['-cp', tempDir, 'WbSnippet'], {
          cwd: tempDir,
          env: { ...process.env, ...opts.runtime.env, ...(opts.env ?? {}) },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        const prefix = 'sys:noteJavaNoSharedContext\n';
        output += prefix;
        opts.onLog?.(prefix);
        run.stdout?.on('data', (chunk: Buffer) => {
          const text = chunk.toString();
          output += text;
          opts.onLog?.(text);
        });
        run.stderr?.on('data', (chunk: Buffer) => {
          const text = chunk.toString();
          output += text;
          opts.onLog?.(text);
        });
        run.on('error', (err) => {
          finish({
            ok: false,
            exitCode: null,
            output,
            error: `sys:scriptExited:${JSON.stringify({ p1: 'java', p2: err.message })}`,
          });
        });
        run.on('close', (runCode) => {
          if (settled) return;
          if (cancelCheck()) return;
          finish({
            ok: runCode === 0,
            exitCode: runCode,
            output,
            error:
              runCode === 0
                ? undefined
                : `sys:scriptExited:${JSON.stringify({ p1: String(runCode), p2: output.slice(-300) })}`,
          });
        });
      });
    });
  }
}
