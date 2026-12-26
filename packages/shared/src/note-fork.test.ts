/**
 * 笔记内派生（fork）单测：围栏快照解析/序列化、执行单元（unit/broken）、secret 脱敏。
 * 运行：pnpm --filter @workbench/server exec tsx ../../packages/shared/src/note-fork.test.ts
 */
import assert from 'node:assert/strict';
import { parseEmbedFence, replaceEmbedSpec, serializeEmbedFence, stripForkFences, type EmbedSnapshot } from './note-embed';
import { parseNoteExecUnits, parseNoteExecVariants } from './note-exec';
import {
  containsSecretLikeText,
  diffForkSnapshots,
  forkPipelineSnapshot,
  forkToolSnapshot,
  pipelineFromSnapshot,
  sanitizeEmbedSnapshot,
  secretSafeParams,
  toolFromSnapshot,
} from './note-fork';
import type { PipelineDef, Tool, ToolSnapshot } from './index';

const toolSnapshot: ToolSnapshot = {
  sourceId: 't1',
  name: '构建',
  description: '',
  aliases: [],
  type: 'command',
  command: {
    start: {
      steps: [
        {
          name: 's1',
          type: 'inline',
          command: 'echo ok',
          shell: 'bash',
          timeout: 0,
          display: 'foreground',
          onFail: 'abort',
        },
      ],
    },
    stop: { steps: [] },
    healthChecks: [],
    params: [
      { name: 'token', type: 'secret', required: true, mode: 'fixed', value: 'sk-secret' },
      { name: 'env', type: 'string', required: false, mode: 'user', default: 'dev' },
    ],
  },
  risk: 'high',
};

// ---------- 写入脱敏：secret → user + 无值 + secretRef ----------
{
  const safe = secretSafeParams(toolSnapshot.command?.params)!;
  const token = safe.find((p) => p.name === 'token')!;
  assert.equal(token.mode, 'user');
  assert.equal(token.secretRef, true);
  assert.ok(!('value' in token));
  assert.equal(token.required, true);
  const env = safe.find((p) => p.name === 'env')!;
  assert.equal(env.mode, 'user');
  assert.equal(env.secretRef, undefined);
  assert.equal(env.default, 'dev');
  // 幂等
  assert.deepEqual(secretSafeParams(safe), safe);
  // 不改原对象
  assert.equal(toolSnapshot.command?.params?.[0].value, 'sk-secret');
}

// ---------- 快照 → 围栏 → 解析（往返） ----------
const forkSpec = {
  kind: 'tool' as const,
  id: 't1',
  name: '构建',
  executable: true,
  collapsed: false,
  mode: 'fork' as const,
  unit: 'unit-1',
  origin: 't1',
  originName: '构建',
  forkedAt: 1795680000000,
  snapshot: { v: 1, kind: 'tool' as const, tool: { ...toolSnapshot, command: { ...toolSnapshot.command!, params: secretSafeParams(toolSnapshot.command!.params) } } },
};
{
  const fence = serializeEmbedFence(forkSpec);
  const lines = fence.split('\n');
  assert.equal(lines[0], '```wb-tool');
  assert.ok(lines.includes('mode=fork'));
  assert.ok(lines.includes('unit=unit-1'));
  assert.ok(lines.includes('origin=t1'));
  assert.ok(lines.includes('originName=构建'));
  assert.ok(lines.includes('forkedAt=1795680000000'));
  // 快照多行缩进
  assert.ok(fence.includes('\n  "v": 1,\n'));
  // 快照不含密钥
  assert.ok(!fence.includes('sk-secret'));
  // 往返
  const inner = lines.slice(1, -1).join('\n');
  const parsed = parseEmbedFence('wb-tool', inner)!;
  assert.equal(parsed.mode, 'fork');
  assert.equal(parsed.unit, 'unit-1');
  assert.equal(parsed.origin, 't1');
  assert.equal(parsed.originName, '构建');
  assert.equal(parsed.forkedAt, 1795680000000);
  assert.deepEqual(parsed.snapshot, forkSpec.snapshot);
  assert.ok(!('content' in parsed));
  assert.ok(!parsed.broken);
  // 内容含三反引号 → 围栏加长
  const withCode = serializeEmbedFence({
    ...forkSpec,
    snapshot: {
      v: 1,
      kind: 'tool',
      tool: { ...toolSnapshot, description: '```js\nconsole.log(1)\n```' },
    },
  } as never);
  assert.equal(withCode.split('\n')[0], '````wb-tool');
  assert.equal(withCode.split('\n').at(-1), '````');
}

// ---------- 兼容：引用态 + 自由文本覆盖 / 无 mode 但快照可解析 ----------
{
  const ref = parseEmbedFence('wb-tool', 'id=t1\nname=构建\n---\n本地说明')!;
  assert.equal(ref.content, '本地说明');
  assert.equal(ref.mode, undefined);
  assert.equal(ref.snapshot, undefined);

  const loose = parseEmbedFence(
    'wb-tool',
    ['id=t1', '---', JSON.stringify({ v: 1, kind: 'tool', tool: { sourceId: 't1', name: '构建' } })].join('\n'),
  )!;
  assert.equal(loose.mode, 'fork');
  assert.equal(loose.snapshot?.kind, 'tool');
  assert.ok(!('content' in loose));
}

// ---------- 损坏态：mode=fork 但快照不可解析 / 类型不匹配 ----------
{
  const broken = parseEmbedFence('wb-tool', 'id=t1\nmode=fork\nunit=u1\n---\n{not json')!;
  assert.equal(broken.mode, 'fork');
  assert.equal(broken.broken, true);
  assert.equal(broken.snapshot, undefined);
  assert.ok(!('content' in broken));
  // 重新序列化保持 mode=fork（不丢损坏标记）
  const fence = serializeEmbedFence(broken);
  assert.ok(fence.includes('mode=fork'));
  assert.ok(fence.includes('unit=u1'));

  const mismatch = parseEmbedFence(
    'wb-tool',
    ['id=t1', 'mode=fork', '---', JSON.stringify({ v: 1, kind: 'pipeline', pipeline: { sourceId: 'p', name: 'p', description: '', steps: [] } })].join('\n'),
  )!;
  assert.equal(mismatch.broken, true);

  const empty = parseEmbedFence('wb-tool', 'id=t1\nmode=fork\nunit=u1')!;
  assert.equal(empty.broken, true);

  // 缺 v 且无 mode → 按旧本地文本内容兼容（不误判为 fork）
  const legacy = parseEmbedFence('wb-tool', ['id=t1', '---', JSON.stringify({ kind: 'tool', tool: {} })].join('\n'))!;
  assert.equal(legacy.mode, undefined);
  assert.equal(legacy.broken, undefined);
  assert.ok(legacy.content?.includes('"kind"'));
  // 缺 v 但显式 mode=fork → 损坏
  const noV = parseEmbedFence('wb-tool', ['id=t1', 'mode=fork', 'unit=u2', '---', JSON.stringify({ kind: 'tool', tool: {} })].join('\n'))!;
  assert.equal(noV.mode, 'fork');
  assert.equal(noV.broken, true);
}

// ---------- replaceEmbedSpec：fork 写回 / 还原引用 ----------
{
  const body = ['# 标题', '', '```wb-tool', 'id=t1', 'name=构建', 'executable=true', '```', '', '结尾'].join('\n');
  const raw = ['id=t1', 'name=构建', 'executable=true'].join('\n');
  const forked = replaceEmbedSpec(body, 'wb-tool', raw, {
    ...forkSpec,
    executable: true,
    collapsed: false,
  });
  assert.ok(forked.includes('mode=fork'));
  assert.ok(forked.includes('unit=unit-1'));
  assert.ok(forked.includes('"sourceId": "t1"'));
  assert.ok(forked.startsWith('# 标题\n\n```wb-tool\n'));
  assert.ok(forked.endsWith('\n\n结尾'));
  // 还原为引用
  const rawFork = forked.slice(forked.indexOf('```wb-tool\n') + '```wb-tool\n'.length, forked.indexOf('\n```', forked.indexOf('```wb-tool\n')));
  const restored = replaceEmbedSpec(forked, 'wb-tool', rawFork, {
    kind: 'tool',
    id: 't1',
    name: '构建',
    executable: true,
    collapsed: false,
  });
  assert.equal(
    restored,
    ['# 标题', '', '```wb-tool', 'id=t1', 'name=构建', 'executable=true', '```', '', '结尾'].join('\n'),
  );
}

// ---------- 执行单元：unit 取值顺序 / 同实体多围栏不合并 ----------
{
  const body = [
    '```wb-tool',
    'id=t1',
    'name=构建',
    '```',
    '',
    '```wb-tool',
    'id=t1',
    'name=构建',
    'mode=fork',
    'unit=unit-x',
    'origin=t1',
    'originName=构建',
    '---',
    JSON.stringify({ v: 1, kind: 'tool', tool: { sourceId: 't1', name: '构建', type: 'command' } }),
    '```',
  ].join('\n');
  const scan = parseNoteExecVariants(body);
  assert.equal(scan.variants.length, 2);
  assert.equal(scan.variants[0].id, 't1');
  assert.equal(scan.variants[0].unitKey, undefined);
  assert.equal(scan.variants[0].local, undefined);
  assert.equal(scan.variants[1].id, 'unit-x');
  assert.equal(scan.variants[1].unitKey, 'unit-x');
  assert.equal(scan.variants[1].local?.kind, 'tool');
  assert.equal(scan.variants[1].origin, 't1');

  const parsed = parseNoteExecUnits(body, 'mac');
  assert.equal(parsed.units.length, 2);
  assert.equal(parsed.selected.length, 2);
  const forkUnit = parsed.selected.find((u) => u.id === 'unit-x')!;
  assert.equal(forkUnit.local?.kind, 'tool');
  assert.equal(forkUnit.origin, 't1');
  assert.equal(forkUnit.unitKey, 'unit-x');
  assert.equal(forkUnit.entityId, 't1');
  const refUnit = parsed.selected.find((u) => u.id === 't1')!;
  assert.equal(refUnit.local, undefined);
}

// ---------- 执行单元：损坏的 fork 不产出单元、不影响其他单元 ----------
{
  const body = [
    '<!-- wb-exec id=c1 condition=platform:any lang=shell -->',
    '```shell',
    'echo hi',
    '```',
    '',
    '```wb-tool',
    'id=t1',
    'mode=fork',
    'unit=broken-1',
    '---',
    '{broken',
    '```',
    '',
    '```wb-tool',
    'id=t2',
    'name=好工具',
    '```',
  ].join('\n');
  const parsed = parseNoteExecUnits(body, 'linux');
  assert.deepEqual(parsed.units.map((u) => u.id), ['c1', 't2']);
  assert.deepEqual(parsed.skipped, [{ id: 'broken-1', reason: 'invalid' }]);
  // 损坏围栏的原始内容不进入 markdown 段
  assert.ok(!parsed.segments.some((s) => s.type === 'markdown' && s.text.includes('{broken')));
}

// ---------- 快照回构实体 / 再脱敏 ----------
{
  const tool: Tool = toolFromSnapshot(toolSnapshot, { id: 'fork:u1', now: 123 });
  assert.equal(tool.id, 'fork:u1');
  assert.equal(tool.type, 'command');
  assert.equal(tool.createdAt, 123);
  assert.equal(tool.command?.start.steps.length, 1);
  // 快照不含密钥时，回构实体也不含
  const safeSnap: EmbedSnapshot = { v: 1, kind: 'tool', tool: { ...toolSnapshot, command: { ...toolSnapshot.command!, params: secretSafeParams(toolSnapshot.command!.params) } } };
  const safeTool = toolFromSnapshot(safeSnap.tool!);
  assert.equal(safeTool.command?.params?.[0].mode, 'user');
  assert.equal(safeTool.command?.params?.[0].secretRef, true);

  const pipeline: PipelineDef = {
    id: 'p1',
    name: '发布',
    description: 'd',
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
            step: toolSnapshot.command!.start.steps[0],
            params: toolSnapshot.command!.params,
          },
        ],
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  };
  const snap = forkPipelineSnapshot(pipeline);
  assert.equal(snap.steps[0].scripts[0].params?.[0].mode, 'user');
  assert.equal(snap.steps[0].scripts[0].params?.[0].secretRef, true);
  const back = pipelineFromSnapshot(snap, { id: 'fork:u2' });
  assert.equal(back.id, 'fork:u2');
  assert.equal(back.steps[0].scripts[0].id, 'sc1');
  // sanitizeEmbedSnapshot 幂等
  const dirty: EmbedSnapshot = { v: 1, kind: 'pipeline', pipeline: { ...snap, steps: [{ ...snap.steps[0], scripts: [{ ...snap.steps[0].scripts[0], params: toolSnapshot.command!.params }] }] } };
  const cleaned = sanitizeEmbedSnapshot(dirty);
  assert.equal(cleaned.pipeline?.steps[0].scripts[0].params?.[0].mode, 'user');
  assert.ok(!('value' in cleaned.pipeline!.steps[0].scripts[0].params![0]));
}

// ---------- 工具快照（fork）不含密钥 ----------
{
  const tool: Tool = {
    ...toolFromSnapshot(toolSnapshot, { id: 't1' }),
  };
  const snap = forkToolSnapshot(tool);
  assert.equal(snap.command?.params?.[0].mode, 'user');
  assert.ok(!('value' in snap.command!.params![0]));
  assert.equal(snap.command?.scriptFingerprint, undefined);
}


// ---------- stripForkFences：检索 / RAG 剥离 fork 围栏，保留引用围栏与正文 ----------
{
  const forkSnap = {
    v: 1,
    kind: 'tool',
    tool: {
      sourceId: 't2',
      name: '本地',
      type: 'command',
      command: {
        start: { steps: [{ name: 's', type: 'inline', command: 'echo echo-UNIQUE-FORK-MARK', shell: 'bash', timeout: 0, display: 'background', onFail: 'abort' }] },
        stop: { steps: [] },
        healthChecks: [],
      },
    },
  };
  const body = [
    '# 标题',
    '',
    '```wb-tool',
    'id=t1',
    'name=引用工具',
    '```',
    '',
    '```wb-tool',
    'id=t2',
    'name=本地',
    'mode=fork',
    'unit=u-strip',
    'origin=t2',
    'originName=本地',
    '---',
    JSON.stringify(forkSnap, null, 2),
    '```',
    '',
    '尾部正文',
  ].join('\n');
  const stripped = stripForkFences(body);
  assert.ok(!stripped.includes('mode=fork'));
  assert.ok(!stripped.includes('UNIQUE-FORK-MARK'));
  assert.ok(stripped.includes('id=t1'));
  assert.ok(stripped.includes('尾部正文'));
  assert.equal(stripForkFences('普通正文没有围栏'), '普通正文没有围栏');
}


// ---------- 疑似密钥文本检测（保存提示；$WB_ARG 变量不算） ----------
{
  assert.equal(containsSecretLikeText('echo hello'), false);
  assert.equal(containsSecretLikeText('curl -H "Authorization: Bearer abcdefgh12345678" https://x'), true);
  assert.equal(containsSecretLikeText('export OPENAI_API_KEY=sk-abcdefgh1234'), true);
  assert.equal(containsSecretLikeText('token=$WB_ARG_token ./run.sh'), false);
  assert.equal(containsSecretLikeText('echo token=abc123secret'), true);
  assert.equal(containsSecretLikeText('mysql --password=p@ssw0rd'), true);
  assert.equal(containsSecretLikeText(''), false);
}


// ---------- diffForkSnapshots：重新同步只读 diff（工具 / 流水线 / secret 不回显） ----------
{
  const snapOf = (tool: ToolSnapshot): EmbedSnapshot => ({ v: 1, kind: 'tool', tool });
  const baseTool: ToolSnapshot = {
    ...toolSnapshot,
    command: { ...toolSnapshot.command!, params: secretSafeParams(toolSnapshot.command!.params) },
  };
  // 完全一致 → unchanged
  const same = diffForkSnapshots(snapOf(baseTool), snapOf(JSON.parse(JSON.stringify(baseTool))));
  assert.equal(same.unchanged, true);
  assert.deepEqual(same.items, []);

  // 工具：描述 / 命令 / 新增步骤 / 参数默认值 / secret 参数标签变化（不含密钥值）
  const next: ToolSnapshot = JSON.parse(JSON.stringify(baseTool));
  next.description = '新描述';
  next.command!.start.steps[0].command = 'echo new';
  next.command!.start.steps.push({
    name: 's2',
    type: 'inline',
    command: 'echo step2',
    shell: 'bash',
    timeout: 0,
    display: 'background',
    onFail: 'abort',
  });
  next.command!.params![1].default = 'prod';
  next.command!.params![0].label = '令牌';
  const diff = diffForkSnapshots(snapOf(baseTool), snapOf(next));
  assert.equal(diff.unchanged, false);
  const fields = diff.items.map((i) => `${i.area}:${i.field}:${i.kind}`);
  assert.ok(fields.includes('meta:description:change'));
  assert.ok(fields.includes('step:command:change'));
  assert.ok(fields.includes('step:step:add'));
  assert.ok(fields.includes('param:default:change'));
  assert.ok(fields.includes('param:label:change'));
  const allText = JSON.stringify(diff.items);
  assert.ok(!allText.includes('sk-')); // secret 参数值不出现
  const cmdChange = diff.items.find((i) => i.area === 'step' && i.field === 'command')!;
  assert.equal(cmdChange.before, 'echo ok');
  assert.equal(cmdChange.after, 'echo new');
  const added = diff.items.find((i) => i.kind === 'add' && i.area === 'step')!;
  assert.equal(added.index, 2);
  assert.ok(added.after?.includes('echo step2'));

  // 参数删除
  const removedParam: ToolSnapshot = JSON.parse(JSON.stringify(baseTool));
  removedParam.command!.params = removedParam.command!.params!.filter((p) => p.name !== 'token');
  const pDiff = diffForkSnapshots(snapOf(baseTool), snapOf(removedParam));
  assert.ok(pDiff.items.some((i) => i.kind === 'remove' && i.area === 'param' && i.name === 'token'));
  assert.ok(!JSON.stringify(pDiff.items).includes('sk-'));

  // 本地快照缺失 → 整体替换标记
  const missing = diffForkSnapshots(undefined, snapOf(baseTool));
  assert.equal(missing.unchanged, false);
  assert.equal(missing.items[0].field, 'snapshot');

  // 流水线：脚本标签 / 内联命令变化 + 脚本删除 + 步骤新增
  const mkPipeline = (): { sourceId: string; name: string; description: string; steps: PipelineStep[] } => ({
    sourceId: 'p1',
    name: '发布',
    description: '',
    steps: [
      {
        id: 's1',
        name: '构建',
        kind: 'script',
        mode: 'serial' as const,
        scripts: [
          {
            id: 'sc1',
            source: 'inline' as const,
            label: '编译',
            step: { name: 's', type: 'inline' as const, command: 'npm run build', shell: 'bash' as const, timeout: 0, display: 'background' as const, onFail: 'abort' as const },
            params: [],
          },
          {
            id: 'sc2',
            source: 'inline' as const,
            label: '清理',
            step: { name: 's', type: 'inline' as const, command: 'rm -rf dist', shell: 'bash' as const, timeout: 0, display: 'background' as const, onFail: 'abort' as const },
            params: [],
          },
        ],
      },
    ],
  });
  const pBefore = mkPipeline();
  const pAfter = mkPipeline();
  pAfter.steps[0].scripts[0].label = '编译新';
  pAfter.steps[0].scripts[0].step!.command = 'pnpm build';
  pAfter.steps[0].scripts = pAfter.steps[0].scripts.filter((x) => x.id !== 'sc2');
  pAfter.steps.push({
    id: 's2',
    name: '发布',
    kind: 'script',
    mode: 'serial' as const,
    scripts: [],
  });
  const pDiff2 = diffForkSnapshots(
    { v: 1, kind: 'pipeline', pipeline: pBefore as never },
    { v: 1, kind: 'pipeline', pipeline: pAfter as never },
  );
  const pFields = pDiff2.items.map((i) => `${i.area}:${i.field}:${i.kind}`);
  assert.ok(pFields.includes('script:label:change'));
  assert.ok(pFields.includes('script:command:change'));
  assert.ok(pFields.includes('script:script:remove'));
  assert.ok(pFields.includes('pipelineStep:step:add'));
  const scriptCmd = pDiff2.items.find((i) => i.area === 'script' && i.field === 'command' && i.kind === 'change')!;
  assert.equal(scriptCmd.parent, '构建');
  assert.equal(scriptCmd.before, 'npm run build');
  assert.equal(scriptCmd.after, 'pnpm build');
  const removedStep = pDiff2.items.find((i) => i.area === 'pipelineStep' && i.kind === 'add')!;
  assert.equal(removedStep.name, '发布');
}


// ---------- 损坏 fork 围栏还原为引用：一并清理残片（被插入围栏提前闭合后的快照正文与原闭合围栏） ----------
{
  const body = [
    '# 损坏还原',
    '',
    '```wb-tool',
    'id=t1',
    'name=构建',
    'mode=fork',
    'unit=u-dmg',
    'origin=t1',
    'originName=构建',
    '---',
    '{',
    '  "v": 1,',
    '',
    '```wb-tool',
    'id=t2',
    'name=另一个',
    '```',
    '',
    '  "kind": "tool",',
    '  "tool": {',
    '    "name": "构建"',
    '  }',
    '}',
    '```',
    '',
    '尾部正文',
  ].join('\n');
  const lines = body.split('\n');
  const closeIdx = lines.findIndex((l, i) => i > 2 && l.trim() === '```');
  const raw = lines.slice(3, closeIdx).join('\n');
  const broken = parseEmbedFence('wb-tool', raw)!;
  assert.equal(broken.mode, 'fork');
  assert.equal(broken.broken, true);
  const restored = replaceEmbedSpec(body, 'wb-tool', raw, {
    kind: 'tool',
    id: 't1',
    name: '构建',
    executable: false,
    collapsed: false,
  });
  assert.ok(restored.includes('id=t1'));
  assert.ok(restored.includes('name=构建'));
  assert.ok(!restored.includes('mode=fork'));
  assert.ok(!restored.includes('"kind": "tool"'));
  assert.ok(!restored.includes('"tool": {'));
  assert.ok(!restored.includes('id=t2'));
  assert.ok(restored.trimEnd().endsWith('尾部正文'));
  const rLines = restored.split('\n');
  const rSpec = parseEmbedFence('wb-tool', rLines.slice(2, rLines.indexOf('```', 2)).join('\n'))!;
  assert.equal(rSpec.mode, undefined);
  assert.equal(rSpec.id, 't1');
}

console.log('note-fork.test: OK');
