import { EventEmitter } from 'node:events';
import { v4 as uuid } from 'uuid';
import {
  currentExecPlatform,
  parseNoteExecUnits,
  pipelineFromSnapshot,
  secretSafeParams,
  toolFromSnapshot,
  type ExecLanguage,
  type NoteExecArgs,
  type NoteExecConfig,
  type NoteExecEvent,
  type NoteExecRequiredParam,
  type NoteExecRunDetail,
  type NoteExecRunSummary,
  type NoteExecSession,
  type NoteExecStartInput,
  type NoteExecUnit,
  type NoteExecUnitState,
  type PipelineDef,
  type PipelineRunProgress,
  type PipelineSnapshot,
  type Step,
  type Tool,
  type ToolParam,
  type ToolSnapshot,
} from '@workbench/shared';
import type { Store } from '../store/store.js';
import { AppError, NotFoundError, ValidationError } from '../errors.js';
import type { NoteService } from './note.service.js';
import type { NoteKernelService } from './note.kernel.service.js';
import type { SettingsService } from './settings.service.js';
import type { PipelineScriptRunner } from '../engine/pipeline.script.runner.js';
import type { PipelineService } from './pipeline.service.js';
import type { PipelineRunService } from './pipeline.run.service.js';
import type { ToolService } from './tool.service.js';
import type { ToolExecutor } from './tool.executor.js';
import type { ToolRunRegistry } from './tool.run.registry.js';
import { resolveNoteExecRuntime } from './note.exec.runtime.js';
import { applyPipelineVariants } from '../engine/step.variant.js';

/** 执行默认配置（来自 AppConfig.noteExec，禁止在服务内另写魔法数字） */
export interface NoteExecRuntimeConfig {
  kernelIdleMs: number;
  kernelMax: number;
  codeTimeoutMs: number;
  shellTimeoutMs: number;
  /** 常驻（daemon / 前台）工具启动观察窗：窗口内持续存活才算启动成功 */
  toolStartGraceMs: number;
  outputLimitBytes: number;
  defaultOnFail: 'abort' | 'continue';
  logRetentionDays: number;
  /** 派生（fork）本地副本规模闸（只提示不拦截） */
  forkSizeLimitBytes: number;
  forkSizeLimitSteps: number;
}

export interface NoteExecDeps {
  store: Store;
  notes: NoteService;
  kernel: NoteKernelService;
  runner: PipelineScriptRunner;
  pipelines: PipelineService;
  pipelineRuns: PipelineRunService;
  tools: ToolService;
  executor: ToolExecutor;
  toolRuns: ToolRunRegistry;
  settings: SettingsService;
  config: NoteExecRuntimeConfig;
}

interface InternalSession {
  id: string;
  noteId: string;
  noteName: string;
  mode: 'all' | 'single';
  status: 'running' | 'done' | 'failed' | 'cancelled';
  onFail: 'abort' | 'continue';
  platform: NoteExecSession['platform'];
  startedAt: number;
  endedAt?: number;
  units: NoteExecUnitState[];
  error?: string;
  cancelled: boolean;
  cancelSignal: { cancelled: boolean };
  config?: NoteExecConfig;
  args?: NoteExecArgs;
  currentKill?: () => void;
  currentPipelineRunId?: string;
}

interface UnitOutcome {
  ok: boolean;
  exitCode?: number | null;
  error?: string;
  skipped?: boolean;
}

/** 工具运行状态轮询间隔 */
const TOOL_POLL_MS = 400;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    // 不 unref：轮询等待期间必须保持事件循环存活，否则会提前退出
    setTimeout(resolve, ms);
  });
}

/** 按 UTF-8 字节数截断（不切断多字节字符） */
function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let bytes = 0;
  let out = '';
  for (const char of text) {
    const size = Buffer.byteLength(char, 'utf8');
    if (bytes + size > maxBytes) break;
    bytes += size;
    out += char;
  }
  return out;
}

/**
 * 可执行笔记编排服务（design §7.2）：
 * - `start` 同步校验后建内存会话并后台串行执行；
 * - 进度经 EventEmitter → `/ws` 的 `note.exec` 推送；
 * - 单元/会话结束写 `note_exec_*` 两表（失败仅告警，不阻断执行）。
 */
export class NoteExecService extends EventEmitter {
  private readonly sessions = new Map<string, InternalSession>();

  constructor(private readonly deps: NoteExecDeps) {
    super();
  }

  // ---------- 对外接口 ----------

  async start(noteId: string, opts: NoteExecStartInput = {}): Promise<{ sessionId: string }> {
    const { note, config } = this.deps.notes.getExecTarget(noteId);
    if (!note.executable) throw new ValidationError('sys:noteExecNotExecutable');

    const platform = currentExecPlatform();
    const parsed = parseNoteExecUnits(note.body, platform);

    let units: NoteExecUnit[];
    if (opts.unitId) {
      const hit = parsed.selected.find((u) => u.id === opts.unitId);
      if (!hit) {
        const skipped = parsed.skipped.find((s) => s.id === opts.unitId);
        throw new ValidationError(
          skipped?.reason === 'platform-missing'
            ? 'sys:noteExecPlatformMissing'
            : 'sys:noteExecInvalid',
        );
      }
      units = [hit];
    } else if (opts.unitIds) {
      // 未知或非当前平台的 id 静默忽略，保持正文顺序
      const wanted = new Set(opts.unitIds);
      units = parsed.selected.filter((u) => wanted.has(u.id));
    } else {
      units = parsed.selected;
    }
    if (units.length === 0) throw new ValidationError('sys:noteExecNoUnits');

    if ([...this.sessions.values()].some((s) => s.noteId === noteId && s.status === 'running')) {
      throw new ValidationError('sys:noteExecBusy');
    }

    const onFail =
      opts.onFail === 'abort' || opts.onFail === 'continue'
        ? opts.onFail
        : this.deps.config.defaultOnFail;

    const session: InternalSession = {
      id: uuid(),
      noteId,
      noteName: note.name,
      mode: opts.unitId ? 'single' : 'all',
      status: 'running',
      onFail,
      platform,
      startedAt: Date.now(),
      units: units.map((unit) => ({
        unitId: unit.id,
        kind: unit.kind,
        label: unit.label ?? unit.entityName ?? unit.language ?? unit.id,
        language: unit.language,
        entityId: unit.entityId,
        status: 'pending',
        output: '',
        exitCode: null,
      })),
      cancelled: false,
      cancelSignal: { cancelled: false },
      config,
      args: opts.args,
    };

    // 先落会话行：note_exec_unit_runs.run_id 外键依赖它先存在，
    // 否则单元日志会因外键约束失败被静默丢弃（历史里看不到任何单元）。
    try {
      this.deps.store.createExecRun({
        id: session.id,
        noteId: session.noteId,
        noteName: session.noteName,
        mode: session.mode,
        status: session.status,
        onFail: session.onFail,
        platform: session.platform,
        startedAt: session.startedAt,
      });
    } catch (err) {
      console.warn('[note.exec] 会话日志写入失败（不影响执行）:', (err as Error).message);
    }

    this.sessions.set(session.id, session);
    void this.orchestrate(session, units);
    return { sessionId: session.id };
  }

  cancel(noteId: string, sessionId: string): { ok: boolean } {
    const session = this.sessions.get(sessionId);
    if (!session || session.noteId !== noteId) {
      if (this.deps.store.getExecRun(noteId, sessionId)) return { ok: false };
      throw new NotFoundError('sys:noteExecSessionNotFound');
    }
    if (session.status !== 'running') return { ok: false };
    session.cancelled = true;
    session.cancelSignal.cancelled = true;
    session.currentKill?.();
    if (session.currentPipelineRunId) this.deps.pipelineRuns.cancel(session.currentPipelineRunId);
    this.deps.kernel.dispose(noteId);
    return { ok: true };
  }

  snapshot(noteId: string, sessionId: string): NoteExecSession {
    const session = this.sessions.get(sessionId);
    if (session && session.noteId === noteId) return this.toPublic(session);

    const detail = this.deps.store.getExecRun(noteId, sessionId);
    if (!detail) throw new NotFoundError('sys:noteExecSessionNotFound');
    return {
      id: detail.id,
      noteId: detail.noteId,
      noteName: detail.noteName,
      mode: detail.mode,
      status: detail.status,
      onFail: detail.onFail,
      platform: detail.platform,
      startedAt: detail.startedAt,
      endedAt: detail.endedAt,
      units: detail.units.map((u) => ({
        unitId: u.unitId,
        kind: u.kind,
        label: u.label,
        language: u.language,
        entityId: u.entityId,
        status: u.status,
        output: u.output,
        truncated: u.truncated,
        exitCode: u.exitCode ?? null,
        error: u.error,
        startedAt: u.startedAt,
        endedAt: u.endedAt,
      })),
      error: detail.error,
    };
  }

  listRuns(noteId: string, limit = 20): NoteExecRunSummary[] {
    if (!this.deps.store.getNote(noteId)) throw new NotFoundError('sys:noteNotFound');
    const capped = Math.min(Math.max(1, Math.floor(limit) || 20), 100);
    return this.deps.store.listExecRuns(noteId, capped);
  }

  getRun(noteId: string, runId: string): NoteExecRunDetail {
    if (!this.deps.store.getNote(noteId)) throw new NotFoundError('sys:noteNotFound');
    const detail = this.deps.store.getExecRun(noteId, runId);
    if (!detail) throw new NotFoundError('sys:noteExecSessionNotFound');
    return detail;
  }

  /**
   * 执行前需用户填写的参数（按单元归组）：
   * - 工具：`command.params` 中 `mode='user'` 的参数，key=参数名；
   * - 流水线：各脚本未设值的用户参数，key=`${scriptId}.${paramName}`。
   * 实体已不存在 / 非可执行笔记返回空列表（执行时另有实体缺失提示）。
   */
  requiredParams(noteId: string, unitIds?: string[]): NoteExecRequiredParam[] {
    const { note } = this.deps.notes.getExecTarget(noteId);
    if (!note.executable) return [];

    const parsed = parseNoteExecUnits(note.body, currentExecPlatform());
    const result: NoteExecRequiredParam[] = [];
    // 提供非空 unitIds 时仅遍历选中单元（未知 id 静默忽略）；缺省/空数组不过滤
    const wanted = unitIds && unitIds.length > 0 ? new Set(unitIds) : null;
    const units = wanted ? parsed.selected.filter((u) => wanted.has(u.id)) : parsed.selected;

    for (const unit of units) {
      const entityId = unit.entityId;

      if (unit.kind === 'tool') {
        let tool;
        if (unit.local?.kind === 'tool' && unit.local.tool) {
          // 派生快照：参数从快照计算（读取时再脱敏一次，与执行路径同口径）
          const snap = unit.local.tool;
          const safe = snap.command?.params
            ? { ...snap, command: { ...snap.command, params: secretSafeParams(snap.command.params) } }
            : snap;
          tool = toolFromSnapshot(safe, { id: this.forkEntityId(unit) });
        } else {
          if (!entityId) continue;
          try {
            tool = this.deps.tools.get(entityId);
          } catch {
            continue;
          }
        }
        const unitLabel = unit.label ?? unit.entityName ?? tool.name;
        for (const param of tool.command?.params ?? []) {
          if (param.mode !== 'user') continue;
          // 派生 secret 参数：回源成功时不计入（执行前不弹窗）；取不到才降级收集
          if (param.secretRef && this.secretValueOf(unit, 'tool', param.name) !== undefined) continue;
          result.push({
            key: param.name,
            unitId: unit.id,
            kind: 'tool',
            entityId: unit.origin ?? entityId ?? '',
            unitLabel,
            param,
          });
        }
      } else if (unit.kind === 'pipeline') {
        if (unit.local?.kind === 'pipeline' && unit.local.pipeline) {
          const snap = unit.local.pipeline;
          const safe = {
            ...snap,
            steps: (snap.steps ?? []).map((step) => ({
              ...step,
              scripts: (step.scripts ?? []).map((script) =>
                script.params?.length
                  ? { ...script, params: secretSafeParams(script.params) }
                  : script,
              ),
            })),
          };
          const def = pipelineFromSnapshot(safe, { id: this.forkEntityId(unit) });
          const unitLabel = unit.label ?? unit.entityName ?? def.name;
          const originEntityId = unit.origin ?? entityId ?? '';
          for (const rp of this.deps.pipelines.requiredParamsOfDef(def)) {
            if (
              rp.param.secretRef &&
              this.secretValueOf(unit, 'pipeline', rp.param.name, rp.scriptId) !== undefined
            ) {
              continue;
            }
            result.push({
              key: rp.key,
              unitId: unit.id,
              kind: 'pipeline',
              entityId: originEntityId,
              unitLabel,
              param: rp.param,
            });
          }
          continue;
        }
        if (!entityId) continue;
        let required;
        try {
          required = this.deps.pipelines.requiredParams(entityId);
        } catch {
          continue;
        }
        const unitLabel = unit.label ?? unit.entityName ?? entityId;
        for (const rp of required) {
          result.push({
            key: rp.key,
            unitId: unit.id,
            kind: 'pipeline',
            entityId,
            unitLabel,
            param: rp.param,
          });
        }
      }
    }

    return result;
  }

  /** 派生（fork）规模闸阈值（前端保存前提示用；只提示不拦截） */
  forkLimits(): { bytes: number; steps: number } {
    return {
      bytes: this.deps.config.forkSizeLimitBytes,
      steps: this.deps.config.forkSizeLimitSteps,
    };
  }

  /** 当前平台可执行的单元清单（整篇执行前供用户勾选） */
  listUnits(noteId: string): NoteExecUnit[] {
    const { note } = this.deps.notes.getExecTarget(noteId);
    return parseNoteExecUnits(note.body, currentExecPlatform()).selected;
  }

  cleanupExpired(): number {
    const before = Date.now() - this.deps.config.logRetentionDays * 24 * 60 * 60 * 1000;
    try {
      return this.deps.store.deleteExpiredExecRuns(before);
    } catch (err) {
      console.warn('[note.exec] 过期执行记录清理失败:', (err as Error).message);
      return 0;
    }
  }

  /** 笔记删除：终止运行中会话并回收该笔记全部内核 */
  disposeNote(noteId: string): void {
    for (const session of this.sessions.values()) {
      if (session.noteId !== noteId || session.status !== 'running') continue;
      session.cancelled = true;
      session.cancelSignal.cancelled = true;
      session.currentKill?.();
      if (session.currentPipelineRunId) this.deps.pipelineRuns.cancel(session.currentPipelineRunId);
    }
    this.deps.kernel.dispose(noteId);
  }

  // ---------- 编排 ----------

  private async orchestrate(session: InternalSession, units: NoteExecUnit[]): Promise<void> {
    const total = units.length;
    for (let index = 0; index < total; index += 1) {
      const unit = units[index];
      const state = session.units.find((u) => u.unitId === unit.id);
      if (!state) continue;

      if (session.cancelled) {
        state.status = 'cancelled';
        state.error = 'sys:noteExecCancelled';
        continue;
      }

      state.status = 'running';
      state.startedAt = Date.now();
      this.emitProgress({
        type: 'unit.start',
        sessionId: session.id,
        noteId: session.noteId,
        unitId: unit.id,
        index,
        total,
      });

      let outcome: UnitOutcome;
      try {
        outcome = await this.runUnit(session, unit, state);
      } catch (err) {
        outcome = { ok: false, error: this.errorText(err) };
      }

      state.endedAt = Date.now();
      if (session.cancelled) {
        state.status = 'cancelled';
        state.error = 'sys:noteExecCancelled';
      } else if (outcome.skipped) {
        state.status = 'skipped';
        // 跳过原因（平台缺失 / 实体不存在 / 需要用户参数）需回传，前端据此提示
        if (outcome.error) state.error = outcome.error;
      } else {
        state.status = outcome.ok ? 'done' : 'failed';
        state.exitCode = outcome.exitCode ?? null;
        if (!outcome.ok && outcome.error) state.error = outcome.error;
      }

      // 会话级错误取首个失败单元的原因，供历史记录直接展示
      if (state.status === 'failed' && !session.error) {
        session.error = state.error ?? 'sys:noteExecFailed';
      }

      this.persistUnit(session, state);
      this.emitProgress({
        type: 'unit.end',
        sessionId: session.id,
        noteId: session.noteId,
        unitId: unit.id,
        status:
          state.status === 'done' || state.status === 'failed' || state.status === 'skipped' || state.status === 'cancelled'
            ? state.status
            : 'failed',
        exitCode: state.exitCode,
        error: state.error,
      });

      if (state.status === 'failed' && session.onFail === 'abort') {
        for (let rest = index + 1; rest < total; rest += 1) {
          const remaining = session.units.find((u) => u.unitId === units[rest].id);
          if (remaining && remaining.status === 'pending') {
            remaining.status = 'skipped';
            remaining.error = 'sys:noteExecAborted';
          }
        }
        break;
      }
    }

    const failed = session.units.some((u) => u.status === 'failed');
    const finalStatus: 'done' | 'failed' | 'cancelled' = session.cancelled
      ? 'cancelled'
      : failed
        ? 'failed'
        : 'done';
    session.status = finalStatus;
    session.endedAt = Date.now();
    this.updateSession(session);
    this.emitProgress({
      type: 'session.end',
      sessionId: session.id,
      noteId: session.noteId,
      status: finalStatus,
    });
    this.sessions.delete(session.id);
  }

  private async runUnit(
    session: InternalSession,
    unit: NoteExecUnit,
    state: NoteExecUnitState,
  ): Promise<UnitOutcome> {
    if (unit.kind === 'code') {
      const language: ExecLanguage = unit.language ?? 'shell';
      if (language === 'shell') return this.runShellUnit(session, unit, state);
      return this.runKernelUnit(session, unit, state, language);
    }
    if (unit.kind === 'tool') return this.runToolUnit(session, unit, state);
    return this.runPipelineUnit(session, unit, state);
  }

  private async runShellUnit(
    session: InternalSession,
    unit: NoteExecUnit,
    state: NoteExecUnitState,
  ): Promise<UnitOutcome> {
    const config = session.config;
    const runtime = await resolveNoteExecRuntime('shell', config, this.deps.settings.get());
    const step: Step = {
      name: unit.label ?? 'shell',
      type: 'inline',
      command: unit.code ?? '',
      shell: process.platform === 'win32' ? 'powershell' : 'bash',
      timeout: 0,
      display: 'background',
      onFail: 'abort',
      cwd: config?.cwd,
    };
    const timeoutMs = this.timeoutFor(config, this.deps.config.shellTimeoutMs);
    const result = await this.deps.runner.run({
      step,
      runtime,
      cwd: config?.cwd,
      programArgs: config?.programArgs,
      env: config?.env,
      timeoutMs,
      signal: session.cancelSignal,
      onLog: (chunk) => this.appendOutput(session, state, chunk),
      onSpawn: (handle) => {
        session.currentKill = handle.kill;
      },
    });
    session.currentKill = undefined;
    return { ok: result.ok, exitCode: result.exitCode, error: result.error };
  }

  private async runKernelUnit(
    session: InternalSession,
    unit: NoteExecUnit,
    state: NoteExecUnitState,
    language: ExecLanguage,
  ): Promise<UnitOutcome> {
    const config = session.config;
    const runtime = await resolveNoteExecRuntime(language, config, this.deps.settings.get());
    const timeoutMs = this.timeoutFor(config, this.deps.config.codeTimeoutMs);
    const result = await this.deps.kernel.run(session.noteId, language, unit.code ?? '', {
      timeoutMs,
      runtime,
      env: config?.env,
      cwd: config?.cwd,
      programArgs: config?.programArgs,
      javaHome: config?.javaHome,
      signal: session.cancelSignal,
      onLog: (chunk) => this.appendOutput(session, state, chunk),
    });
    return { ok: result.ok, exitCode: result.exitCode, error: result.error };
  }

  private async runToolUnit(
    session: InternalSession,
    unit: NoteExecUnit,
    state: NoteExecUnitState,
  ): Promise<UnitOutcome> {
    if (unit.local?.kind === 'tool' && unit.local.tool) {
      return this.runLocalToolUnit(session, unit, state, unit.local.tool);
    }
    const toolId = unit.entityId;
    if (!toolId) return { ok: false, skipped: true, error: 'sys:noteExecInvalid' };

    let tool;
    try {
      tool = this.deps.tools.get(toolId);
    } catch (err) {
      if (err instanceof NotFoundError) return { ok: false, skipped: true, error: 'sys:noteExecEntityMissing' };
      throw err;
    }

    // 必填用户参数缺失：跳过并提示，而不是让执行器抛校验错误
    const unitArgs = this.argsForUnit(session, unit);
    if (this.missingRequirement(tool.command?.params, unitArgs)) {
      this.appendOutput(session, state, 'sys:noteExecParamsRequired\n');
      return { ok: false, skipped: true, error: 'sys:noteExecParamsRequired' };
    }
    return this.executeToolAndWait(session, unit, state, tool, unitArgs);
  }

  /** 参数缺必填值判定：普通必填同上；secretRef（降级为执行前收集）缺值一律算缺失，禁止静默空值 */
  private missingRequirement(params: ToolParam[] | undefined, args: Record<string, string>): boolean {
    return (params ?? []).some((p) => {
      if (p.mode !== 'user') return false;
      const filled = Boolean(String(args[p.name] ?? '').trim());
      if (p.secretRef) return !filled;
      return p.required && p.type !== 'boolean' && !filled;
    });
  }

  /** fork 实体内存 id（运行记录/日志用；不落库） */
  private forkEntityId(unit: NoteExecUnit): string {
    return `fork:${unit.unitKey ?? unit.id}`;
  }

  /**
   * 派生（fork）工具单元：快照 → 内存 Tool（不请求实体）。
   * 读取时再做一次 secret 脱敏（幂等），随后 secret 参数按来源工具回填；取不到保持 user 降级收集。
   */
  private async runLocalToolUnit(
    session: InternalSession,
    unit: NoteExecUnit,
    state: NoteExecUnitState,
    snapshot: ToolSnapshot,
  ): Promise<UnitOutcome> {
    const safe: ToolSnapshot = snapshot.command?.params
      ? { ...snapshot, command: { ...snapshot.command, params: secretSafeParams(snapshot.command.params) } }
      : snapshot;
    const tool = this.resolveToolSecretRefs(toolFromSnapshot(safe, { id: this.forkEntityId(unit) }), unit);
    if (tool.type !== 'command' || !tool.command) {
      return { ok: false, error: 'sys:noteExecInvalid' };
    }
    const unitArgs = this.argsForUnit(session, unit);
    if (this.missingRequirement(tool.command.params, unitArgs)) {
      this.appendOutput(session, state, 'sys:noteExecParamsRequired\n');
      return { ok: false, skipped: true, error: 'sys:noteExecParamsRequired' };
    }
    return this.executeToolAndWait(session, unit, state, tool, unitArgs);
  }

  /** secret 回源（工具）：secretRef 参数从来源工具读取 fixed 值并回填为 fixed；只在内存，不写回正文 */
  private resolveToolSecretRefs(tool: Tool, unit: NoteExecUnit): Tool {
    const params = tool.command?.params;
    if (!params?.some((p) => p.secretRef)) return tool;
    const nextParams = params.map((param) => {
      if (!param.secretRef) return param;
      const value = this.secretValueOf(unit, 'tool', param.name);
      if (value === undefined) return param;
      const { secretRef: _secretRef, ...rest } = param;
      return { ...rest, mode: 'fixed' as const, value };
    });
    return { ...tool, command: { ...tool.command!, params: nextParams } };
  }

  /**
   * 读取来源实体里某个 secret 参数的固定值（回源用）；取不到返回 undefined（触发降级）。
   * 参数名匹配：工具按参数名；流水线按 scriptId（快照保留 script.id）+ 参数名。
   */
  private secretValueOf(
    unit: NoteExecUnit,
    kind: 'tool' | 'pipeline',
    paramName: string,
    scriptId?: string,
  ): string | undefined {
    const originId = unit.origin || unit.entityId;
    if (!originId) return undefined;
    if (kind === 'tool') {
      try {
        const param = this.deps.tools.get(originId).command?.params?.find((p) => p.name === paramName);
        return param?.mode === 'fixed' && param.value ? param.value : undefined;
      } catch {
        return undefined;
      }
    }
    try {
      const pipeline = this.deps.pipelines.get(originId);
      const script = (pipeline.steps ?? [])
        .flatMap((step) => step.scripts ?? [])
        .find((s) => s.id === scriptId);
      const param = script?.params?.find((p) => p.name === paramName);
      return param?.mode === 'fixed' && param.value ? param.value : undefined;
    } catch {
      return undefined;
    }
  }

  private async executeToolAndWait(
    session: InternalSession,
    unit: NoteExecUnit,
    state: NoteExecUnitState,
    tool: Tool,
    unitArgs: Record<string, string>,
  ): Promise<UnitOutcome> {
    const result = await this.deps.executor.execute(tool, { args: unitArgs });
    if (!result.ok) {
      this.appendOutput(session, state, result.message);
      return { ok: false, error: result.message };
    }
    if (!result.runId) {
      this.appendOutput(session, state, result.message);
      return { ok: true };
    }

    // 真实监控工具运行状态，而不是「execute 返回 ok 就算完成」：
    // - once 步骤：等待进程真正退出，按退出码如实判定；
    // - 常驻步骤（daemon / 前台）：在启动观察窗内持续存活才算启动成功，
    //   窗口内退出非零（如 `multica daemon start` 已运行时退出 1）如实判失败。
    const waitsForExit = this.toolWaitsForExit(tool);
    const timeoutMs = this.timeoutFor(session.config, this.deps.config.shellTimeoutMs);
    const graceMs = Math.min(this.deps.config.toolStartGraceMs, timeoutMs);
    const budgetMs = waitsForExit ? timeoutMs : graceMs;
    const startedAt = Date.now();
    for (;;) {
      if (session.cancelled) return { ok: false, error: 'sys:noteExecCancelled' };
      const record = this.deps.toolRuns.get(result.runId);
      if (record && record.status !== 'running') {
        if (record.outputTail) this.appendOutput(session, state, record.outputTail);
        if (record.status === 'succeeded') return { ok: true, exitCode: record.exitCode ?? 0 };
        return {
          ok: false,
          exitCode: record.exitCode ?? null,
          error: record.error ?? 'sys:noteExecFailed',
        };
      }
      const elapsed = Date.now() - startedAt;
      if (elapsed >= budgetMs) {
        if (waitsForExit) return { ok: false, error: 'sys:noteExecTimeout' };
        // 常驻进程已稳定运行超过观察窗：启动成功。工具自身仍继续跟踪真实状态。
        if (record?.outputTail) this.appendOutput(session, state, record.outputTail);
        return { ok: true };
      }
      await delay(Math.min(TOOL_POLL_MS, budgetMs - elapsed));
    }
  }

  /** 工具首步是否等待真实退出（once 且非前台）；否则视为常驻（daemon / 前台） */
  private toolWaitsForExit(tool: Tool): boolean {
    const steps = applyPipelineVariants(tool.command?.start ?? { steps: [] }).steps ?? [];
    const first = steps[0];
    if (!first) return true;
    const lifecycle = first.lifecycle ?? 'daemon';
    return lifecycle === 'once' && first.display !== 'foreground';
  }

  /**
   * 单元执行参数：统一参数按参数名匹配，分表参数按单元精确覆盖（优先级最高）。
   * - 工具：键为参数名；
   * - 流水线：键为 `${scriptId}.${paramName}`，统一参数会展开到该流水线所有脚本。
   */
  private argsForUnit(session: InternalSession, unit: NoteExecUnit): Record<string, string> {
    const merged: Record<string, string> = {};
    const unified = session.args?.unified;
    if (unified) {
      if (unit.kind === 'tool') {
        Object.assign(merged, unified);
      } else if (unit.kind === 'pipeline') {
        for (const scriptId of this.pipelineScriptIdsOf(unit)) {
          for (const [name, value] of Object.entries(unified)) {
            merged[`${scriptId}.${name}`] = value;
          }
        }
      }
    }
    const perUnit = session.args?.perUnit?.[unit.id];
    if (perUnit) Object.assign(merged, perUnit);
    return merged;
  }

  /** 流水线全部脚本 id（统一参数按参数名展开时需要）；fork 单元从快照取 */
  private pipelineScriptIdsOf(unit: NoteExecUnit): string[] {
    if (unit.local?.kind === 'pipeline' && unit.local.pipeline) {
      return (unit.local.pipeline.steps ?? []).flatMap((step) =>
        (step.scripts ?? []).map((script) => script.id),
      );
    }
    return unit.entityId ? this.pipelineScriptIds(unit.entityId) : [];
  }

  private pipelineScriptIds(pipelineId: string): string[] {
    try {
      return this.deps.pipelines.get(pipelineId).steps.flatMap((step) => step.scripts.map((s) => s.id));
    } catch {
      return [];
    }
  }

  private async runPipelineUnit(
    session: InternalSession,
    unit: NoteExecUnit,
    state: NoteExecUnitState,
  ): Promise<UnitOutcome> {
    if (unit.local?.kind === 'pipeline' && unit.local.pipeline) {
      return this.runLocalPipelineUnit(session, unit, state, unit.local.pipeline);
    }
    const pipelineId = unit.entityId;
    if (!pipelineId) return { ok: false, skipped: true, error: 'sys:noteExecInvalid' };

    const unitArgs = this.argsForUnit(session, unit);
    let runId: string;
    try {
      // 必填用户参数缺失：跳过并提示（与工具单元一致）
      const missing = this.deps.pipelines
        .requiredParams(pipelineId)
        .some(
          (rp) =>
            rp.param.required &&
            rp.param.type !== 'boolean' &&
            !String(unitArgs[rp.key] ?? '').trim(),
        );
      if (missing) {
        this.appendOutput(session, state, 'sys:noteExecParamsRequired\n');
        return { ok: false, skipped: true, error: 'sys:noteExecParamsRequired' };
      }
      const started = await this.deps.pipelineRuns.start(pipelineId, unitArgs);
      runId = started.runId;
    } catch (err) {
      if (err instanceof NotFoundError) return { ok: false, skipped: true, error: 'sys:noteExecEntityMissing' };
      throw err;
    }
    session.currentPipelineRunId = runId;
    const outcome = await this.awaitPipelineRun(session, state, runId);
    session.currentPipelineRunId = undefined;
    return outcome;
  }

  /**
   * 派生（fork）流水线单元：快照 → 内存 PipelineDef，不请求实体。
   * 读取时再对 secret 参数脱敏一次；内联脚本的 secret 参数从来源流水线同 script.id 回填为 fixed，
   * 取不到保持 user（降级为执行前收集）。运行记录 pipeline_id 用 `fork:<noteId>:<unitKey>`，不污染实体历史。
   */
  private async runLocalPipelineUnit(
    session: InternalSession,
    unit: NoteExecUnit,
    state: NoteExecUnitState,
    snapshot: PipelineSnapshot,
  ): Promise<UnitOutcome> {
    const def = this.resolvePipelineSecretRefs(
      pipelineFromSnapshot(snapshot, { id: this.forkEntityId(unit) }),
      unit,
    );
    if (!def.steps || def.steps.length === 0) {
      return { ok: false, error: 'sys:pipelineNoSteps' };
    }
    const unitArgs = this.argsForUnit(session, unit);
    const missing = this.deps.pipelines.requiredParamsOfDef(def).some((rp) => {
      const filled = Boolean(String(unitArgs[rp.key] ?? '').trim());
      if (rp.param.secretRef) return !filled;
      return rp.param.required && rp.param.type !== 'boolean' && !filled;
    });
    if (missing) {
      this.appendOutput(session, state, 'sys:noteExecParamsRequired\n');
      return { ok: false, skipped: true, error: 'sys:noteExecParamsRequired' };
    }
    let runId: string;
    try {
      const started = await this.deps.pipelineRuns.startWithDef(def, unitArgs, {
        runKey: `fork:${session.noteId}:${unit.unitKey ?? unit.id}`,
      });
      runId = started.runId;
    } catch (err) {
      if (err instanceof NotFoundError) return { ok: false, skipped: true, error: 'sys:noteExecEntityMissing' };
      throw err;
    }
    session.currentPipelineRunId = runId;
    const outcome = await this.awaitPipelineRun(session, state, runId);
    session.currentPipelineRunId = undefined;
    return outcome;
  }

  /** secret 回源（流水线）：按 script.id + 参数名回填 fixed（仅内存，不写回正文）；读取前再脱敏一次 */
  private resolvePipelineSecretRefs(def: PipelineDef, unit: NoteExecUnit): PipelineDef {
    const steps = (def.steps ?? []).map((step) => ({
      ...step,
      scripts: (step.scripts ?? []).map((script) => {
        if (!script.params?.length) return script;
        const params = secretSafeParams(script.params)!.map((param) => {
          if (!param.secretRef) return param;
          const value = this.secretValueOf(unit, 'pipeline', param.name, script.id);
          if (value === undefined) return param;
          const { secretRef: _secretRef, ...rest } = param;
          return { ...rest, mode: 'fixed' as const, value };
        });
        return { ...script, params };
      }),
    }));
    return { ...def, steps };
  }

  /** 等待流水线运行结束（引用态与 fork 共用）；progress 事件按 runId 过滤，超时取消 */
  private async awaitPipelineRun(
    session: InternalSession,
    state: NoteExecUnitState,
    runId: string,
  ): Promise<UnitOutcome> {
    const timeoutMs = this.timeoutFor(session.config, this.deps.config.shellTimeoutMs);
    return new Promise<UnitOutcome>((resolve) => {
      let settled = false;
      const finish = (value: UnitOutcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.deps.pipelineRuns.off('progress', onProgress);
        resolve(value);
      };
      const timer = setTimeout(() => {
        this.deps.pipelineRuns.cancel(runId);
        finish({ ok: false, error: 'sys:noteExecTimeout' });
      }, timeoutMs);
      timer.unref?.();

      const onProgress = (payload: PipelineRunProgress) => {
        if (payload.runId !== runId) return;
        if (payload.log) this.appendOutput(session, state, `${payload.log.line}\n`);
        if (payload.status !== 'running') {
          if (payload.status === 'succeeded') finish({ ok: true });
          else if (payload.status === 'cancelled') finish({ ok: false, error: 'sys:noteExecCancelled' });
          else finish({ ok: false, error: 'sys:noteExecFailed' });
        }
      };
      this.deps.pipelineRuns.on('progress', onProgress);
    });
  }

  // ---------- 输出与事件 ----------

  private appendOutput(session: InternalSession, state: NoteExecUnitState, chunk: string): void {
    if (!chunk) return;
    const limit = this.deps.config.outputLimitBytes;
    const used = Buffer.byteLength(state.output, 'utf8');
    if (used >= limit) {
      state.truncated = true;
      return;
    }
    const chunkBytes = Buffer.byteLength(chunk, 'utf8');
    let accepted = chunk;
    if (used + chunkBytes > limit) {
      accepted = truncateUtf8(chunk, limit - used);
      state.truncated = true;
    }
    if (!accepted) return;
    state.output += accepted;
    this.emitProgress({
      type: 'unit.log',
      sessionId: session.id,
      noteId: session.noteId,
      unitId: state.unitId,
      chunk: accepted,
    });
  }

  private emitProgress(event: NoteExecEvent): void {
    this.emit('progress', event);
  }

  private timeoutFor(config: NoteExecConfig | undefined, fallback: number): number {
    const override = config?.timeoutMs;
    return override && override > 0 ? override : fallback;
  }

  private toPublic(session: InternalSession): NoteExecSession {
    return {
      id: session.id,
      noteId: session.noteId,
      noteName: session.noteName,
      mode: session.mode,
      status: session.status,
      onFail: session.onFail,
      platform: session.platform,
      startedAt: session.startedAt,
      endedAt: session.endedAt,
      units: session.units.map((u) => ({ ...u })),
      error: session.error,
    };
  }

  private errorText(err: unknown): string {
    if (err instanceof AppError) return err.message;
    return (err as Error)?.message || 'sys:noteExecFailed';
  }

  // ---------- 日志入库 ----------

  private persistUnit(session: InternalSession, state: NoteExecUnitState): void {
    try {
      this.deps.store.createExecUnitRun({
        id: uuid(),
        runId: session.id,
        unitId: state.unitId,
        kind: state.kind,
        label: state.label,
        language: state.language,
        entityId: state.entityId,
        status: state.status,
        exitCode: state.exitCode,
        error: state.error,
        output: state.output,
        truncated: state.truncated,
        startedAt: state.startedAt,
        endedAt: state.endedAt,
      });
    } catch (err) {
      console.warn('[note.exec] 单元日志写入失败（不影响执行）:', (err as Error).message);
    }
  }

  private updateSession(session: InternalSession): void {
    try {
      this.deps.store.updateExecRun(session.id, {
        status: session.status,
        endedAt: session.endedAt,
        error: session.error,
      });
    } catch (err) {
      console.warn('[note.exec] 会话日志写入失败（不影响执行）:', (err as Error).message);
    }
  }
}
