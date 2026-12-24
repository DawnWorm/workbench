import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Pipeline, ResolvedRuntime, Settings, Step } from '@workbench/shared';
import { isInlineCodeStep } from '@workbench/shared';
import type { PlatformAdapter } from '../platform/adapter.js';
import { applyStepVariant } from './step.variant.js';
import { resolveRuntime } from '../services/runtime.resolver.js';
import { preflightSteps } from '../services/shell.preflight.js';
import { materializeInlineCode } from './inline.code.js';
import { OutputDecoder } from './output.decoder.js';

/** 步骤执行回调，用于驱动前端进度 */
export interface StepObserver {
  onStepStart?(step: Step, index: number, total: number): void;
  onStepEnd?(step: Step, index: number, total: number, ok: boolean, output: string): void;
  onLog?(step: Step, line: string): void;
}

/** 进程真正退出回调（不等 0.5s 观察窗，进程结束后才触发） */
export type StepExitHandler = (
  index: number,
  step: Step,
  code: number | null,
  signal: NodeJS.Signals | null,
  output: string,
) => void;

/** 单个步骤执行结果 */
export interface StepResult {
  step: Step;
  ok: boolean;
  output: string;
  error?: string;
}

/**
 * Windows 前台步骤（display: foreground）：打开新的可见控制台窗口运行，
 * 输出直接显示在窗口里。
 *
 * 关键约束（经实测）：
 * 1. 本机安全策略拦截「直接新开 powershell.exe 窗口」及「-EncodedCommand 编码命令」
 *    （-coded 命令会被静默跳过，窗口只显示 pause 提示——踩过坑）。
 * 2. 可行路径：新开 cmd.exe 窗口 → cmd 内部用 powershell -File 明文执行脚本文件。
 * 因此这里把内联命令写入临时 .ps1（带 BOM，PS 5.1 中文不乱码），
 * 再用 .cmd 包装文件：`powershell -NoProfile -ExecutionPolicy Bypass -File xxx.ps1`。
 * 注意：启动器随即退出，无法按 PID 跟踪，窗口由用户关闭。
 */
function spawnForegroundWindow(cmd: string, args: string[], cwd: string | undefined): ChildProcess {
  // 包装文件放在项目 .run 目录（而非系统 Temp）：本机策略对 Temp 目录启动的进程有限制
  const runDir = path.resolve(process.cwd(), '.run');
  fs.mkdirSync(runDir, { recursive: true });
  // 清理历史遗留文件：只删较早的，避免误删正在执行的脚本。
  // 注意：不能在启动后定时删除，新窗口冷启动 PowerShell 可能慢于定时器，
  // 脚本被提前删掉会让窗口报「-File 参数指定的 .ps1 不存在」。
  try {
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const name of fs.readdirSync(runDir)) {
      if (!name.startsWith('wb-fg-')) continue;
      const f = path.join(runDir, name);
      try {
        if (fs.statSync(f).mtimeMs < cutoff) fs.unlinkSync(f);
      } catch {
        /* 忽略单个文件清理失败 */
      }
    }
  } catch {
    /* 忽略目录读取失败 */
  }
  const stamp = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const wrapper = path.join(runDir, `wb-fg-${stamp}.cmd`);

  const exe = path.basename(cmd).toLowerCase().replace(/\.exe$/, '');
  const idx = args.indexOf('-Command');
  let cmdLine: string;
  if ((exe === 'powershell' || exe === 'pwsh') && idx >= 0 && typeof args[idx + 1] === 'string') {
    // 内联 PowerShell：写成 .ps1 用 -File 执行（不用 -EncodedCommand，会被策略静默跳过）
    const script = path.join(runDir, `wb-fg-${stamp}.ps1`);
    fs.writeFileSync(script, `\uFEFF${args[idx + 1]}`, 'utf8');
    const rest = args.filter((_, i) => i !== idx && i !== idx + 1);
    const restLine = rest
      .map((a) => (/[\s]/.test(String(a)) ? `"${String(a).replace(/"/g, '\\"')}"` : String(a)))
      .join(' ');
    cmdLine = [cmd, restLine, '-ExecutionPolicy Bypass', `-File "${script}"`].filter(Boolean).join(' ').replace(/%/g, '%%');
  } else {
    const argLine = args
      .map((a) => (/[\s]/.test(String(a)) ? `"${String(a).replace(/"/g, '\\"')}"` : String(a)))
      .join(' ');
    cmdLine = [cmd, argLine].filter(Boolean).join(' ').replace(/%/g, '%%');
  }
  // 提示用英文：cmd 默认 GBK，中文 echo 会显示成乱码
  fs.writeFileSync(wrapper, `@echo off\r\ncd /d "${cwd ?? process.cwd()}"\r\n${cmdLine}\r\necho.\r\necho [workbench] Command finished. Close this window.\r\npause\r\n`);

  // 经实测可行路径：powershell 启动器（pipe stdio）→ .NET Process.Start('cmd.exe', '/c wrapper')
  const q = (s: string) => `'${String(s).replace(/'/g, "''")}'`;
  const inner = `[void][System.Diagnostics.Process]::Start('cmd.exe', '/c "${wrapper}"')`;
  const launcher = spawn('powershell', ['-NoProfile', '-Command', inner], {
    windowsHide: true,
    // 必须用 pipe：本机策略会对 stdio:'ignore' 的隐藏进程拒绝创建子进程（exit 5）
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return launcher;
}

/**
 * 脚本流水线执行器：串行执行多个 Step。
 * 支持 script-file / inline，后台 / 前台，失败 abort / continue。
 *
 * 重要：启动类脚本通常是长驻进程（如服务、模型），不能在请求里等待其结束。
 * 因此采用「spawn 后立即返回」的语义：只要进程成功拉起即视为该步骤成功，
 * 真正的「就绪」由 HealthCheck 轮询判定。输出写入日志目录供排查。
 */
export class PipelineRunner {
  private readonly backgroundProcesses = new Map<string, ChildProcess>();

  constructor(
    private readonly adapter: PlatformAdapter,
    private readonly logDir?: string,
    /** 内联代码临时目录 manifest 路径（可选） */
    private readonly inlineManifestPath?: string,
  ) {}

  async run(
    pipeline: Pipeline,
    opts: {
      cwd?: string;
      observer?: StepObserver;
      logPrefix?: string;
      /** 首步已解析的运行时（工具锁定快照 / 工具自定义）；其余步骤按各自配置解析 */
      runtime?: ResolvedRuntime;
      /** 系统设置：提供后每个步骤按自己的 runtime 解析；模块启动必须传 */
      settings?: Settings;
      /** 插值上下文 */
      vars?: Record<string, string>;
      /** 程序参数只注入第一个步骤，避免重复传参 */
      programArgs?: string[];
      /** 合并进子进程的环境变量（调用方需包含 process.env） */
      env?: Record<string, string>;
      /** 子进程真正退出时回调（用于运行状态跟踪，不影响既有「立即返回」语义） */
      onStepExit?: StepExitHandler;
      /** 调用方已完成预检（工具/流水线/模块链路），跳过 runner 内的逐步预检 */
      skipPreflight?: boolean;
    } = {},
  ): Promise<StepResult[]> {
    const results: StepResult[] = [];
    const steps = pipeline.steps ?? [];
    for (let i = 0; i < steps.length; i++) {
      const step = applyStepVariant(steps[i]);
      opts.observer?.onStepStart?.(step, i, steps.length);

      const fail = (error: string) => {
        results.push({ step, ok: false, output: '', error });
        opts.observer?.onStepEnd?.(step, i, steps.length, false, '');
        return error;
      };

      // 预检：缺 bash / PowerShell / Windows 时给明确错误，不让 spawn 抛 ENOENT
      // 调用方（工具 / 流水线脚本 / 模块启停）已做全量预检时传 skipPreflight 跳过
      if (!opts.skipPreflight) {
        const blocked = preflightSteps([step]);
        if (blocked) {
          fail(blocked);
          break;
        }
      }

      let runtime: ResolvedRuntime | undefined;
      if (i === 0 && opts.runtime) {
        runtime = opts.runtime;
      } else if (opts.settings) {
        try {
          runtime = await resolveRuntime({ settings: opts.settings, step, vars: opts.vars });
        } catch (err) {
          fail((err as Error).message);
          break;
        }
      }

      // 每一步的环境变量：步骤运行时 env 优先，调用方（参数注入）再覆盖
      const env = { ...(runtime?.env ?? {}), ...(opts.env ?? {}) };
      const result = await this.runStep(
        step,
        opts.cwd ?? step.cwd,
        opts.observer,
        opts.logPrefix,
        runtime,
        i === 0 ? (opts.programArgs ?? []) : [],
        env,
        i,
        opts.onStepExit,
      );
      results.push(result);
      opts.observer?.onStepEnd?.(step, i, steps.length, result.ok, result.output);
      if (!result.ok && step.onFail === 'abort') {
        break;
      }
    }
    return results;
  }

  private runStep(
    step: Step,
    cwd: string | undefined,
    observer?: StepObserver,
    logPrefix?: string,
    runtime?: ResolvedRuntime,
    programArgs: string[] = [],
    env?: Record<string, string>,
    index = 0,
    onStepExit?: StepExitHandler,
  ): Promise<StepResult> {
    return new Promise((resolve) => {
      // 内联代码落临时文件后再拼装启动参数（与普通脚本文件一致）
      let mat: ReturnType<typeof materializeInlineCode> = null;
      let spawnStep = step;
      let spawnRuntime = runtime;
      if (runtime && isInlineCodeStep(step)) {
        try {
          mat = materializeInlineCode(step, runtime, { manifestPath: this.inlineManifestPath });
          if (mat) {
            spawnStep = mat.step;
            spawnRuntime = mat.runtime;
          }
        } catch (err) {
          resolve({ step, ok: false, output: '', error: (err as Error).message });
          return;
        }
      }
      const { cmd, args } = this.adapter.buildSpawnArgs(spawnStep, spawnRuntime, programArgs);
      const fullCommand = [cmd, ...args].join(' ');

      // 准备日志文件
      let logStream: fs.WriteStream | undefined;
      let logPath = '';
      if (this.logDir) {
        fs.mkdirSync(this.logDir, { recursive: true });
        const safeName = (logPrefix ?? step.name ?? 'step').replace(/[^\w\u4e00-\u9fa5-]/g, '_');
        logPath = path.join(this.logDir, `${safeName}.log`);
        logStream = fs.createWriteStream(logPath, { flags: 'a' });
        logStream.write(`\n===== ${new Date().toISOString()} | ${step.name || 'step'} =====\n$ ${fullCommand}\n`);
      }

      let spawnError: Error | undefined;
      let child: ChildProcess;
      const isWin = process.platform === 'win32';
      const isForeground = step.display === 'foreground' && isWin;
      try {
        if (isForeground) {
          // 前台：新开可见控制台窗口（输出在窗口里，不落日志）
          child = spawnForegroundWindow(cmd, args, cwd);
        } else {
          child = spawn(cmd, args, {
            cwd,
            shell: false,
            // POSIX：detached 让脚本自成进程组，父进程退出后仍存活；
            // Windows：detached 会新开控制台窗口且破坏管道，改用 windowsHide 隐藏窗口
            detached: !isWin,
            windowsHide: isWin,
            stdio: ['ignore', 'pipe', 'pipe'],
            // 关键：必须带上 process.env，否则子进程会丢掉 PATH
            env: env ? { ...process.env, ...env } : process.env,
          });
        }
      } catch (err) {
        spawnError = err as Error;
        mat?.cleanup();
        logStream?.end();
        resolve({
          step,
          ok: false,
          output: '',
          error: `sys:spawnFailed:${JSON.stringify({ p1: spawnError.message })}`,
        });
        return;
      }

      // 记录后台进程（供 stop 使用）
      const procKey = logPrefix ? `${logPrefix}:${step.name}` : step.name;
      this.backgroundProcesses.set(procKey, child);
      child.on('close', () => this.backgroundProcesses.delete(procKey));

      // 内联代码临时目录清理：普通后台进程退出后清理；前台窗口无法跟踪真实进程，
      // 延迟清理（manifest 启动 sweep 兜底）
      if (mat) {
        if (isForeground) {
          const cleanupTimer = setTimeout(() => mat?.cleanup(), 10 * 60 * 1000);
          cleanupTimer.unref?.();
        } else {
          child.on('close', () => mat?.cleanup());
        }
      }

      let output = '';
      const decoder = new OutputDecoder();
      const appendText = (line: string) => {
        if (!line) return;
        output += line;
        logStream?.write(line);
        observer?.onLog?.(step, line);
      };
      const capture = (d: Buffer) => appendText(decoder.push(d));
      child.stdout?.on('data', capture);
      child.stderr?.on('data', capture);
      // 先于 onStepExit / once 的 close 监听注册，保证残留字节在收尾前冲掉
      child.on('close', () => appendText(decoder.flush()));

      child.on('error', (err) => {
        spawnError = err;
        logStream?.write(`[error] ${err.message}\n`);
      });

      // 真实退出通知：close 只触发一次，供上层更新运行状态
      if (onStepExit) {
        child.on('close', (code, signal) => onStepExit(index, step, code, signal, output));
      }

      // 一次性快路径：等待进程真正退出，按退出码判定成败（前台窗口分支不进入此路径）
      if (!isForeground && (step.lifecycle ?? 'daemon') === 'once') {
        let settled = false;
        let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
        const finish = (result: StepResult) => {
          if (settled) return;
          settled = true;
          if (timeoutTimer) clearTimeout(timeoutTimer);
          this.backgroundProcesses.delete(procKey);
          mat?.cleanup();
          logStream?.end();
          resolve(result);
        };

        // 超时终止：<=0 视为不超时；到点按既有跨平台策略终止进程树
        if (step.timeout > 0) {
          timeoutTimer = setTimeout(() => {
            this.stopProcess(procKey);
            logStream?.write(`[runner] 超时 ${step.timeout}s，已终止进程\n`);
            finish({
              step,
              ok: false,
              output,
              error: `sys:scriptTimeout:${JSON.stringify({ p1: String(step.timeout) })}`,
            });
          }, step.timeout * 1000);
        }

        child.on('close', (code, signal) => {
          if (settled) return;
          if (spawnError) {
            finish({ step, ok: false, output, error: spawnError.message });
          } else if (code === 0) {
            if (logPath) logStream?.write(`[runner] 已执行完成 (exit 0)\n`);
            finish({ step, ok: true, output });
          } else {
            finish({
              step,
              ok: false,
              output,
              error: `sys:scriptExited:${JSON.stringify({ p1: String(code ?? signal), p2: output.slice(-300) })}`,
            });
          }
        });
        return;
      }

      // 关键：进程拉起后短暂观察（0.5s），若立即异常退出则判失败；
      // 否则视为「已在后台运行」，立即返回成功，不等待长驻脚本结束。
      const settleDelay = 500;
      const timer = setTimeout(() => {
        const exitCode = child.exitCode;
        const signaled = child.signalCode !== null;
        if (spawnError) {
          resolve({ step, ok: false, output, error: spawnError.message });
        } else if (exitCode !== null && exitCode !== 0) {
          resolve({
            step,
            ok: false,
            output,
            error: `sys:scriptExitFast:${JSON.stringify({ p1: String(exitCode), p2: output.slice(-300) })}`,
          });
        } else if (signaled) {
          resolve({
            step,
            ok: false,
            output,
            error: `sys:scriptKilled:${JSON.stringify({ p1: output.slice(-300) })}`,
          });
        } else {
          // exitCode===0（一次性脚本完成）或 null（长驻脚本仍在跑）都视为成功
          const msg = exitCode === 0 ? '已执行完成' : '已在后台运行';
          if (logPath) logStream?.write(`[runner] ${msg} (pid ${child.pid})\n`);
          resolve({ step, ok: true, output, error: undefined });
        }
        child.unref();
        logStream?.end();
      }, settleDelay);

      // 若脚本在观察期内就退出，清理定时器但仍走上面的判定（通过 exitCode）
      child.on('close', () => {
        if (spawnError === undefined && child.exitCode !== 0 && timer) {
          // 立即退出为异常的情况，提前结束观察
          clearTimeout(timer);
          resolve({
            step,
            ok: false,
            output,
            error: `sys:scriptExited:${JSON.stringify({ p1: String(child.exitCode), p2: output.slice(-300) })}`,
          });
          logStream?.end();
        }
      });
    });
  }

  /** 停止指定步骤启动的后台进程（跨平台） */
  stopProcess(name: string): boolean {
    const child = this.backgroundProcesses.get(name);
    if (!child || !child.pid) return false;

    // Windows：负 PID 进程组信号不可用，用 taskkill /T 结束整棵进程树
    if (process.platform === 'win32') {
      try {
        execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        this.backgroundProcesses.delete(name);
        return true;
      } catch {
        try {
          child.kill();
          return true;
        } catch {
          return false;
        }
      }
    }

    // POSIX：优先终止整个进程组（detached 后子进程自成组）
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        return false;
      }
    }
    this.backgroundProcesses.delete(name);
    return true;
  }

  listProcesses(): { name: string; pid: number | undefined }[] {
    return [...this.backgroundProcesses.entries()].map(([name, c]) => ({
      name,
      pid: c.pid,
    }));
  }
}
