import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  EntityMap,
  Note,
  NoteTransferDependencies,
  PipelineDef,
  PipelineSnapshot,
  Step,
  ToolParam,
  ToolSnapshot,
} from '@workbench/shared';
import { Store } from '../store/store.js';
import { ToolService, type ToolInput } from './tool.service.js';
import { PipelineService } from './pipeline.service.js';
import { NoteDependencyService } from './note.dependency.service.js';
import { PipelineStepKindRegistry } from '../pipeline/kinds/registry.js';
import { createScriptKindHandler } from '../pipeline/kinds/script.kind.js';
import type { SettingsService } from './settings.service.js';
import { scanEmbedFences } from '@workbench/shared';
import { AppError, ValidationError } from '../errors.js';

function inlineStep(command = 'echo hi'): Step {
  return {
    name: 'run',
    type: 'inline',
    command,
    shell: 'bash',
    timeout: 10,
    display: 'background',
    onFail: 'abort',
  };
}

function userParam(name: string): ToolParam {
  return { name, type: 'string', required: true, mode: 'user' };
}

function commandToolInput(
  name: string,
  params: ToolParam[] = [],
  description = `${name} 描述`,
): ToolInput {
  return {
    name,
    description,
    aliases: [],
    type: 'command',
    command: {
      start: { steps: [inlineStep()] },
      stop: { steps: [] },
      healthChecks: [],
      params,
    },
    params,
  };
}

function makeNote(id: string, body: string): Note {
  return {
    id,
    name: id,
    description: '',
    body,
    executable: true,
    createdAt: 0,
    updatedAt: 0,
  };
}

interface Env {
  dir: string;
  store: Store;
  tools: ToolService;
  pipelines: PipelineService;
  service: NoteDependencyService;
}

function createEnv(): Env {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-note-dep-'));
  const store = new Store(dir);
  const settings = {
    get: () => ({ settingsVersion: 0, runtime: {} }),
  } as unknown as SettingsService;
  const tools = new ToolService(store, settings);
  const kinds = new PipelineStepKindRegistry();
  kinds.register(createScriptKindHandler());
  const pipelines = new PipelineService(
    store,
    tools,
    kinds,
    settings,
    path.join(dir, 'logs', 'pipeline-runs'),
  );
  const service = new NoteDependencyService(store, tools, pipelines);
  return { dir, store, tools, pipelines, service };
}

async function main(): Promise<void> {
  const envs: Env[] = [];
  try {
    // ============================================================
    // 1) collect：传递依赖 / name-only / refBy 判定 / id 悬空不回退 name / 缺失
    // ============================================================
    const env = createEnv();
    envs.push(env);
    const { tools, pipelines, service } = env;

    const toolA = await tools.create(
      commandToolInput('构建工具', [userParam('token')], '构建描述'),
    );
    const toolB = await tools.create(commandToolInput('部署工具'));
    const toolC = await tools.create(commandToolInput('传递工具'));
    // 名称恰好等于某个悬空 id：id 引用不得回退按 name 命中它
    const danglingNamedTool = await tools.create(commandToolInput('tool-missing-id'));

    const pipeP = await pipelines.create({
      name: '发布流水线',
      description: '发布描述',
      risk: 'high',
      steps: [
        {
          id: 'step-1',
          name: '步骤',
          kind: 'script',
          mode: 'serial',
          scripts: [
            { id: 'sc-tool', source: 'tool', toolId: toolC.id, label: 'use C' },
            {
              id: 'sc-inline',
              source: 'inline',
              label: 'inline',
              step: inlineStep('echo inline'),
              params: [],
            },
          ],
        },
      ],
    });
    const pipeMissing = await pipelines.create({
      name: '缺工具流水线',
      steps: [
        {
          id: 'step-x',
          name: '步骤X',
          kind: 'script',
          mode: 'serial',
          scripts: [{ id: 'sc-ghost', source: 'tool', toolId: 'ghost-tool', label: 'ghost' }],
        },
      ],
    });

    const noteBody = [
      '# 笔记',
      '',
      `<!-- wb-exec id=t1 condition=platform:any entity=tool:${toolA.id} -->`,
      '### 构建',
      '',
      '```wb-tool',
      'name=部署工具',
      '```',
      '',
      '```wb-pipeline',
      `id=${pipeP.id}`,
      '```',
      '',
      '```wb-pipeline',
      'name=发布流水线',
      '```',
      '',
      '<!-- wb-exec id=t-miss condition=platform:any entity=tool:tool-missing-id -->',
      '### 悬空',
      '',
      `<!-- wb-exec id=t-pipe condition=platform:any entity=pipeline:${pipeMissing.id} -->`,
      '### 缺工具',
    ].join('\n');

    const deps = service.collect([makeNote('n1', noteBody)]);

    // 工具：A（id）、B（name-only）、C（流水线传递依赖）；悬空 id 不回退同名工具
    assert.deepEqual(
      deps.tools.map((t) => t.sourceId),
      [toolA.id, toolB.id, toolC.id],
    );
    assert.ok(!deps.tools.some((t) => t.sourceId === danglingNamedTool.id));
    // 流水线：P（id + name 各命中一次但去重）+ pipeMissing（id）
    assert.deepEqual(
      deps.pipelines.map((p) => p.sourceId),
      [pipeP.id, pipeMissing.id],
    );

    // refs：refBy / source 判定正确，裸围栏 exec 与嵌入扫描同键去重
    const findRef = (kind: string, refBy: string, refValue: string) =>
      deps.refs.find((r) => r.kind === kind && r.refBy === refBy && r.refValue === refValue);
    assert.equal(deps.refs.length, 6);
    assert.equal(findRef('tool', 'id', toolA.id)?.source, 'exec');
    assert.equal(findRef('tool', 'name', '部署工具')?.source, 'exec');
    // 裸围栏同时被 exec 与 embed 两侧扫描，去重后保留首次（exec）
    assert.equal(findRef('pipeline', 'id', pipeP.id)?.source, 'exec');
    assert.equal(findRef('pipeline', 'name', '发布流水线')?.source, 'exec');
    assert.equal(findRef('tool', 'id', 'tool-missing-id')?.source, 'exec');
    assert.equal(findRef('pipeline', 'id', pipeMissing.id)?.source, 'exec');

    // unresolved：悬空工具 id + 流水线传递依赖缺失的工具
    assert.deepEqual(deps.unresolved, [
      {
        noteId: 'n1',
        kind: 'tool',
        refBy: 'id',
        refValue: 'tool-missing-id',
        reason: 'not-found',
      },
      {
        noteId: 'n1',
        kind: 'tool',
        refBy: 'id',
        refValue: 'ghost-tool',
        reason: 'not-found',
      },
    ]);

    // 快照：工具剔除 id/时间戳/排序/运行时状态，command 仅保留 start/stop/healthChecks/params
    const snapA = deps.tools.find((t) => t.sourceId === toolA.id) as ToolSnapshot;
    assert.ok(!('id' in snapA));
    assert.ok(!('sortOrder' in snapA));
    assert.ok(!('createdAt' in snapA));
    assert.ok(!('runtimeStatus' in snapA));
    assert.ok(!('runtimeOverride' in snapA));
    assert.equal(snapA.name, '构建工具');
    assert.equal(snapA.description, '构建描述');
    assert.equal(snapA.type, 'command');
    assert.ok(snapA.command);
    assert.equal(snapA.command.params?.[0].name, 'token');
    assert.deepEqual(snapA.command.stop, { steps: [] });
    assert.equal(snapA.command.healthChecks.length, 0);
    assert.ok(!('scriptFingerprint' in snapA.command));

    // 工具快照保留可选字段（file/risk/pinned/favorite/category）
    const fileTool = await tools.create({
      name: '文件工具',
      description: '文件',
      type: 'file',
      file: { path: 'C:/data/demo.txt' },
      risk: 'low',
      pinned: true,
      favorite: true,
      category: '常用',
    });
    const fileSnap = service.toToolSnapshot(fileTool);
    assert.deepEqual(fileSnap.file, { path: 'C:/data/demo.txt' });
    assert.equal(fileSnap.risk, 'low');
    assert.equal(fileSnap.pinned, true);
    assert.equal(fileSnap.favorite, true);
    assert.equal(fileSnap.category, '常用');

    // 流水线快照：剔除顶层 id/时间戳/排序，保留 step.id/script.id，仅剔除只读 available
    const snapP = deps.pipelines.find((p) => p.sourceId === pipeP.id) as PipelineSnapshot;
    assert.ok(!('id' in snapP));
    assert.ok(!('sortOrder' in snapP));
    assert.equal(snapP.name, '发布流水线');
    assert.equal(snapP.risk, 'high');
    assert.equal(snapP.steps[0].id, 'step-1');
    assert.equal(snapP.steps[0].scripts[0].id, 'sc-tool');
    assert.equal(snapP.steps[0].scripts[0].toolId, toolC.id);
    assert.ok(!('available' in snapP.steps[0].scripts[0]));
    assert.equal(snapP.steps[0].scripts[1].id, 'sc-inline');
    assert.equal(snapP.steps[0].scripts[1].step?.command, 'echo inline');

    // ============================================================
    // 2) detectConflicts：id / name / both / 无冲突；非法依赖
    // ============================================================
    const localTool = await tools.create(commandToolInput('同名工具'));
    const localBoth = await tools.create(commandToolInput('双重工具'));
    const localPipe = await pipelines.create({ name: '同名流水线', steps: [] });

    const conflictDeps: NoteTransferDependencies = {
      tools: [
        { sourceId: localTool.id, name: '其他名', description: '', aliases: [], type: 'command' },
        { sourceId: 'new-tool-id', name: '同名工具', description: '', aliases: [], type: 'command' },
        { sourceId: localBoth.id, name: '双重工具', description: '', aliases: [], type: 'command' },
        { sourceId: 'unique-id', name: '独特工具', description: '', aliases: [], type: 'command' },
      ],
      pipelines: [
        { sourceId: localPipe.id, name: '同名流水线', description: '', steps: [] },
        { sourceId: 'new-pipe-id', name: '同名流水线', description: '', steps: [] },
      ],
      refs: [],
    };
    assert.deepEqual(service.detectConflicts(conflictDeps), [
      {
        kind: 'tool',
        sourceId: localTool.id,
        name: '其他名',
        matchedBy: 'id',
        localId: localTool.id,
        localName: '同名工具',
      },
      {
        kind: 'tool',
        sourceId: 'new-tool-id',
        name: '同名工具',
        matchedBy: 'name',
        localId: localTool.id,
        localName: '同名工具',
      },
      {
        kind: 'tool',
        sourceId: localBoth.id,
        name: '双重工具',
        matchedBy: 'both',
        localId: localBoth.id,
        localName: '双重工具',
      },
      {
        kind: 'pipeline',
        sourceId: localPipe.id,
        name: '同名流水线',
        matchedBy: 'both',
        localId: localPipe.id,
        localName: '同名流水线',
      },
      {
        kind: 'pipeline',
        sourceId: 'new-pipe-id',
        name: '同名流水线',
        matchedBy: 'name',
        localId: localPipe.id,
        localName: '同名流水线',
      },
    ]);

    // 非法依赖：统一抛 sys:noteImportInvalid
    assert.throws(
      () =>
        service.detectConflicts({
          tools: [],
          pipelines: [],
          refs: null,
        } as unknown as NoteTransferDependencies),
      (err: unknown) => err instanceof ValidationError && err.message === 'sys:noteImportInvalid',
    );
    await assert.rejects(
      () =>
        service.apply(
          { tools: [{ name: 'x' }], pipelines: [], refs: [] } as unknown as NoteTransferDependencies,
          [],
        ),
      (err: unknown) => err instanceof ValidationError && err.message === 'sys:noteImportInvalid',
    );

    // ============================================================
    // 3) apply：新建 + 传递工具 id 改写 + entityMap 含 id+name + 幂等
    // ============================================================
    const srcEnv = createEnv();
    envs.push(srcEnv);
    const srcTool = await srcEnv.tools.create(
      commandToolInput('落地工具', [userParam('token')], '落地描述'),
    );
    const srcTrans = await srcEnv.tools.create(commandToolInput('传递工具'));
    const srcPipe = await srcEnv.pipelines.create({
      name: '落地流水线',
      description: '流水线描述',
      steps: [
        {
          id: 'st-src',
          name: '步骤',
          kind: 'script',
          mode: 'serial',
          scripts: [
            { id: 'sc-trans', source: 'tool', toolId: srcTrans.id, label: '传递工具' },
            {
              id: 'sc-inline',
              source: 'inline',
              label: '内联',
              step: inlineStep('echo keep'),
              params: [],
            },
          ],
        },
      ],
    });
    const srcBody = [
      `<!-- wb-exec id=p condition=platform:any entity=pipeline:${srcPipe.id} -->`,
      `<!-- wb-exec id=t condition=platform:any entity=tool:${srcTool.id} -->`,
    ].join('\n');
    const srcDeps = srcEnv.service.collect([makeNote('src-note', srcBody)]);
    assert.equal(srcDeps.tools.length, 2);
    assert.equal(srcDeps.pipelines.length, 1);

    const tgtEnv = createEnv();
    envs.push(tgtEnv);
    const res1 = await tgtEnv.service.apply(srcDeps, []);
    assert.deepEqual(
      { created: res1.created, updated: res1.updated, reused: res1.reused, copied: res1.copied },
      { created: 3, updated: 0, reused: 0, copied: 0 },
    );
    const mappedTool = res1.entityMap.tools[srcTool.id];
    const mappedTrans = res1.entityMap.tools[srcTrans.id];
    const mappedPipe = res1.entityMap.pipelines[srcPipe.id];
    assert.ok(mappedTool && mappedTrans && mappedPipe);
    assert.notEqual(mappedTool.id, srcTool.id);
    assert.equal(mappedTool.name, '落地工具');
    assert.equal(mappedTrans.name, '传递工具');
    assert.equal(mappedPipe.name, '落地流水线');
    const createdPipe = tgtEnv.pipelines.get(mappedPipe.id);
    assert.equal(createdPipe.steps[0].id, 'st-src');
    assert.equal(createdPipe.steps[0].scripts[0].id, 'sc-trans');
    // 传递工具 id 已按 entityMap 改写
    assert.equal(createdPipe.steps[0].scripts[0].toolId, mappedTrans.id);
    const createdTool = tgtEnv.tools.get(mappedTool.id);
    assert.equal(createdTool.description, '落地描述');
    assert.equal(createdTool.command?.params?.[0].name, 'token');

    // 幂等：同依赖再次落地全部复用，不产生重复实体
    const res2 = await tgtEnv.service.apply(srcDeps, []);
    assert.deepEqual(
      { created: res2.created, updated: res2.updated, reused: res2.reused, copied: res2.copied },
      { created: 0, updated: 0, reused: 3, copied: 0 },
    );
    assert.equal(res2.entityMap.tools[srcTool.id]?.id, mappedTool.id);
    assert.equal(res2.entityMap.tools[srcTrans.id]?.id, mappedTrans.id);
    assert.equal(res2.entityMap.pipelines[srcPipe.id]?.id, mappedPipe.id);
    assert.equal(tgtEnv.tools.list().filter((t) => t.name === '落地工具').length, 1);
    assert.equal(tgtEnv.pipelines.list().filter((p) => p.name === '落地流水线').length, 1);

    // ============================================================
    // 4) apply：skip（默认与显式）/ overwrite / copy
    // ============================================================
    {
    const stratEnv = createEnv();
    envs.push(stratEnv);
    const localTool = await stratEnv.tools.create(commandToolInput('冲突工具', [], '旧描述'));
    const localPipe = await stratEnv.pipelines.create({
      name: '冲突流水线',
      description: '旧流水线描述',
      steps: [
        {
          id: 'st-local',
          name: '本地步骤',
          kind: 'script',
          mode: 'serial',
          scripts: [
            {
              id: 'sc-local',
              source: 'inline',
              label: '内联',
              step: inlineStep('echo old'),
              params: [],
            },
          ],
        },
      ],
    });
    const toolSnap: ToolSnapshot = {
      sourceId: localTool.id,
      name: '冲突工具',
      description: '新描述',
      aliases: ['别名'],
      type: 'command',
      command: {
        start: { steps: [inlineStep('echo new')] },
        stop: { steps: [] },
        healthChecks: [],
        params: [userParam('token')],
      },
      pinned: false,
      favorite: false,
    };
    const pipeSnap: PipelineSnapshot = {
      sourceId: localPipe.id,
      name: '冲突流水线',
      description: '新流水线描述',
      steps: [
        {
          id: 'st-src',
          name: '来源步骤',
          kind: 'script',
          mode: 'serial',
          scripts: [
            { id: 'sc-src-tool', source: 'tool', toolId: localTool.id, label: '冲突工具' },
            {
              id: 'sc-src-inline',
              source: 'inline',
              label: '内联',
              step: inlineStep('echo new'),
              params: [],
            },
          ],
        },
      ],
      pinned: false,
      favorite: false,
    };
    const stratDeps: NoteTransferDependencies = {
      tools: [toolSnap],
      pipelines: [pipeSnap],
      refs: [{ noteId: 'n', kind: 'tool', refBy: 'id', refValue: localTool.id, source: 'exec' }],
    };

    // skip：无 resolution 默认复用本地，不改本地数据
    const skipRes = await stratEnv.service.apply(stratDeps, []);
    assert.deepEqual(
      { created: skipRes.created, updated: skipRes.updated, reused: skipRes.reused, copied: skipRes.copied },
      { created: 0, updated: 0, reused: 2, copied: 0 },
    );
    assert.deepEqual(skipRes.entityMap.tools[localTool.id], { id: localTool.id, name: '冲突工具' });
    assert.deepEqual(skipRes.entityMap.pipelines[localPipe.id], {
      id: localPipe.id,
      name: '冲突流水线',
    });
    assert.equal(stratEnv.tools.get(localTool.id).description, '旧描述');
    assert.equal(stratEnv.pipelines.get(localPipe.id).description, '旧流水线描述');

    // 显式 skip 同样复用
    const explicitSkip = await stratEnv.service.apply(stratDeps, [
      { kind: 'tool', sourceId: localTool.id, strategy: 'skip' },
      { kind: 'pipeline', sourceId: localPipe.id, strategy: 'skip' },
    ]);
    assert.equal(explicitSkip.reused, 2);
    assert.equal(explicitSkip.created + explicitSkip.updated + explicitSkip.copied, 0);

    // overwrite：就地更新（保留本地 id），流水线保留来源 step/script id
    const owRes = await stratEnv.service.apply(stratDeps, [
      { kind: 'tool', sourceId: localTool.id, strategy: 'overwrite' },
      { kind: 'pipeline', sourceId: localPipe.id, strategy: 'overwrite' },
    ]);
    assert.deepEqual(
      { created: owRes.created, updated: owRes.updated, reused: owRes.reused, copied: owRes.copied },
      { created: 0, updated: 2, reused: 0, copied: 0 },
    );
    assert.deepEqual(owRes.entityMap.tools[localTool.id], { id: localTool.id, name: '冲突工具' });
    assert.deepEqual(owRes.entityMap.pipelines[localPipe.id], {
      id: localPipe.id,
      name: '冲突流水线',
    });
    const updatedTool = stratEnv.tools.get(localTool.id);
    assert.equal(updatedTool.description, '新描述');
    assert.deepEqual(updatedTool.aliases, ['别名']);
    assert.equal(updatedTool.command?.params?.[0].name, 'token');
    assert.equal(stratEnv.tools.list().filter((t) => t.name === '冲突工具').length, 1);
    const updatedPipe = stratEnv.pipelines.get(localPipe.id);
    assert.equal(updatedPipe.description, '新流水线描述');
    assert.equal(updatedPipe.steps[0].id, 'st-src');
    assert.equal(updatedPipe.steps[0].scripts[0].id, 'sc-src-tool');
    assert.equal(updatedPipe.steps[0].scripts[0].toolId, localTool.id);

    // copy：生成唯一副本名，流水线重生成 step/script id 且 toolId 指向副本工具
    const copyRes = await stratEnv.service.apply(stratDeps, [
      { kind: 'tool', sourceId: localTool.id, strategy: 'copy' },
      { kind: 'pipeline', sourceId: localPipe.id, strategy: 'copy' },
    ]);
    assert.deepEqual(
      { created: copyRes.created, updated: copyRes.updated, reused: copyRes.reused, copied: copyRes.copied },
      { created: 0, updated: 0, reused: 0, copied: 2 },
    );
    const copyToolEntry = copyRes.entityMap.tools[localTool.id];
    const copyPipeEntry = copyRes.entityMap.pipelines[localPipe.id];
    assert.ok(copyToolEntry && copyPipeEntry);
    assert.notEqual(copyToolEntry.id, localTool.id);
    assert.equal(copyToolEntry.name, '冲突工具 (2)');
    assert.notEqual(copyPipeEntry.id, localPipe.id);
    assert.equal(copyPipeEntry.name, '冲突流水线 (2)');
    const copiedTool = stratEnv.tools.get(copyToolEntry.id);
    assert.equal(copiedTool.description, '新描述');
    const copiedPipe = stratEnv.pipelines.get(copyPipeEntry.id);
    assert.equal(copiedPipe.description, '新流水线描述');
    assert.notEqual(copiedPipe.steps[0].id, 'st-src');
    assert.notEqual(copiedPipe.steps[0].scripts[0].id, 'sc-src-tool');
    assert.equal(copiedPipe.steps[0].scripts[0].toolId, copyToolEntry.id);
    // 原实体仍在
    assert.equal(stratEnv.tools.get(localTool.id).name, '冲突工具');
    assert.equal(stratEnv.pipelines.get(localPipe.id).name, '冲突流水线');

    // 再次 copy：副本名递增，不覆盖既有副本
    const copyRes2 = await stratEnv.service.apply(stratDeps, [
      { kind: 'tool', sourceId: localTool.id, strategy: 'copy' },
      { kind: 'pipeline', sourceId: localPipe.id, strategy: 'copy' },
    ]);
    assert.equal(copyRes2.entityMap.tools[localTool.id]?.name, '冲突工具 (3)');
    assert.equal(copyRes2.entityMap.pipelines[localPipe.id]?.name, '冲突流水线 (3)');
    }

    // ============================================================
    // 5) apply：事务回滚（流水线落库失败 → 工具写入一并回滚）
    // ============================================================
    const rbEnv = createEnv();
    envs.push(rbEnv);
    const rbDeps: NoteTransferDependencies = {
      tools: [
        {
          sourceId: 'rb-tool-src',
          name: '回滚工具',
          description: '',
          aliases: [],
          type: 'command',
          command: {
            start: { steps: [inlineStep()] },
            stop: { steps: [] },
            healthChecks: [],
            params: [],
          },
        },
      ],
      pipelines: [{ sourceId: 'rb-pipe-src', name: '回滚流水线', description: '', steps: [] }],
      refs: [],
    };
    const originalCreatePipeline = rbEnv.store.createPipeline.bind(rbEnv.store);
    rbEnv.store.createPipeline = () => {
      throw new Error('boom');
    };
    try {
      await assert.rejects(
        () => rbEnv.service.apply(rbDeps, []),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === 'NOTE_IMPORT_DEPENDENCY_FAILED' &&
          err.message === 'sys:noteImportDependencyFailed',
      );
    } finally {
      rbEnv.store.createPipeline = originalCreatePipeline;
    }
    assert.equal(rbEnv.tools.list().filter((t) => t.name === '回滚工具').length, 0);
    assert.equal(rbEnv.pipelines.list().filter((p) => p.name === '回滚流水线').length, 0);

    // ============================================================
    // 6) rewriteNoteRefs：id 改写 / name copy 改写 / 未变化不改 / 无关文本不改
    // ============================================================
    assert.equal(service.rewriteNoteRefs('任意正文'), '任意正文');
    assert.equal(service.rewriteNoteRefs('任意正文', null), '任意正文');

    const idBody = [
      '# 标题',
      '<!-- wb-exec id=t1 condition=platform:any entity=tool:old-tool -->',
      '### 工具说明',
      '```wb-tool',
      'id=old-tool',
      'executable=true',
      '---',
      '正文内容',
      '```',
      '```wb-pipeline',
      'id=old-pipe',
      '```',
      '普通文本 entity=tool:old-tool 不应改写',
    ].join('\n');
    const idMap: EntityMap = {
      tools: { 'old-tool': { id: 'new-tool', name: '工具' } },
      pipelines: { 'old-pipe': { id: 'new-pipe', name: '流水线' } },
    };
    const idLines = service.rewriteNoteRefs(idBody, idMap).split('\n');
    assert.equal(idLines.length, 13);
    assert.equal(idLines[0], '# 标题');
    assert.equal(
      idLines[1],
      '<!-- wb-exec id=t1 condition=platform:any entity=tool:new-tool -->',
    );
    assert.equal(idLines[4], 'id=new-tool');
    assert.equal(idLines[5], 'executable=true');
    assert.equal(idLines[6], '---');
    assert.equal(idLines[7], '正文内容');
    assert.equal(idLines[10], 'id=new-pipe');
    assert.equal(idLines[12], '普通文本 entity=tool:old-tool 不应改写');

    // name 引用：copy 后名称变化 → 改写；精确同名 → 不改
    const nameBody = [
      '```wb-pipeline',
      'name=流水线',
      '```',
      '',
      '```wb-tool',
      'name=部署工具',
      '---',
      '内容',
      '```',
    ].join('\n');
    const nameMap: EntityMap = {
      tools: { 'src-tool': { id: 't2', name: '部署工具 (2)' } },
      pipelines: { 'src-pipe': { id: 'p2', name: '流水线 (2)' } },
    };
    const nameLines = service.rewriteNoteRefs(nameBody, nameMap).split('\n');
    assert.equal(nameLines[1], 'name=流水线 (2)');
    assert.equal(nameLines[5], 'name=部署工具 (2)');
    assert.equal(nameLines[6], '---');
    assert.equal(nameLines[7], '内容');

    // id 未变 / name 未变（skip 复用）/ 未映射 → 原样保留
    const unchangedMap: EntityMap = {
      tools: { 'old-tool': { id: 'old-tool', name: '工具' } },
      pipelines: { 'old-pipe': { id: 'old-pipe', name: '流水线' } },
    };
    const unchangedBody = [
      '<!-- wb-exec id=t1 condition=platform:any entity=tool:old-tool -->',
      '```wb-pipeline',
      'id=old-pipe',
      '```',
      '```wb-tool',
      'name=工具',
      '```',
      '```wb-tool',
      'name=未映射工具',
      '```',
    ].join('\n');
    assert.equal(service.rewriteNoteRefs(unchangedBody, unchangedMap), unchangedBody);


    // ============================================================
    // fork（派生）口径：collect 不依赖 origin；快照内 toolId 仍收集；rewrite 跳过 fork 元数据但映射快照 toolId
    // ============================================================
    {
      const envF = createEnv();
      envs.push(envF);
      const snapTool = await envF.tools.create(commandToolInput('快照引用工具'));

      const pipelineSnapshot = {
        sourceId: 'p-origin',
        name: '原流水线',
        description: '',
        steps: [
          {
            id: 's1',
            name: 'step',
            kind: 'script',
            mode: 'serial',
            scripts: [
              { id: 'sc1', source: 'tool', toolId: snapTool.id, label: '快照引用工具' },
            ],
          },
        ],
      };

      const forkPipelineBody = [
        '```wb-pipeline',
        'id=p-origin',
        'name=原流水线',
        'mode=fork',
        'unit=u-fork-p',
        'origin=p-origin',
        'originName=原流水线',
        '---',
        JSON.stringify({ v: 1, kind: 'pipeline', pipeline: pipelineSnapshot }, null, 2),
        '```',
      ].join('\n');

      const forkToolBody = [
        '```wb-tool',
        'id=missing-origin-tool',
        'name=已删来源工具',
        'mode=fork',
        'unit=u-fork-t',
        'origin=missing-origin-tool',
        'originName=已删来源工具',
        '---',
        JSON.stringify(
          {
            v: 1,
            kind: 'tool',
            tool: { sourceId: 'missing-origin-tool', name: '已删来源工具', type: 'command' },
          },
          null,
          2,
        ),
        '```',
      ].join('\n');

      const deps = envF.service.collect([
        makeNote('n-fp', forkPipelineBody),
        makeNote('n-ft', forkToolBody),
      ]);
      // origin 不作为依赖（fork 工具围栏不产生引用/未解析；fork 流水线围栏不引用 p-origin）
      assert.ok(!deps.refs.some((r) => r.refValue === 'p-origin'));
      assert.ok(!deps.refs.some((r) => r.refValue === 'missing-origin-tool'));
      assert.equal(deps.unresolved, undefined);
      // 快照内的 toolId 仍被收集
      const snapRef = deps.refs.find((r) => r.refValue === snapTool.id);
      assert.ok(snapRef && snapRef.kind === 'tool' && snapRef.refBy === 'id');
      assert.ok(deps.tools.some((t) => t.sourceId === snapTool.id));
      // fork 工具围栏（快照无 toolId）→ 无 pipeline、无额外工具
      assert.equal(deps.pipelines.length, 0);

      // rewriteNoteRefs：fork 围栏元数据不改写；快照内 toolId 按 entityMap.tools 映射
      const map: EntityMap = {
        tools: { 'old-tool': { id: 'new-tool', name: '新工具' } },
        pipelines: {},
      };
      const rewriteBody = [
        '```wb-pipeline',
        'id=old-origin',
        'name=原流水线',
        'mode=fork',
        'unit=u-r',
        'origin=old-origin',
        'originName=原流水线',
        '---',
        JSON.stringify(
          {
            v: 1,
            kind: 'pipeline',
            pipeline: {
              sourceId: 'old-origin',
              name: '原流水线',
              description: '',
              steps: [
                {
                  id: 's1',
                  name: 'step',
                  kind: 'script',
                  mode: 'serial',
                  scripts: [{ id: 'sc1', source: 'tool', toolId: 'old-tool', label: '旧工具' }],
                },
              ],
            },
          },
          null,
          2,
        ),
        '```',
      ].join('\n');
      const rewritten = envF.service.rewriteNoteRefs(rewriteBody, map);
      assert.ok(rewritten.includes('id=old-origin'));
      assert.ok(rewritten.includes('origin=old-origin'));
      assert.ok(rewritten.includes('"toolId": "new-tool"'));
      assert.ok(!rewritten.includes('"old-tool"'));
      // 改写后仍是合法可解析的 fork 围栏
      const block = scanEmbedFences(rewritten)[0];
      assert.equal(block.spec.mode, 'fork');
      assert.equal(block.spec.snapshot?.pipeline?.steps[0].scripts[0].toolId, 'new-tool');
    }

    console.log('note.dependency.service.test: OK');
  } finally {
    for (const env of envs) {
      env.store.close();
      fs.rmSync(env.dir, { recursive: true, force: true });
    }
  }
}

await main();
