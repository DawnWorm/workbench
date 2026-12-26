import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type {
  Note,
  NoteExecConfig,
  NoteExecEvent,
  NoteExecUnitState,
} from '@workbench/shared';
import type { Store, NoteExecUnitRunRow } from '../store/store.js';
import type { NoteService } from './note.service.js';
import type { NoteKernelService } from './note.kernel.service.js';
import type { SettingsService } from './settings.service.js';
import type { PipelineScriptRunner } from '../engine/pipeline.script.runner.js';
import type { PipelineService } from './pipeline.service.js';
import type { PipelineRunService } from './pipeline.run.service.js';
import type { ToolService } from './tool.service.js';
import type { ToolExecutor } from './tool.executor.js';
import type { ToolRunRegistry } from './tool.run.registry.js';
import { NotFoundError, ValidationError } from '../errors.js';
import { currentExecPlatform } from '@workbench/shared';
import { NoteExecService, type NoteExecRuntimeConfig } from './note.exec.service.js';

/** 当前运行平台与「另一平台」（用于平台条件单元用例，跨平台可跑） */
const CURRENT_PLATFORM = currentExecPlatform();
const OTHER_PLATFORM = CURRENT_PLATFORM === 'win' ? 'mac' : 'win';

function platformUnit(id: string, platform: string, language = 'python'): string {
  return [
    `<!-- wb-exec id=${id} condition=platform:${platform} lang=${language} -->`,
    `\`\`\`${language}`,
    `print('${id}')`,
    '```',
  ].join('\n');
}

const DEFAULT_CONFIG: NoteExecRuntimeConfig = {
  kernelIdleMs: 60000,
  kernelMax: 4,
  codeTimeoutMs: 1000,
  shellTimeoutMs: 1000,
  toolStartGraceMs: 50,
  outputLimitBytes: 1024,
  defaultOnFail: 'abort',
  logRetentionDays: 30,
  forkSizeLimitBytes: 8192,
  forkSizeLimitSteps: 20,
};

function codeUnit(id: string, language = 'python'): string {
  return [
    `<!-- wb-exec id=${id} condition=platform:any lang=${language} -->`,
    `\`\`\`${language}`,
    `print('${id}')`,
    '```',
  ].join('\n');
}

interface HarnessOptions {
  body: string;
  executable?: boolean;
  config?: Partial<NoteExecRuntimeConfig>;
  noteConfig?: NoteExecConfig;
  /** 模拟执行日志写入失败（不阻断执行） */
  persistFails?: boolean;
  kernelRun?: (
    noteId: string,
    language: string,
    code: string,
    opts: { onLog?: (chunk: string) => void },
  ) => Promise<{
    ok: boolean;
    exitCode: number | null;
    output: string;
    error?: string;
  }>;
  runnerRun?: () => Promise<{ ok: boolean; exitCode: number | null; error?: string }>;
  toolsGet?: (id: string) => unknown;
  executorExecute?: (
    tool: unknown,
    input?: { args?: Record<string, unknown> },
  ) => Promise<{ ok: boolean; message: string; runId?: string }>;
  toolRunGet?: (runId: string) => unknown;
  pipelinesGet?: (id: string) => unknown;
  pipelinesRequiredParams?: (id: string) => unknown[];
  requiredParamsOfDef?: (def: unknown) => unknown[];
}

interface Harness {
  service: NoteExecService;
  events: NoteExecEvent[];
  ended: Promise<void>;
  kernelCalls: Array<{ noteId: string; language: string; code: string }>;
  executorCalls: Array<{ toolId: string; args?: Record<string, unknown> }>;
  pipelineStarts: Array<{ pipelineId: string; args?: Record<string, string> }>;
  pipelineDefStarts: Array<{ def: unknown; args?: Record<string, string>; runKey?: string }>;
  disposed: string[];
  unitRows: NoteExecUnitRunRow[];
  sessionId: string;
  snapshotUnits: () => NoteExecUnitState[] | undefined;
}

function createHarness(options: HarnessOptions): Harness {
  const events: NoteExecEvent[] = [];
  const kernelCalls: Array<{ noteId: string; language: string; code: string }> = [];
  const executorCalls: Array<{ toolId: string; args?: Record<string, unknown> }> = [];
  const pipelineStarts: Array<{ pipelineId: string; args?: Record<string, string> }> = [];
  const pipelineDefStarts: Array<{ def: unknown; args?: Record<string, string>; runKey?: string }> = [];
  const disposed: string[] = [];
  const unitRows: NoteExecUnitRunRow[] = [];
  let endResolve: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => {
    endResolve = resolve;
  });

  const note: Note = {
    id: 'note1',
    name: 'Test note',
    description: '',
    body: options.body,
    executable: options.executable ?? true,
    createdAt: 0,
    updatedAt: 0,
  };

  const kernel = {
    run: async (
      noteId: string,
      language: string,
      code: string,
      opts: { onLog?: (chunk: string) => void },
    ) => {
      kernelCalls.push({ noteId, language, code });
      if (options.kernelRun) return options.kernelRun(noteId, language, code, opts);
      return { ok: true, exitCode: 0, output: '' };
    },
    dispose: (noteId: string) => disposed.push(noteId),
  } as unknown as NoteKernelService;

  const runner = {
    run: async () => {
      if (options.runnerRun) return options.runnerRun();
      return { ok: true, exitCode: 0 };
    },
  } as unknown as PipelineScriptRunner;

  const pipelineRunsEmitter = new EventEmitter();
  const pipelineRuns = Object.assign(pipelineRunsEmitter, {
    start: async (pipelineId: string, args?: Record<string, string>) => {
      pipelineStarts.push({ pipelineId, args });
      // 延迟到监听器挂载后再发终态，模拟真实异步运行
      setImmediate(() => pipelineRunsEmitter.emit('progress', { runId: 'pr1', status: 'succeeded' }));
      return { runId: 'pr1' };
    },
    startWithDef: async (
      def: unknown,
      args?: Record<string, string>,
      opts?: { runKey?: string },
    ) => {
      pipelineDefStarts.push({ def, args, runKey: opts?.runKey });
      setImmediate(() => pipelineRunsEmitter.emit('progress', { runId: 'prf1', status: 'succeeded' }));
      return { runId: 'prf1' };
    },
    cancel: () => undefined,
  }) as unknown as PipelineRunService;

  const pipelines = {
    get: (id: string) => {
      if (options.pipelinesGet) return options.pipelinesGet(id);
      return { id, name: id, steps: [] };
    },
    requiredParams: (id: string) => {
      if (options.pipelinesRequiredParams) return options.pipelinesRequiredParams(id);
      return [];
    },
    requiredParamsOfDef: (def: unknown) => {
      if (options.requiredParamsOfDef) return options.requiredParamsOfDef(def);
      return [];
    },
  } as unknown as PipelineService;

  const store = {
    createExecRun: () => {
      if (options.persistFails) throw new Error('db down');
    },
    updateExecRun: () => {
      if (options.persistFails) throw new Error('db down');
    },
    createExecUnitRun: (row: NoteExecUnitRunRow) => {
      if (options.persistFails) throw new Error('db down');
      unitRows.push(row);
    },
    getExecRun: () => undefined,
  } as unknown as Store;

  const service = new NoteExecService({
    store,
    notes: {
      getExecTarget: () => ({ note, config: options.noteConfig }),
    } as unknown as NoteService,
    kernel,
    runner,
    pipelines,
    pipelineRuns,
    tools: {
      get: (id: string) => {
        if (options.toolsGet) return options.toolsGet(id);
        // 默认命令工具：首步为常驻（background + lifecycle 缺省 daemon）
        return {
          id,
          name: id,
          command: {
            params: [],
            start: {
              steps: [{ name: 'start', type: 'inline', command: 'echo hi', display: 'background' }],
            },
          },
        };
      },
    } as unknown as ToolService,
    executor: {
      execute: async (tool: unknown, input?: { args?: Record<string, unknown> }) => {
        executorCalls.push({
          toolId: (tool as { id?: string } | undefined)?.id ?? '',
          args: input?.args,
        });
        if (options.executorExecute) return options.executorExecute(tool, input);
        return { ok: true, message: 'sys:launched' };
      },
    } as unknown as ToolExecutor,
    toolRuns: {
      get: (runId: string) => (options.toolRunGet ? options.toolRunGet(runId) : undefined),
    } as unknown as ToolRunRegistry,
    settings: { get: () => ({}) } as unknown as SettingsService,
    config: { ...DEFAULT_CONFIG, ...options.config },
  });

  let sessionId = '';
  const snapshotUnits = () => {
    try {
      return service.snapshot('note1', sessionId).units;
    } catch {
      return undefined;
    }
  };

  service.on('progress', (event: NoteExecEvent) => {
    events.push(event);
    if (event.type === 'session.end') endResolve();
  });

  return {
    service,
    events,
    ended,
    kernelCalls,
    executorCalls,
    pipelineStarts,
    pipelineDefStarts,
    disposed,
    unitRows,
    get sessionId() {
      return sessionId;
    },
    set sessionId(value: string) {
      sessionId = value;
    },
    snapshotUnits,
  } as Harness & { sessionId: string };
}

async function startAndWait(harness: Harness, input = {}): Promise<void> {
  const { sessionId } = await harness.service.start('note1', input);
  harness.sessionId = sessionId;
  await harness.ended;
}

// 不可执行拒绝
{
  const harness = createHarness({ body: codeUnit('u1'), executable: false });
  await assert.rejects(
    () => harness.service.start('note1'),
    (error: Error) => error.message === 'sys:noteExecNotExecutable',
  );
}

// 无执行单元
{
  const harness = createHarness({ body: 'plain text only' });
  await assert.rejects(
    () => harness.service.start('note1'),
    (error: Error) => error.message === 'sys:noteExecNoUnits',
  );
}

// 整篇执行：按正文顺序串行，事件序列完整
{
  const harness = createHarness({ body: `${codeUnit('u1')}\n\n${codeUnit('u2')}` });
  await startAndWait(harness);
  assert.deepEqual(
    harness.kernelCalls.map((call) => call.code),
    ["print('u1')", "print('u2')"],
  );
  const types = harness.events.map((event) =>
    event.type === 'unit.start' || event.type === 'unit.end'
      ? `${event.type}:${event.unitId}:${event.type === 'unit.end' ? event.status : ''}`
      : event.type,
  );
  assert.deepEqual(types, [
    'unit.start:u1:',
    'unit.end:u1:done',
    'unit.start:u2:',
    'unit.end:u2:done',
    'session.end',
  ]);
  assert.equal(harness.unitRows.length, 2);
}

// abort：首个失败后跳过后续；continue：后续继续执行
{
  const failing = (code: string) =>
    code.includes('u1')
      ? Promise.resolve({ ok: false, exitCode: 1, output: '', error: 'boom' })
      : Promise.resolve({ ok: true, exitCode: 0, output: '' });

  const abortHarness = createHarness({
    body: `${codeUnit('u1')}\n\n${codeUnit('u2')}`,
    kernelRun: (_note, _lang, code) => failing(code),
  });
  await startAndWait(abortHarness);
  assert.equal(abortHarness.kernelCalls.length, 1);
  const abortEnd = abortHarness.events.at(-1);
  assert.equal(abortEnd?.type === 'session.end' ? abortEnd.status : '', 'failed');

  const continueHarness = createHarness({
    body: `${codeUnit('u1')}\n\n${codeUnit('u2')}`,
    kernelRun: (_note, _lang, code) => failing(code),
  });
  await startAndWait(continueHarness, { onFail: 'continue' });
  assert.equal(continueHarness.kernelCalls.length, 2);
}

// 并发忙：运行中再次 start 抛 noteExecBusy
{
  let release: (value: { ok: boolean; exitCode: number; output: string }) => void = () => undefined;
  const pending = new Promise<{ ok: boolean; exitCode: number; output: string }>((resolve) => {
    release = resolve;
  });
  const harness = createHarness({
    body: codeUnit('u1'),
    kernelRun: () => pending,
  });
  const { sessionId } = await harness.service.start('note1');
  harness.sessionId = sessionId;
  await assert.rejects(
    () => harness.service.start('note1'),
    (error: Error) => error.message === 'sys:noteExecBusy',
  );
  release({ ok: true, exitCode: 0, output: '' });
  await harness.ended;
}

// 取消：内核被回收，会话状态为 cancelled
{
  let release: (value: { ok: boolean; exitCode: number; output: string }) => void = () => undefined;
  const pending = new Promise<{ ok: boolean; exitCode: number; output: string }>((resolve) => {
    release = resolve;
  });
  const harness = createHarness({ body: codeUnit('u1'), kernelRun: () => pending });
  const { sessionId } = await harness.service.start('note1');
  harness.sessionId = sessionId;
  const result = harness.service.cancel('note1', sessionId);
  assert.equal(result.ok, true);
  assert.deepEqual(harness.disposed, ['note1']);
  release({ ok: true, exitCode: 0, output: '' });
  await harness.ended;
  const end = harness.events.at(-1);
  assert.equal(end?.type === 'session.end' ? end.status : '', 'cancelled');
}

// 输出截断：按 UTF-8 上限截断并标记 truncated
{
  const harness = createHarness({
    body: codeUnit('u1'),
    config: { outputLimitBytes: 8 },
    kernelRun: async (_note, _lang, _code, opts) => {
      opts.onLog?.('hello');
      opts.onLog?.('world!!');
      return { ok: true, exitCode: 0, output: '' };
    },
  });
  await startAndWait(harness);
  const logs = harness.events
    .filter((event) => event.type === 'unit.log')
    .map((event) => (event.type === 'unit.log' ? event.chunk : ''))
    .join('');
  assert.equal(logs, 'hellowor');
  assert.equal(harness.unitRows[0]?.truncated, true);
  assert.equal(harness.unitRows[0]?.output, 'hellowor');
}

// 实体缺失 → 单元跳过
{
  const body = [
    '<!-- wb-exec id=t1 condition=platform:any entity=tool:missing -->',
    '### Missing tool',
  ].join('\n');
  const harness = createHarness({
    body,
    toolsGet: () => {
      throw new NotFoundError('sys:toolNotFound');
    },
  });
  await startAndWait(harness);
  const end = harness.events.find((event) => event.type === 'unit.end');
  assert.equal(end?.type === 'unit.end' ? end.status : '', 'skipped');
  assert.equal(end?.type === 'unit.end' ? end.error : '', 'sys:noteExecEntityMissing');
}

// 日志写入失败不阻断执行（仅历史缺失）
{
  const harness = createHarness({ body: codeUnit('u1'), persistFails: true });
  await startAndWait(harness);
  const end = harness.events.at(-1);
  assert.equal(end?.type, 'session.end');
  assert.equal(end?.type === 'session.end' ? end.status : '', 'done');
  assert.equal(harness.unitRows.length, 0);
}

// 工具单元：常驻进程在启动观察窗内持续存活 → 启动成功
{
  const body = [
    '<!-- wb-exec id=t1 condition=platform:any entity=tool:tool1 -->',
    '### 启动服务',
  ].join('\n');
  const harness = createHarness({
    body,
    executorExecute: async () => ({ ok: true, message: 'sys:launched', runId: 'r1' }),
    toolRunGet: () => ({ status: 'running', outputTail: '', exitCode: null }),
  });
  await startAndWait(harness);
  const end = harness.events.find((event) => event.type === 'unit.end');
  assert.equal(end?.type === 'unit.end' ? end.status : '', 'done');
  const sessionEnd = harness.events.at(-1);
  assert.equal(sessionEnd?.type === 'session.end' ? sessionEnd.status : '', 'done');
}

// 工具单元：execute 明确失败（如启动失败）→ 单元失败并回传原因
{
  const body = [
    '<!-- wb-exec id=t1 condition=platform:any entity=tool:tool1 -->',
    '### 启动服务',
  ].join('\n');
  const harness = createHarness({
    body,
    executorExecute: async () => ({ ok: false, message: 'sys:startFailed' }),
  });
  await startAndWait(harness);
  const end = harness.events.find((event) => event.type === 'unit.end');
  assert.equal(end?.type === 'unit.end' ? end.status : '', 'failed');
  assert.equal(end?.type === 'unit.end' ? end.error : '', 'sys:startFailed');
}

// 工具单元：常驻进程启动后退出非零（如 daemon 已运行）→ 如实判失败，不伪装成功
{
  const body = [
    '<!-- wb-exec id=t1 condition=platform:any entity=tool:tool1 -->',
    '### 启动服务',
  ].join('\n');
  const harness = createHarness({
    body,
    executorExecute: async () => ({ ok: true, message: 'sys:launched', runId: 'r1' }),
    toolRunGet: () => ({ status: 'failed', exitCode: 1, error: 'sys:scriptExited', outputTail: 'boom' }),
  });
  await startAndWait(harness);
  const end = harness.events.find((event) => event.type === 'unit.end');
  assert.equal(end?.type === 'unit.end' ? end.status : '', 'failed');
  assert.equal(end?.type === 'unit.end' ? end.error : '', 'sys:scriptExited');
  assert.equal(end?.type === 'unit.end' ? end.exitCode : undefined, 1);
}

// 工具单元：once 步骤等待真实退出，超时则如实判超时
{
  const body = [
    '<!-- wb-exec id=t1 condition=platform:any entity=tool:tool1 -->',
    '### 一次性脚本',
  ].join('\n');
  const harness = createHarness({
    body,
    config: { shellTimeoutMs: 80 },
    toolsGet: (id) => ({
      id,
      name: id,
      command: {
        params: [],
        start: { steps: [{ name: 'run', type: 'inline', command: 'echo hi', lifecycle: 'once' }] },
      },
    }),
    executorExecute: async () => ({ ok: true, message: 'sys:launched', runId: 'r1' }),
    toolRunGet: () => ({ status: 'running', outputTail: '', exitCode: null }),
  });
  await startAndWait(harness);
  const end = harness.events.find((event) => event.type === 'unit.end');
  assert.equal(end?.type === 'unit.end' ? end.status : '', 'failed');
  assert.equal(end?.type === 'unit.end' ? end.error : '', 'sys:noteExecTimeout');
}

// 执行前参数：工具 / 流水线按单元归组，fixed 参数不收集
{
  const body = [
    '<!-- wb-exec id=t1 condition=platform:any entity=tool:tool1 -->',
    '### 启动服务',
    '',
    '<!-- wb-exec id=p1 condition=platform:any entity=pipeline:pipe1 -->',
    '### 跑流水线',
  ].join('\n');
  const harness = createHarness({
    body,
    toolsGet: (id) => ({
      id,
      name: id,
      command: {
        params: [
          { name: 'token', type: 'string', required: true, mode: 'user' },
          { name: 'mode', type: 'enum', required: false, mode: 'fixed', value: 'x' },
        ],
        start: {
          steps: [{ name: 'start', type: 'inline', command: 'echo hi', display: 'background' }],
        },
      },
    }),
    pipelinesRequiredParams: () => [
      {
        key: 's1.env',
        scriptId: 's1',
        stepId: 'st1',
        stepName: '步骤',
        scriptLabel: '脚本',
        param: { name: 'env', type: 'string', required: true, mode: 'user' },
      },
    ],
  });
  const list = harness.service.requiredParams('note1');
  assert.deepEqual(
    list.map((p) => `${p.unitId}:${p.kind}:${p.key}`),
    ['t1:tool:token', 'p1:pipeline:s1.env'],
  );
  assert.equal(list[0].param.name, 'token');
  assert.equal(list[1].unitLabel, 'pipe1');
}

// 工具单元：整篇执行也带参数；分表参数覆盖统一参数
{
  const body = [
    '<!-- wb-exec id=t1 condition=platform:any entity=tool:tool1 -->',
    '### 启动服务',
  ].join('\n');
  const harness = createHarness({
    body,
    toolsGet: (id) => ({
      id,
      name: id,
      command: {
        params: [{ name: 'token', type: 'string', required: true, mode: 'user' }],
        start: {
          steps: [{ name: 'start', type: 'inline', command: 'echo hi', display: 'background' }],
        },
      },
    }),
  });
  await startAndWait(harness, {
    args: { unified: { token: 'u' }, perUnit: { t1: { token: 'p' } } },
  });
  assert.deepEqual(harness.executorCalls[0]?.args, { token: 'p' });
  const end = harness.events.find((event) => event.type === 'unit.end');
  assert.equal(end?.type === 'unit.end' ? end.status : '', 'done');
}

// 流水线单元：统一参数展开为 `${scriptId}.${paramName}` 后传入 start
{
  const body = [
    '<!-- wb-exec id=p1 condition=platform:any entity=pipeline:pipe1 -->',
    '### 跑流水线',
  ].join('\n');
  const harness = createHarness({
    body,
    pipelinesGet: () => ({
      id: 'pipe1',
      name: 'pipe1',
      steps: [{ id: 'st1', name: '步骤', scripts: [{ id: 's1', label: '脚本' }] }],
    }),
    pipelinesRequiredParams: () => [
      {
        key: 's1.env',
        scriptId: 's1',
        stepId: 'st1',
        stepName: '步骤',
        scriptLabel: '脚本',
        param: { name: 'env', type: 'string', required: true, mode: 'user' },
      },
    ],
  });
  await startAndWait(harness, { args: { unified: { env: 'prod' } } });
  assert.deepEqual(harness.pipelineStarts[0], {
    pipelineId: 'pipe1',
    args: { 's1.env': 'prod' },
  });
  const end = harness.events.find((event) => event.type === 'unit.end');
  assert.equal(end?.type === 'unit.end' ? end.status : '', 'done');
}

// 工具单元：必填参数缺失 → 跳过并提示（不调用执行器）
{
  const body = [
    '<!-- wb-exec id=t1 condition=platform:any entity=tool:tool1 -->',
    '### 启动服务',
  ].join('\n');
  const harness = createHarness({
    body,
    toolsGet: (id) => ({
      id,
      name: id,
      command: {
        params: [{ name: 'token', type: 'string', required: true, mode: 'user' }],
        start: {
          steps: [{ name: 'start', type: 'inline', command: 'echo hi', display: 'background' }],
        },
      },
    }),
  });
  await startAndWait(harness);
  assert.equal(harness.executorCalls.length, 0);
  const end = harness.events.find((event) => event.type === 'unit.end');
  assert.equal(end?.type === 'unit.end' ? end.status : '', 'skipped');
  assert.equal(end?.type === 'unit.end' ? end.error : '', 'sys:noteExecParamsRequired');
}

// ---------- 5.3 执行单元选择与参数过滤 ----------

// unitIds 过滤：只跑选中单元、保持正文顺序；未知 id 与其他平台 id 静默忽略；重复 id 去重
{
  const body = [
    platformUnit('u1', 'any'),
    platformUnit('u2', 'any'),
    platformUnit('u3', 'any'),
    platformUnit('u-other', OTHER_PLATFORM),
  ].join('\n\n');
  const harness = createHarness({ body });
  // 提交顺序与正文相反，并混入未知 id、重复 id、其他平台 id
  await startAndWait(harness, { unitIds: ['u3', 'u-unknown', 'u1', 'u-other', 'u3'] });
  assert.deepEqual(
    harness.kernelCalls.map((call) => call.code),
    ["print('u1')", "print('u3')"],
  );
  const starts = harness.events.filter(
    (event): event is Extract<NoteExecEvent, { type: 'unit.start' }> => event.type === 'unit.start',
  );
  assert.deepEqual(
    starts.map((event) => event.unitId),
    ['u1', 'u3'],
  );
  assert.ok(starts.every((event) => event.total === 2));
  const end = harness.events.at(-1);
  assert.equal(end?.type === 'session.end' ? end.status : '', 'done');
}

// unitIds：空数组 / 全未知 / 仅其他平台 → sys:noteExecNoUnits
{
  const body = [codeUnit('u1'), platformUnit('u-other', OTHER_PLATFORM)].join('\n\n');
  for (const unitIds of [[], ['ghost'], ['u-other'], ['ghost', 'u-other']]) {
    const harness = createHarness({ body });
    await assert.rejects(
      () => harness.service.start('note1', { unitIds }),
      (error: Error) => error instanceof ValidationError && error.message === 'sys:noteExecNoUnits',
    );
    assert.equal(harness.kernelCalls.length, 0);
  }
}

// unitId 单块兼容：仅执行该单元，会话 mode=single
{
  const body = [codeUnit('u1'), codeUnit('u2'), codeUnit('u3')].join('\n\n');
  let release: (value: { ok: boolean; exitCode: number; output: string }) => void = () => undefined;
  const pending = new Promise<{ ok: boolean; exitCode: number; output: string }>((resolve) => {
    release = resolve;
  });
  const harness = createHarness({ body, kernelRun: () => pending });
  const { sessionId } = await harness.service.start('note1', { unitId: 'u2' });
  harness.sessionId = sessionId;
  // 运行中快照：mode 为 single，仅含被选中的单元
  const snap = harness.service.snapshot('note1', sessionId);
  assert.equal(snap.mode, 'single');
  assert.deepEqual(
    snap.units.map((unit) => unit.unitId),
    ['u2'],
  );
  release({ ok: true, exitCode: 0, output: '' });
  await harness.ended;
  assert.deepEqual(
    harness.kernelCalls.map((call) => call.code),
    ["print('u2')"],
  );
  const starts = harness.events.filter(
    (event): event is Extract<NoteExecEvent, { type: 'unit.start' }> => event.type === 'unit.start',
  );
  assert.equal(starts.length, 1);
  assert.equal(starts[0].total, 1);
}

// unitId：其他平台单元 → sys:noteExecPlatformMissing；不存在 → sys:noteExecInvalid
{
  const body = [codeUnit('u1'), platformUnit('u-other', OTHER_PLATFORM)].join('\n\n');
  const harness = createHarness({ body });
  await assert.rejects(
    () => harness.service.start('note1', { unitId: 'u-other' }),
    (error: Error) =>
      error instanceof ValidationError && error.message === 'sys:noteExecPlatformMissing',
  );
  await assert.rejects(
    () => harness.service.start('note1', { unitId: 'ghost' }),
    (error: Error) => error instanceof ValidationError && error.message === 'sys:noteExecInvalid',
  );
  assert.equal(harness.kernelCalls.length, 0);
  // 空字符串 unitId 视同未提供 → 整篇执行
  await startAndWait(harness, { unitId: '' });
  assert.deepEqual(
    harness.kernelCalls.map((call) => call.code),
    ["print('u1')"],
  );
}

// requiredParams(noteId, unitIds)：按选中单元过滤，缺省 / 空数组不过滤，未知 id 忽略
{
  const body = [
    '<!-- wb-exec id=t1 condition=platform:any entity=tool:tool1 -->',
    '### 工具一',
    '',
    '<!-- wb-exec id=p1 condition=platform:any entity=pipeline:pipe1 -->',
    '### 流水线',
    '',
    '<!-- wb-exec id=t2 condition=platform:any entity=tool:tool2 -->',
    '### 工具二',
    '',
    `<!-- wb-exec id=t-other condition=platform:${OTHER_PLATFORM} entity=tool:tool3 -->`,
    '### 其他平台工具',
  ].join('\n');
  const harness = createHarness({
    body,
    toolsGet: (id) => ({
      id,
      name: id,
      command: {
        params: [
          {
            name: id === 'tool2' ? 'flag' : 'token',
            type: 'string',
            required: true,
            mode: 'user',
          },
        ],
        start: {
          steps: [{ name: 'start', type: 'inline', command: 'echo hi', display: 'background' }],
        },
      },
    }),
    pipelinesRequiredParams: () => [
      {
        key: 's1.env',
        scriptId: 's1',
        stepId: 'st1',
        stepName: '步骤',
        scriptLabel: '脚本',
        param: { name: 'env', type: 'string', required: true, mode: 'user' },
      },
    ],
  });
  const keysOf = (unitIds?: string[]) =>
    harness.service.requiredParams('note1', unitIds).map((p) => `${p.unitId}:${p.kind}:${p.key}`);

  assert.deepEqual(keysOf(), ['t1:tool:token', 'p1:pipeline:s1.env', 't2:tool:flag']);
  assert.deepEqual(keysOf([]), ['t1:tool:token', 'p1:pipeline:s1.env', 't2:tool:flag']);
  // 过滤保持正文顺序（t2 在前、p1 在后 → 仍按 p1、t2 输出）；未知 / 其他平台 id 忽略
  assert.deepEqual(keysOf(['t2', 'p1', 'ghost', 't-other']), [
    'p1:pipeline:s1.env',
    't2:tool:flag',
  ]);
  assert.deepEqual(keysOf(['t2']), ['t2:tool:flag']);
  assert.deepEqual(keysOf(['ghost']), []);
  // 非可执行笔记返回空列表
  const nonExec = createHarness({ body, executable: false });
  assert.deepEqual(nonExec.service.requiredParams('note1'), []);
}

// listUnits：仅返回当前平台可选单元（其他平台单元不在清单中）
{
  const body = [
    platformUnit('u1', 'any'),
    platformUnit('u2', CURRENT_PLATFORM),
    platformUnit('u3', OTHER_PLATFORM),
    '<!-- wb-exec id=t1 condition=platform:any entity=tool:tool1 -->',
    '### 工具',
    `<!-- wb-exec id=t-other condition=platform:${OTHER_PLATFORM} entity=tool:tool1 -->`,
    '### 其他平台工具',
  ].join('\n\n');
  const harness = createHarness({ body });
  const units = harness.service.listUnits('note1');
  assert.deepEqual(
    units.map((unit) => unit.id),
    ['u1', 'u2', 't1'],
  );
  assert.deepEqual(
    units.map((unit) => unit.kind),
    ['code', 'code', 'tool'],
  );
  assert.ok(!units.some((unit) => unit.id === 'u3' || unit.id === 't-other'));
  // 与 start 整篇执行范围一致
  await startAndWait(harness);
  const starts = harness.events.filter(
    (event): event is Extract<NoteExecEvent, { type: 'unit.start' }> => event.type === 'unit.start',
  );
  assert.deepEqual(
    starts.map((event) => event.unitId),
    ['u1', 'u2', 't1'],
  );
}


// ============================================================
// fork（派生）单元：本地快照执行 / secret 回源与降级 / requiredParams
// ============================================================

const ORIGIN_TOOL_WITH_SECRET = {
  id: 't-origin',
  name: '部署',
  description: '',
  type: 'command',
  command: {
    params: [{ name: 'token', type: 'secret', required: true, mode: 'fixed', value: 'sk-origin' }],
    start: { steps: [{ name: 's', type: 'inline', command: 'deploy', display: 'foreground' }] },
    stop: { steps: [] },
    healthChecks: [],
  },
};

function forkToolFence(unit: string, params: unknown[] | undefined): string {
  const snapshot = {
    v: 1,
    kind: 'tool',
    tool: {
      sourceId: 't-origin',
      name: '部署',
      description: '',
      aliases: [],
      type: 'command',
      command: {
        start: { steps: [{ name: 's', type: 'inline', command: 'deploy', display: 'foreground' }] },
        stop: { steps: [] },
        healthChecks: [],
        ...(params ? { params } : {}),
      },
    },
  };
  return [
    '```wb-tool',
    'id=t-origin',
    'name=部署',
    'mode=fork',
    `unit=${unit}`,
    'origin=t-origin',
    'originName=部署',
    'executable=true',
    '---',
    JSON.stringify(snapshot, null, 2),
    '```',
  ].join('\n');
}

// fork 工具：不请求实体执行；secret 从来源工具回源为 fixed（不弹窗、原文不含密钥）
{
  const body = forkToolFence('u-fork', [
    { name: 'token', type: 'secret', required: true, mode: 'user', secretRef: true },
  ]);
  let capturedTool: unknown;
  const harness = createHarness({
    body,
    toolsGet: (id: string) => {
      if (id === 't-origin') return ORIGIN_TOOL_WITH_SECRET;
      throw new NotFoundError('sys:toolNotFound');
    },
    executorExecute: async (tool) => {
      capturedTool = tool;
      return { ok: true, message: 'sys:launched' };
    },
  });
  // 密钥不在快照文本里
  assert.ok(!body.includes('sk-origin'));
  await startAndWait(harness);
  assert.equal(harness.executorCalls.length, 1);
  assert.equal(harness.executorCalls[0].toolId, 'fork:u-fork');
  const params = (capturedTool as { command: { params: Array<Record<string, unknown>> } }).command.params;
  assert.equal(params[0].mode, 'fixed');
  assert.equal(params[0].value, 'sk-origin');
  assert.equal(harness.unitRows[0].status, 'done');
  // 回源成功：不计入待收集参数
  assert.deepEqual(harness.service.requiredParams('note1'), []);
}

// fork 工具：来源工具缺失 → 降级为执行前收集（跳过并提示，禁止静默空值）
{
  const body = forkToolFence('u-fork', [
    { name: 'token', type: 'secret', required: true, mode: 'user', secretRef: true },
  ]);
  const missingHarness = createHarness({
    body,
    toolsGet: () => {
      throw new NotFoundError('sys:toolNotFound');
    },
  });
  await startAndWait(missingHarness);
  assert.equal(missingHarness.executorCalls.length, 0);
  assert.equal(missingHarness.unitRows[0].status, 'skipped');
  assert.equal(missingHarness.unitRows[0].error, 'sys:noteExecParamsRequired');
  assert.ok(missingHarness.unitRows[0].output.includes('sys:noteExecParamsRequired'));
  // 降级时计入待收集参数
  const required = missingHarness.service.requiredParams('note1');
  assert.equal(required.length, 1);
  assert.equal(required[0].key, 'token');
  assert.equal(required[0].param.secretRef, true);
}

// fork 工具：来源工具缺失 + 用户在执行前填了密钥 → 可正常执行（user 参数）
{
  const body = forkToolFence('u-fork', [
    { name: 'token', type: 'secret', required: true, mode: 'user', secretRef: true },
  ]);
  let capturedTool: unknown;
  const harness = createHarness({
    body,
    toolsGet: () => {
      throw new NotFoundError('sys:toolNotFound');
    },
    executorExecute: async (tool) => {
      capturedTool = tool;
      return { ok: true, message: 'sys:launched' };
    },
  });
  await startAndWait(harness, { args: { perUnit: { 'u-fork': { token: 'user-token' } } } });
  assert.equal(harness.executorCalls.length, 1);
  assert.equal(harness.executorCalls[0].args?.token, 'user-token');
  const params = (capturedTool as { command: { params: Array<Record<string, unknown>> } }).command.params;
  assert.equal(params[0].mode, 'user');
  assert.equal(harness.unitRows[0].status, 'done');
}

// fork 工具：即使快照被手改夹带 fixed secret，也会在读取时脱敏并回源
{
  const body = forkToolFence('u-fork', [
    { name: 'token', type: 'secret', required: true, mode: 'fixed', value: 'leaked-in-body' },
  ]);
  let capturedTool: unknown;
  const harness = createHarness({
    body,
    toolsGet: (id: string) => {
      if (id === 't-origin') return ORIGIN_TOOL_WITH_SECRET;
      throw new NotFoundError('sys:toolNotFound');
    },
    executorExecute: async (tool) => {
      capturedTool = tool;
      return { ok: true, message: 'sys:launched' };
    },
  });
  await startAndWait(harness);
  assert.equal(harness.executorCalls.length, 1);
  const params = (capturedTool as { command: { params: Array<Record<string, unknown>> } }).command.params;
  // 正文里夹带的值不生效：回源为来源工具的固定值
  assert.equal(params[0].mode, 'fixed');
  assert.equal(params[0].value, 'sk-origin');
}

const ORIGIN_PIPELINE_WITH_SECRET = {
  id: 'p-origin',
  name: '发布',
  description: '',
  steps: [
    {
      id: 's1',
      name: 'step',
      kind: 'script',
      mode: 'serial',
      scripts: [
        {
          id: 'sc1',
          source: 'inline',
          label: '脚本',
          step: { name: 's', type: 'inline', command: 'echo', shell: 'bash', timeout: 0, display: 'foreground', onFail: 'abort' },
          params: [{ name: 'token', type: 'secret', required: true, mode: 'fixed', value: 'sk-pipe-origin' }],
        },
      ],
    },
  ],
};

function forkPipelineFence(unit: string): string {
  const snapshot = {
    v: 1,
    kind: 'pipeline',
    pipeline: {
      sourceId: 'p-origin',
      name: '发布',
      description: '',
      steps: [
        {
          id: 's1',
          name: 'step',
          kind: 'script',
          mode: 'serial',
          scripts: [
            {
              id: 'sc1',
              source: 'inline',
              label: '脚本',
              step: { name: 's', type: 'inline', command: 'echo', shell: 'bash', timeout: 0, display: 'foreground', onFail: 'abort' },
              params: [{ name: 'token', type: 'secret', required: true, mode: 'user', secretRef: true }],
            },
          ],
        },
      ],
    },
  };
  return [
    '```wb-pipeline',
    'id=p-origin',
    'name=发布',
    'mode=fork',
    `unit=${unit}`,
    'origin=p-origin',
    'originName=发布',
    'executable=true',
    '---',
    JSON.stringify(snapshot, null, 2),
    '```',
  ].join('\n');
}

// fork 流水线：startWithDef 内存执行，记录 runKey 不污染实体历史；内联 secret 参数回源
{
  const body = forkPipelineFence('u-pipe');
  const harness = createHarness({
    body,
    pipelinesGet: (id: string) => {
      if (id === 'p-origin') return ORIGIN_PIPELINE_WITH_SECRET;
      throw new NotFoundError('sys:pipelineNotFound');
    },
  });
  assert.ok(!body.includes('sk-pipe-origin'));
  await startAndWait(harness);
  assert.equal(harness.pipelineStarts.length, 0);
  assert.equal(harness.pipelineDefStarts.length, 1);
  const call = harness.pipelineDefStarts[0];
  assert.equal(call.runKey, 'fork:note1:u-pipe');
  const def = call.def as {
    id: string;
    steps: Array<{ scripts: Array<{ params: Array<Record<string, unknown>> }> }>;
  };
  assert.equal(def.id, 'fork:u-pipe');
  assert.equal(def.steps[0].scripts[0].params[0].mode, 'fixed');
  assert.equal(def.steps[0].scripts[0].params[0].value, 'sk-pipe-origin');
  assert.equal(harness.unitRows[0].status, 'done');
}

// fork 流水线：来源缺失 → secret 降级为执行前收集（skip 提示，不启动运行）
{
  const body = forkPipelineFence('u-pipe');
  const harness = createHarness({
    body,
    pipelinesGet: () => {
      throw new NotFoundError('sys:pipelineNotFound');
    },
    requiredParamsOfDef: (def) => {
      const d = def as {
        steps: Array<{ scripts: Array<{ id: string; params?: Array<Record<string, unknown>> }> }>;
      };
      const list = [];
      for (const step of d.steps) {
        for (const script of step.scripts) {
          for (const p of script.params ?? []) {
            if (p.mode === 'user') list.push({ key: `${script.id}.${p.name}`, scriptId: script.id, param: p });
          }
        }
      }
      return list;
    },
  });
  await startAndWait(harness);
  assert.equal(harness.pipelineDefStarts.length, 0);
  assert.equal(harness.unitRows[0].status, 'skipped');
  assert.equal(harness.unitRows[0].error, 'sys:noteExecParamsRequired');
  const required = harness.service.requiredParams('note1');
  assert.equal(required.length, 1);
  assert.equal(required[0].key, 'sc1.token');
}


// fork 工具（无 secret 参数）：来源工具已删仍可执行（自包含成立）
{
  const body = forkToolFence('u-fork', [
    { name: 'env', type: 'string', required: false, mode: 'user', default: 'dev' },
  ]);
  const harness = createHarness({
    body,
    toolsGet: () => {
      throw new NotFoundError('sys:toolNotFound');
    },
  });
  await startAndWait(harness);
  assert.equal(harness.executorCalls.length, 1);
  assert.equal(harness.executorCalls[0].toolId, 'fork:u-fork');
  assert.equal(harness.unitRows[0].status, 'done');
}

function forkPipelineFenceNoSecret(unit: string): string {
  const snapshot = {
    v: 1,
    kind: 'pipeline',
    pipeline: {
      sourceId: 'p-origin',
      name: '发布',
      description: '',
      steps: [
        {
          id: 's1',
          name: 'step',
          kind: 'script',
          mode: 'serial',
          scripts: [
            {
              id: 'sc1',
              source: 'inline',
              label: '脚本',
              step: { name: 's', type: 'inline', command: 'echo ok', shell: 'bash', timeout: 0, display: 'foreground', onFail: 'abort' },
            },
          ],
        },
      ],
    },
  };
  return [
    '```wb-pipeline',
    'id=p-origin',
    'name=发布',
    'mode=fork',
    `unit=${unit}`,
    'origin=p-origin',
    'originName=发布',
    'executable=true',
    '---',
    JSON.stringify(snapshot, null, 2),
    '```',
  ].join('\n');
}

// fork 流水线（无 secret 参数）：来源流水线已删仍可执行（startWithDef + runKey）
{
  const body = forkPipelineFenceNoSecret('u-pipe-free');
  const harness = createHarness({
    body,
    pipelinesGet: () => {
      throw new NotFoundError('sys:pipelineNotFound');
    },
  });
  await startAndWait(harness);
  assert.equal(harness.pipelineStarts.length, 0);
  assert.equal(harness.pipelineDefStarts.length, 1);
  assert.equal(harness.pipelineDefStarts[0].runKey, 'fork:note1:u-pipe-free');
  assert.equal(harness.unitRows[0].status, 'done');
}

console.log('note.exec.service.test: OK');
