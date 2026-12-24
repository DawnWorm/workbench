import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import type { ResolvedRuntime, Step } from '@workbench/shared';
import type { PlatformAdapter } from '../platform/adapter.js';
import { OutputDecoder } from './output.decoder.js';

/** 可 kill 的运行中句柄（供取消使用） */
export interface ScriptHandle {
  kill(): void;
}

export interface ScriptRunOptions {
  /** 已 applyStepVariant 的步骤 */
  step: Step;
  runtime?: ResolvedRuntime;
  cwd?: string;
  programArgs?: string[];
  env?: Record<string, string>;
  /** 超时毫秒数；<=0 视为不超时（等待退出直到结束或取消） */
  timeoutMs: number;
  onLog?: (chunk: string) => void;
  /** 取消信号：为真时启动前直接返回取消 */
  signal?: { cancelled: boolean };
  /** spawn 成功后回调可 kill 的句柄 */
  onSpawn?: (handle: ScriptHandle) => void;
}

export interface ScriptRunResult {
  ok: boolean;
  exitCode: number | null;
  output: string;
  /** sys: 协议串 */
  error?: string;
}

/**
 * 流水线脚本执行器 —— 「等待退出」语义。
 *
 * 与既有 `PipelineRunner` 的关键差异（后者是「拉起即返回」，服务于长驻进程）：
 * - 本执行器**等待进程 close**，以退出码判定成功/失败；串行编排必须「完全结束」才能进下一步。
 * - 支持超时杀进程树；跨平台 kill 与 `PipelineRunner.stopProcess` 同策略。
 * - `display: 'foreground'` 在流水线内**强制降级为后台管道模式**：前台模式无法判定
 *   「完全结束」（启动器随即退出、无法按 PID 跟踪），与串行语义冲突。
 *
 * 注意：长驻「服务启动类」脚本会把步骤挂到超时；流水线步骤应为一次性脚本。
 */
export class PipelineScriptRunner {
  constructor(
    private readonly adapter: PlatformAdapter,
    /** 可注入的 spawn（便于单测注入假子进程；默认使用 node:child_process.spawn） */
    private readonly spawnFn: typeof spawn = spawn,
  ) {}

  run(opts: ScriptRunOptions): Promise<ScriptRunResult> {
    // 取消信号为真：启动前直接返回，不 spawn
    if (opts.signal?.cancelled) {
      return Promise.resolve({ ok: false, exitCode: null, output: '', error: 'sys:pipelineCancelled' });
    }

    return new Promise<ScriptRunResult>((resolve) => {
      const { cmd, args } = this.adapter.buildSpawnArgs(opts.step, opts.runtime, opts.programArgs ?? []);
      const cwd = opts.cwd ?? opts.step.cwd;
      const isWin = process.platform === 'win32';

      let child: ChildProcess;
      try {
        // 忽略 display：流水线一律后台管道执行（见类注释）
        child = this.spawnFn(cmd, args, {
          cwd,
          shell: false,
          // POSIX detached 自成进程组（便于整组 kill）；Windows 用 windowsHide 隐藏窗口
          detached: !isWin,
          windowsHide: isWin,
          stdio: ['ignore', 'pipe', 'pipe'],
          // 必须带上 process.env，否则子进程丢掉 PATH
          env: opts.env ? { ...process.env, ...opts.env } : process.env,
        });
      } catch (err) {
        resolve({
          ok: false,
          exitCode: null,
          output: '',
          error: `sys:spawnFailed:${JSON.stringify({ p1: (err as Error).message })}`,
        });
        return;
      }

      // 暴露可 kill 的句柄
      opts.onSpawn?.({ kill: () => this.kill(child) });

      let output = '';
      let settled = false;
      let timedOut = false;

      const finish = (result: ScriptRunResult) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(result);
      };

      const decoder = new OutputDecoder();
      const appendText = (text: string) => {
        if (!text) return;
        output += text;
        opts.onLog?.(text);
      };
      const capture = (chunk: Buffer) => appendText(decoder.push(chunk));
      child.stdout?.on('data', capture);
      child.stderr?.on('data', capture);
      child.on('close', () => appendText(decoder.flush()));

      child.on('error', (err) => {
        finish({
          ok: false,
          exitCode: null,
          output,
          error: `sys:spawnFailed:${JSON.stringify({ p1: err.message })}`,
        });
      });

      // 超时杀进程树
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (opts.timeoutMs > 0) {
        timer = setTimeout(() => {
          timedOut = true;
          this.kill(child);
          finish({
            ok: false,
            exitCode: child.exitCode,
            output,
            error: `sys:scriptTimeout:${JSON.stringify({ p1: Math.round(opts.timeoutMs / 1000) })}`,
          });
        }, opts.timeoutMs);
      }

      // 关键：等待 close，以退出码判定
      child.on('close', (code) => {
        if (settled) return;
        if (timedOut) {
          // 超时已 resolve，这里仅兜底
          finish({ ok: false, exitCode: code, output, error: `sys:scriptTimeout:${JSON.stringify({ p1: Math.round(opts.timeoutMs / 1000) })}` });
          return;
        }
        if (opts.signal?.cancelled) {
          finish({ ok: false, exitCode: code, output, error: 'sys:pipelineCancelled' });
          return;
        }
        if (code === 0) {
          finish({ ok: true, exitCode: 0, output });
          return;
        }
        finish({
          ok: false,
          exitCode: code,
          output,
          error: `sys:scriptExited:${JSON.stringify({ p1: String(code), p2: output.slice(-300) })}`,
        });
      });
    });
  }

  /** 跨平台进程树 kill（与 PipelineRunner.stopProcess 同策略）；失败不抛异常 */
  kill(child: ChildProcess): void {
    if (!child.pid) return;
    if (process.platform === 'win32') {
      try {
        execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        return;
      } catch {
        try {
          child.kill();
        } catch {
          /* 忽略 */
        }
        return;
      }
    }
    // POSIX：优先终止整个进程组（detached 后子进程自成组）
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        /* 忽略 */
      }
    }
  }
}
