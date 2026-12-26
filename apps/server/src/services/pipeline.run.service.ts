import { EventEmitter } from 'node:events';
import { v4 as uuid } from 'uuid';
import type {
  PipelineDef,
  PipelineOpenWithRequest,
  PipelineRun,
  PipelineRunProgress,
  PipelineScript,
  PipelineScriptRun,
  PipelineStep,
  PipelineStepRun,
  ToolParam,
} from '@workbench/shared';
import { Store } from '../store/store.js';
import { NotFoundError, ValidationError } from '../errors.js';
import type { PipelineService } from './pipeline.service.js';
import type { ToolService } from './tool.service.js';
import type { ToolExecutor } from './tool.executor.js';
import type { SettingsService } from './settings.service.js';
import type { ToolExecutionGate } from './tool.gate.js';
import type { PipelineScriptRunner } from '../engine/pipeline.script.runner.js';
import type { OpenService } from './open.service.js';
import type {
  KindDeps,
  PipelineAction,
  PipelineActionContext,
  PipelineStepKindRegistry,
  StepDescribeItem,
} from '../pipeline/kinds/registry.js';
import { applyStepVariant, applyPipelineVariants } from '../engine/step.variant.js';
import { preflightSteps } from '../services/shell.preflight.js';
import { resolveHomePath } from './home.variable.js';
import { validateParamValues } from './param.validator.js';
import { PipelineLogWriter, readScriptLog, scriptLogPath } from './pipeline.log.js';

export interface PipelineRunDeps {
  store: Store;
  pipelines: PipelineService;
  tools: ToolService;
  executor: ToolExecutor;
  runner: PipelineScriptRunner;
  gate: ToolExecutionGate;
  settings: SettingsService;
  kinds: PipelineStepKindRegistry;
  open: OpenService;
  logRoot: string;
  /** 内联代码临时目录 manifest 路径（可选） */
  inlineManifestPath?: string;
}

/** 单步骤执行期间的共享状态（并行失败中止用） */
interface StepCtx {
  aborted: boolean;
  failedScriptId?: string;
}

/** 执行日志条目（供 A14 日志接口） */
export interface PipelineStepLogs {
  scripts: { scriptId: string; label: string; log: string; truncated: boolean }[];
}

/**
 * 流水线异步编排服务。
 *
 * - `start` 同步段：预检 + 参数校验 + 建运行记录 + 启动后台编排，返回 runId。
 * - `orchestrate` 异步段：步骤严格串行，步骤内 serial / parallel；状态落库 + WS 推送；失败终止。
 * - `cancel`：置取消标志 + kill 运行中脚本。
 * - 读取记录时，服务重启前遗留的 running 记录标记 interrupted（不落库）。
 */
export class PipelineRunService extends EventEmitter {
  private readonly cancelledRuns = new Set<string>();
  private readonly runningActions = new Map<string, Set<PipelineAction>>();
  /** 执行期挂起等待（打开方式选择）：key = `${runId}:${scriptId}` */
  private readonly pendingInputs = new Map<
    string,
    {
      resolve: (choice: string | null) => void;
      timer: ReturnType<typeof setTimeout>;
      request: PipelineOpenWithRequest;
    }
  >();
  /** 服务启动时刻：早于此刻开始的 running 记录视为重启遗留 */
  private readonly bootTime = Date.now();

  constructor(private readonly deps: PipelineRunDeps) {
    super();
  }

  // ---------- 同步段 ----------

  async start(pipelineId: string, args?: Record<string, string>): Promise<{ runId: string }> {
    const pipeline = this.deps.pipelines.get(pipelineId);
    return this.startWithDef(pipeline, args);
  }

  /**
   * 按内存定义启动（笔记派生 fork 用：不落库、不要求实体存在）。
   * `opts.runKey` 用作运行记录的 pipelineId（如 `fork:<noteId>:<unitKey>`），缺省用 `pipeline.id`。
   */
  async startWithDef(
    pipeline: PipelineDef,
    args?: Record<string, string>,
    opts: { runKey?: string } = {},
  ): Promise<{ runId: string }> {
    const { tools, settings } = this.deps;
    const runKey = opts.runKey ?? pipeline.id;

    const home = resolveHomePath(settings.get());
    if (!home) throw new ValidationError('sys:homeRequired');
    if (!pipeline.steps || pipeline.steps.length === 0) {
      throw new ValidationError('sys:pipelineNoSteps');
    }

    // 预检 + 参数合并校验（任一失败同步抛错，不建运行记录）
    const workingSteps: PipelineStep[] = [];
    for (const step of pipeline.steps) {
      const handler = this.deps.kinds.get(step.kind || 'script');
      // 非脚本步骤：config 已由保存期 normalize 校验，跳过脚本预检与参数收集
      if (handler.kind !== 'script') {
        workingSteps.push(step);
        continue;
      }
      const scripts: PipelineScript[] = [];
      for (const script of step.scripts ?? []) {
        let params: ToolParam[] = [];
        if (script.source === 'tool') {
          if (!script.toolId) {
            throw new ValidationError(
              `sys:pipelineToolMissing:${JSON.stringify({ p1: script.label })}`,
            );
          }
          let tool;
          try {
            tool = tools.get(script.toolId);
          } catch {
            throw new ValidationError(
              `sys:pipelineToolMissing:${JSON.stringify({ p1: script.label })}`,
            );
          }
          params = tool.command?.params ?? [];
          if (tool.type === 'command' && tool.command) {
            const eff = applyPipelineVariants(tool.command.start);
            const blocked = preflightSteps(eff.steps ?? []);
            if (blocked) throw new ValidationError(blocked);
          }
        } else {
          if (!script.step) throw new ValidationError('sys:stepCommandRequired');
          const blocked = preflightSteps([applyStepVariant(script.step)]);
          if (blocked) throw new ValidationError(blocked);
          params = script.params ?? [];
        }

        // 用户入参按脚本分组 + 步骤级已设值优先合并，再二次校验
        const userForScript = collectUserArgs(args, script.id);
        const merged = { ...userForScript, ...(script.args ?? {}) };
        const validated = validateParamValues(params, merged);
        scripts.push({ ...script, args: validated });
      }
      workingSteps.push({ ...step, scripts });
    }

    const run: PipelineRun = {
      id: uuid(),
      pipelineId: runKey,
      pipelineName: pipeline.name,
      status: 'running',
      currentStepIndex: 0,
      totalSteps: workingSteps.length,
      startedAt: Date.now(),
      steps: workingSteps.map((s, i) => {
        const handler = this.deps.kinds.get(s.kind || 'script');
        const items: StepDescribeItem[] = handler.describe
          ? handler.describe(s)
          : (s.scripts ?? []).map((sc) => ({ scriptId: sc.id, label: sc.label }));
        return {
          stepId: s.id,
          index: i,
          name: s.name,
          kind: s.kind,
          status: 'pending',
          scripts: items.map((it) => ({
            scriptId: it.scriptId,
            label: it.label,
            status: 'pending',
            ...(it.virtual ? { virtual: true } : {}),
          })),
        };
      }),
    };
    this.deps.store.createRun(run);

    // 后台编排（不 await）
    void this.orchestrate(run, { ...pipeline, steps: workingSteps });

    return { runId: run.id };
  }

  // ---------- 异步段 ----------

  private async orchestrate(run: PipelineRun, pipeline: PipelineDef): Promise<void> {
    const steps = pipeline.steps;
    try {
      for (let i = 0; i < steps.length; i++) {
        if (this.isCancelled(run.id)) {
          this.finishCancelled(run, i);
          return;
        }
        const step = steps[i];
        const stepRun = run.steps[i];
        run.currentStepIndex = i;
        stepRun.status = 'running';
        stepRun.startedAt = Date.now();
        this.deps.store.updateRunStep(run.id, stepRun);
        this.emitStep(run, stepRun);

        let actions: PipelineAction[];
        try {
          actions = await this.deps.kinds.get(step.kind).resolve(step, this.kindDeps());
        } catch (err) {
          stepRun.status = 'failed';
          stepRun.endedAt = Date.now();
          stepRun.error = (err as Error).message;
          this.deps.store.updateRunStep(run.id, stepRun);
          this.emitStep(run, stepRun);
          this.finishFailed(run, i);
          return;
        }

        const stepCtx: StepCtx = { aborted: false };
        if (step.mode === 'parallel') {
          await Promise.all(
            actions.map((a, idx) => this.runAction(run, stepRun, a, i, idx, stepCtx, actions)),
          );
        } else {
          for (let idx = 0; idx < actions.length; idx++) {
            if (this.isCancelled(run.id)) break;
            await this.runAction(run, stepRun, actions[idx], i, idx, stepCtx, actions);
            if (stepCtx.aborted) break;
          }
        }

        // 未启动的脚本（串行中断 / 取消）标记 cancelled
        for (const sr of stepRun.scripts) {
          if (sr.status === 'pending') {
            sr.status = 'cancelled';
          }
        }

        if (this.isCancelled(run.id)) {
          stepRun.status = 'cancelled';
          stepRun.endedAt = Date.now();
          this.deps.store.updateRunStep(run.id, stepRun);
          this.emitStep(run, stepRun);
          this.finishCancelled(run, i + 1);
          return;
        }
        if (stepCtx.aborted) {
          stepRun.status = 'failed';
          stepRun.endedAt = Date.now();
          stepRun.error =
            stepRun.scripts.find((s) => s.scriptId === stepCtx.failedScriptId)?.error ??
            'sys:startFailed';
          this.deps.store.updateRunStep(run.id, stepRun);
          this.emitStep(run, stepRun);
          // 步骤级 continue：保留失败状态，继续后续步骤
          if (step.onFail === 'continue') continue;
          this.finishFailed(run, i);
          return;
        }

        stepRun.status = 'succeeded';
        stepRun.endedAt = Date.now();
        this.deps.store.updateRunStep(run.id, stepRun);
        this.emitStep(run, stepRun);
      }

      run.status = 'succeeded';
      run.endedAt = Date.now();
      this.deps.store.updateRun(run);
      this.emitProgress(run);
    } catch (err) {
      run.status = 'failed';
      run.error = (err as Error).message;
      run.endedAt = Date.now();
      this.deps.store.updateRun(run);
      this.emitProgress(run);
    } finally {
      this.clearPendingInputs(run.id);
      this.runningActions.delete(run.id);
      this.cancelledRuns.delete(run.id);
    }
  }

  private async runAction(
    run: PipelineRun,
    stepRun: PipelineStepRun,
    action: PipelineAction,
    stepIndex: number,
    scriptIndex: number,
    stepCtx: StepCtx,
    actions: PipelineAction[],
  ): Promise<void> {
    const scriptRun = stepRun.scripts.find((s) => s.scriptId === action.scriptId);
    if (!scriptRun) return;

    if (this.isCancelled(run.id)) {
      scriptRun.status = 'cancelled';
      this.deps.store.updateRunStep(run.id, stepRun);
      this.emitStep(run, stepRun);
      return;
    }

    scriptRun.status = 'running';
    scriptRun.startedAt = Date.now();
    const logPath = scriptLogPath(this.deps.logRoot, run.id, stepIndex, scriptIndex);
    scriptRun.logPath = logPath;
    this.deps.store.updateRunStep(run.id, stepRun);
    this.emitStep(run, stepRun);

    const writer = new PipelineLogWriter(logPath);
    const ctx: PipelineActionContext = {
      runId: run.id,
      stepIndex,
      scriptIndex,
      logPath,
      onLog: (line) => {
        writer.append(line);
        this.emitLog(run, stepRun.stepId, action.scriptId, line);
      },
      signal: { cancelled: this.isCancelled(run.id) },
    };

    const gated = !action.selfGated;
    if (gated) await this.deps.gate.acquire();
    this.registerAction(run.id, action);
    try {
      let result = await action.run(ctx);
      // 执行期需要用户输入（打开方式）：挂起等待，收到选择后恢复执行
      while (result.needsInput && action.onInput && !this.isCancelled(run.id)) {
        const need = result.needsInput;
        scriptRun.status = 'awaitingInput';
        this.deps.store.updateRunStep(run.id, stepRun);
        this.emitStep(run, stepRun);
        const choice = await this.waitForInput(
          run.id,
          stepRun.stepId,
          action.scriptId,
          need.options,
        );
        if (choice === null) {
          result = { ok: false, error: 'sys:openWithTimeout' };
          break;
        }
        scriptRun.status = 'running';
        this.deps.store.updateRunStep(run.id, stepRun);
        this.emitStep(run, stepRun);
        result = await action.onInput(choice, ctx);
      }
      if (this.isCancelled(run.id)) {
        scriptRun.status = 'cancelled';
      } else if (!result.ok && stepCtx.aborted && action.scriptId !== stepCtx.failedScriptId) {
        // 同步骤其他脚本因失败被中止 → 记为 cancelled（不覆盖已成功者）
        scriptRun.status = 'cancelled';
      } else {
        scriptRun.status = result.ok ? 'succeeded' : 'failed';
        scriptRun.exitCode = result.exitCode ?? undefined;
        scriptRun.error = result.error ?? (result.needsInput ? 'sys:noOpenWith' : undefined);
      }
    } catch (err) {
      scriptRun.status = stepCtx.aborted ? 'cancelled' : 'failed';
      scriptRun.error = (err as Error).message;
    } finally {
      if (gated) this.deps.gate.release();
      writer.close();
      this.unregisterAction(run.id, action);
    }
    scriptRun.endedAt = Date.now();
    this.deps.store.updateRunStep(run.id, stepRun);
    this.emitStep(run, stepRun);

    // 失败即终止：kill 同步骤其余运行中脚本（D10/D15）
    if (scriptRun.status === 'failed' && !stepCtx.aborted) {
      stepCtx.aborted = true;
      stepCtx.failedScriptId = action.scriptId;
      this.killSiblings(action.scriptId, actions);
    }
  }

  // ---------- 取消 ----------

  cancel(runId: string): { cancelled: boolean } {
    const run = this.deps.store.getRun(runId);
    if (!run) throw new NotFoundError('sys:pipelineRunNotFound');
    if (run.status !== 'running') return { cancelled: false };
    this.cancelledRuns.add(runId);
    // 挂起中的等待一并结束，避免悬挂
    this.clearPendingInputs(runId);
    const actions = this.runningActions.get(runId);
    if (actions) {
      for (const a of actions) {
        try {
          a.kill?.();
        } catch {
          /* 忽略 */
        }
      }
    }
    return { cancelled: true };
  }

  /** 提交执行期打开方式选择，恢复挂起的动作 */
  provideInput(runId: string, scriptId: string, choice: string): { accepted: boolean } {
    const key = `${runId}:${scriptId}`;
    const entry = this.pendingInputs.get(key);
    if (!entry) return { accepted: false };
    clearTimeout(entry.timer);
    this.pendingInputs.delete(key);
    entry.resolve(choice);
    return { accepted: true };
  }

  // ---------- 读取 ----------

  listRuns(pipelineId: string, limit = 50): PipelineRun[] {
    return this.deps.store.listRuns(pipelineId, limit).map((r) => this.markInterrupted(r));
  }

  getRun(runId: string): PipelineRun {
    const run = this.deps.store.getRun(runId);
    if (!run) throw new NotFoundError('sys:pipelineRunNotFound');
    return this.markInterrupted(run);
  }

  getStepLogs(runId: string, stepId: string): PipelineStepLogs {
    const run = this.getRun(runId);
    const step = run.steps.find((s) => s.stepId === stepId);
    if (!step) throw new NotFoundError('sys:pipelineRunNotFound');
    return {
      scripts: step.scripts.map((s) => {
        const read = s.logPath ? readScriptLog(s.logPath) : { log: '', truncated: true };
        return { scriptId: s.scriptId, label: s.label, log: read.log, truncated: read.truncated };
      }),
    };
  }

  // ---------- 内部 ----------

  private kindDeps(): KindDeps {
    return {
      settings: this.deps.settings,
      tools: this.deps.tools,
      executor: this.deps.executor,
      runner: this.deps.runner,
      open: this.deps.open,
      inlineManifestPath: this.deps.inlineManifestPath,
    };
  }

  private isCancelled(runId: string): boolean {
    return this.cancelledRuns.has(runId);
  }

  /** 挂起等待用户选择打开方式：返回 null 表示超时或取消 */
  private waitForInput(
    runId: string,
    stepId: string,
    scriptId: string,
    options: { label: string; command: string }[],
  ): Promise<string | null> {
    return new Promise((resolve) => {
      const key = `${runId}:${scriptId}`;
      const request: PipelineOpenWithRequest = { runId, stepId, scriptId, options };
      const timer = setTimeout(() => {
        this.pendingInputs.delete(key);
        resolve(null);
      }, 60_000);
      this.pendingInputs.set(key, { resolve, timer, request });
      this.emit('openWithRequired', request);
    });
  }

  /** 查询某次运行当前挂起的输入请求（页面重连后补拉） */
  getPendingInput(runId: string): PipelineOpenWithRequest | null {
    for (const entry of this.pendingInputs.values()) {
      if (entry.request.runId === runId) return entry.request;
    }
    return null;
  }

  /** 结束某次运行的所有挂起等待（取消 / 收尾） */
  private clearPendingInputs(runId: string): void {
    const prefix = `${runId}:`;
    for (const [key, entry] of [...this.pendingInputs]) {
      if (!key.startsWith(prefix)) continue;
      clearTimeout(entry.timer);
      this.pendingInputs.delete(key);
      entry.resolve(null);
    }
  }

  private registerAction(runId: string, action: PipelineAction): void {
    let set = this.runningActions.get(runId);
    if (!set) {
      set = new Set();
      this.runningActions.set(runId, set);
    }
    set.add(action);
  }

  private unregisterAction(runId: string, action: PipelineAction): void {
    this.runningActions.get(runId)?.delete(action);
  }

  private killSiblings(failedScriptId: string, actions: PipelineAction[]): void {
    for (const a of actions) {
      if (a.scriptId === failedScriptId) continue;
      try {
        a.kill?.();
      } catch {
        /* 忽略 */
      }
    }
  }

  private markInterrupted(run: PipelineRun): PipelineRun {
    if (run.status === 'running' && run.startedAt < this.bootTime) {
      return { ...run, interrupted: true };
    }
    return run;
  }

  private finishFailed(run: PipelineRun, failedStepIndex: number): void {
    for (let j = failedStepIndex + 1; j < run.steps.length; j++) {
      const sr = run.steps[j];
      sr.status = 'cancelled';
      for (const sc of sr.scripts) {
        if (sc.status === 'pending' || sc.status === 'running') sc.status = 'cancelled';
      }
      this.deps.store.updateRunStep(run.id, sr);
    }
    run.status = 'failed';
    run.error = run.steps[failedStepIndex]?.error;
    run.endedAt = Date.now();
    this.deps.store.updateRun(run);
    this.emitProgress(run);
  }

  private finishCancelled(run: PipelineRun, fromStepIndex: number): void {
    for (let j = fromStepIndex; j < run.steps.length; j++) {
      const sr = run.steps[j];
      sr.status = 'cancelled';
      for (const sc of sr.scripts) {
        if (sc.status === 'pending' || sc.status === 'running') sc.status = 'cancelled';
      }
      this.deps.store.updateRunStep(run.id, sr);
    }
    run.status = 'cancelled';
    run.endedAt = Date.now();
    this.deps.store.updateRun(run);
    this.emitProgress(run);
  }

  private emitProgress(run: PipelineRun): void {
    const payload: PipelineRunProgress = {
      runId: run.id,
      pipelineId: run.pipelineId,
      status: run.status,
      currentStepIndex: run.currentStepIndex,
      totalSteps: run.totalSteps,
    };
    this.emit('progress', payload);
  }

  private emitStep(run: PipelineRun, step: PipelineStepRun): void {
    const payload: PipelineRunProgress = {
      runId: run.id,
      pipelineId: run.pipelineId,
      status: run.status,
      currentStepIndex: run.currentStepIndex,
      totalSteps: run.totalSteps,
      step,
    };
    this.emit('progress', payload);
  }

  private emitLog(run: PipelineRun, stepId: string, scriptId: string, line: string): void {
    const payload: PipelineRunProgress = {
      runId: run.id,
      pipelineId: run.pipelineId,
      status: run.status,
      currentStepIndex: run.currentStepIndex,
      totalSteps: run.totalSteps,
      log: { stepId, scriptId, line },
    };
    this.emit('progress', payload);
  }
}

/** 从 `${scriptId}.${paramName}` 键中提取某脚本的用户入参 */
function collectUserArgs(
  args: Record<string, string> | undefined,
  scriptId: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!args) return out;
  const prefix = `${scriptId}.`;
  for (const [key, value] of Object.entries(args)) {
    if (key.startsWith(prefix)) out[key.slice(prefix.length)] = value;
  }
  return out;
}
