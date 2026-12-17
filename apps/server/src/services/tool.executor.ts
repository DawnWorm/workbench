import fs from 'node:fs';
import type { Tool } from '@workbench/shared';
import type { PlatformAdapter } from '../platform/adapter.js';
import { PipelineRunner, type StepResult } from '../engine/pipeline.runner.js';
import { RuntimeError } from '../errors.js';
import type { SettingsService } from './settings.service.js';
import { resolveForTool } from './runtime.resolver.js';
import { validateParamValues } from './param.validator.js';
import { injectParams } from './param.inject.js';
import { applyPipelineVariants } from '../engine/step.variant.js';
import { preflightSteps } from './shell.preflight.js';
import type { ToolExecutionGate } from './tool.gate.js';
import { resolveHomePath, applyHomeToPipeline } from './home.variable.js';
import type { ToolRunRegistry } from './tool.run.registry.js';

/** 文件/系统应用工具的结果 */
export interface OpenResult {
  ok: boolean;
  message: string;
  /** 是否触发「打开方式」选择（无默认打开方式时） */
  needsOpenWith?: boolean;
  openWithOptions?: { label: string; command: string }[];
  /** 命令类工具的运行记录 id（真实执行结果需轮询 /api/tools/runs/:runId） */
  runId?: string;
  /** 失败时参数替换后的实际脚本 */
  script?: string;
}

/** 启动参数：key 为参数名，值由服务端二次校验 */
export interface ExecuteInput {
  args?: Record<string, unknown>;
}

/** 工具执行服务：三类工具的「点击即用」行为 */
export class ToolExecutor {
  private readonly runner: PipelineRunner;

  constructor(
    private readonly adapter: PlatformAdapter,
    private readonly settings: SettingsService,
    private readonly logDir?: string,
    /** 全局执行闸门：限制同时启动的工具数（可选，便于测试与独立使用） */
    private readonly gate?: ToolExecutionGate,
    /** 命令类工具运行记录：execute 返回 runId，前端据此轮询真实执行结果 */
    private readonly runs?: ToolRunRegistry,
  ) {
    this.runner = new PipelineRunner(adapter, logDir);
  }

  async execute(tool: Tool, input: ExecuteInput = {}): Promise<OpenResult> {
    if (!this.gate) return this.dispatch(tool, input);
    // 所有入口（单点 / 批量 / 多页面）共用同一并发上限
    await this.gate.acquire();
    try {
      return await this.dispatch(tool, input);
    } finally {
      this.gate.release();
    }
  }

  private async dispatch(tool: Tool, input: ExecuteInput): Promise<OpenResult> {
    switch (tool.type) {
      case 'command':
        return this.executeCommand(tool, input.args);
      case 'file':
        return this.executeFile(tool);
      case 'app':
        return this.executeApp(tool);
      case 'bookmark':
        return this.executeBookmark(tool);
      default:
        throw new RuntimeError(`未知工具类型: ${(tool as Tool).type}`);
    }
  }

  private async executeCommand(tool: Tool, inputArgs?: Record<string, unknown>): Promise<OpenResult> {
    if (!tool.command) throw new RuntimeError('命令工具缺少配置');
    // Home 是执行期机器路径（锁定工具例外）：必填校验直接读当前设置，不读工具快照
    const settings = this.settings.get();
    const home = resolveHomePath(settings);
    if (!home) return { ok: false, message: 'sys:homeRequired' };
    const original = tool.command.start;
    // 平台变体先套用：命令、解释器、类型都可能随平台不同
    const effective = applyPipelineVariants(original);
    const steps = effective.steps ?? [];
    const first = steps[0];
    if (!first) throw new RuntimeError('命令工具缺少启动步骤');

    // 预检：缺 bash / PowerShell / Windows 时给明确错误，不让 spawn 抛 ENOENT
    const blocked = preflightSteps(steps);
    if (blocked) return { ok: false, message: blocked };

    // locked 工具的解析完全不读全局设置（隔离硬约束）
    const runtime = await resolveForTool(tool, first, settings, {
      WB_TOOL_NAME: tool.name,
      WB_TOOL_CWD: first.cwd ?? process.cwd(),
    });
    const values = validateParamValues(tool.command.params, inputArgs);

    // 参数注入抽为共享纯函数（与流水线脚本执行共用，行为逐分支一致）
    const { pipeline, env, programArgs, argDir } = injectParams({
      steps,
      params: tool.command.params,
      values,
      firstStepType: first.type,
      baseEnv: runtime.env,
      runtimeKind: runtime.kind,
    });

    // 参数替换后的实际脚本（template 注入已生效），失败时回传给前端展示
    const resolvedScript = pipeline.steps
      .map((s, i) => `# ${i + 1}. ${s.name || 'step'}\n${s.command}`)
      .join('\n\n');
    const run = this.runs?.create({ toolId: tool.id, toolName: tool.name, script: resolvedScript });

    let pending = 0;
    let exitCode: number | undefined;
    let lastOutput = '';
    let exitError: { code: number | null; signal: NodeJS.Signals | null; output: string } | undefined;
    const tail = (text: string) => text.slice(-300);

    /** 所有已启动步骤都真正退出后，落终态（成功/失败） */
    const finalizeIfDone = () => {
      if (!run || pending > 0) return;
      if (exitError) {
        this.runs?.update(run.id, {
          status: 'failed',
          endedAt: Date.now(),
          exitCode: exitError.code ?? undefined,
          error: exitError.signal
            ? `sys:scriptKilled:${JSON.stringify({ p1: tail(exitError.output) })}`
            : `sys:scriptExited:${JSON.stringify({ p1: String(exitError.code), p2: tail(exitError.output) })}`,
          outputTail: tail(exitError.output),
        });
      } else {
        this.runs?.update(run.id, {
          status: 'succeeded',
          endedAt: Date.now(),
          exitCode,
          outputTail: tail(lastOutput),
        });
      }
    };

    let results: StepResult[];
    try {
      results = await this.runner.run(applyHomeToPipeline(pipeline, home), {
        // 首步用锁定快照 / 工具自定义；后续步骤各自解析
        runtime,
        settings,
        vars: { WB_TOOL_NAME: tool.name, WB_HOME: home },
        programArgs,
        env,
        logPrefix: tool.id,
        // 入口已做全量预检，避免 runner 内重复预检
        skipPreflight: true,
        observer: { onStepStart: () => { pending += 1; } },
        onStepExit: (_index, _step, code, signal, output) => {
          pending -= 1;
          lastOutput = output;
          if (code !== null) exitCode = code;
          if (signal || (code !== null && code !== 0)) {
            if (!exitError) exitError = { code, signal, output };
          }
          finalizeIfDone();
        },
      });
    } finally {
      if (argDir) {
        try { fs.rmSync(argDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
      }
    }
    const failed = results.find((r) => !r.ok);
    if (failed) {
      if (run) {
        this.runs?.update(run.id, {
          status: 'failed',
          endedAt: Date.now(),
          error: failed.error ?? 'sys:startFailed',
          outputTail: tail(failed.output),
        });
      }
      return {
        ok: false,
        message: failed.error ?? 'sys:startFailed',
        runId: run?.id,
        script: resolvedScript,
      };
    }
    // 拉起成功：长驻进程保持 running，退出后由 onStepExit 更新为终态
    finalizeIfDone();
    return { ok: true, message: 'sys:launched', runId: run?.id };
  }

  private async executeFile(tool: Tool): Promise<OpenResult> {
    if (!tool.file) throw new RuntimeError('文件工具缺少配置');
    const path = tool.file.path;
    // 用户已配置过打开方式
    if (tool.file.openWith) {
      const { execFile } = await import('node:child_process');
      const { promisify } = await import('node:util');
      const execFileP = promisify(execFile);
      try {
        await execFileP(tool.file.openWith, [path], { shell: true });
        return { ok: true, message: 'sys:opened' };
      } catch {
        // 打开方式失效，回落到默认
      }
    }
    try {
      await this.adapter.openPath(path);
      return { ok: true, message: 'sys:opened' };
    } catch {
      // 无默认打开方式：返回可选项，让前端弹「打开方式」选择
      const options = await this.adapter.listOpenWithOptions(path);
      return {
        ok: false,
        message: 'sys:noOpenWith',
        needsOpenWith: true,
        openWithOptions: options,
      };
    }
  }

  private async executeApp(tool: Tool): Promise<OpenResult> {
    if (!tool.app) throw new RuntimeError('系统应用工具缺少配置');
    try {
      await this.adapter.openApp(tool.app.appId);
      return { ok: true, message: 'sys:opened' };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }

  /** 打开书签：用系统默认浏览器打开 URL */
  private async executeBookmark(tool: Tool): Promise<OpenResult> {
    if (!tool.bookmark?.url) return { ok: false, message: '书签缺少 URL 配置' };
    try {
      await this.adapter.openUrl(tool.bookmark.url);
      return { ok: true, message: 'sys:opened' };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }

  /** 获取系统应用图标 */
  async resolveAppIcon(appId: string): Promise<string | undefined> {
    return this.adapter.resolveAppIcon(appId);
  }

  /** 检测系统应用是否正在运行 */
  async isAppRunning(appId: string): Promise<boolean> {
    return this.adapter.isAppRunning(appId);
  }
}
