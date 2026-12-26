/**
 * 笔记内派生（fork）辅助：实体 → 快照、secret 参数脱敏、快照 → 内存实体。
 * 纯函数，前后端共用；快照类型复用依赖转移的 ToolSnapshot / PipelineSnapshot。
 */

import type {
  EmbedSnapshot,
} from './note-embed';
import type {
  PipelineDef,
  PipelineScript,
  PipelineSnapshot,
  PipelineStep,
  Step,
  Tool,
  ToolParam,
  ToolSnapshot,
} from './index';

/** 工具 → 快照（与 NoteDependencyService.toToolSnapshot 同口径：剔除 id/时间戳/排序/运行时字段） */
export function toolSnapshotOf(tool: Tool): ToolSnapshot {
  const snapshot: ToolSnapshot = {
    sourceId: tool.id,
    name: tool.name,
    description: tool.description,
    aliases: tool.aliases,
    type: tool.type,
  };
  if (tool.command) {
    snapshot.command = {
      start: tool.command.start,
      stop: tool.command.stop,
      healthChecks: tool.command.healthChecks,
      params: tool.command.params,
    };
  }
  if (tool.file) snapshot.file = tool.file;
  if (tool.app) snapshot.app = tool.app;
  if (tool.bookmark) snapshot.bookmark = tool.bookmark;
  if (tool.risk) snapshot.risk = tool.risk;
  if (tool.pinned !== undefined) snapshot.pinned = tool.pinned;
  if (tool.favorite !== undefined) snapshot.favorite = tool.favorite;
  if (tool.category) snapshot.category = tool.category;
  return snapshot;
}

/** 流水线 → 快照（保留 step.id / script.id，剔除只读 available） */
export function pipelineSnapshotOf(pipeline: PipelineDef): PipelineSnapshot {
  const snapshot: PipelineSnapshot = {
    sourceId: pipeline.id,
    name: pipeline.name,
    description: pipeline.description,
    steps: (pipeline.steps ?? []).map((step) => ({
      ...step,
      scripts: (step.scripts ?? []).map((script) => {
        const { available: _available, ...rest } = script;
        return rest;
      }),
    })),
  };
  if (pipeline.risk) snapshot.risk = pipeline.risk;
  if (pipeline.pinned !== undefined) snapshot.pinned = pipeline.pinned;
  if (pipeline.favorite !== undefined) snapshot.favorite = pipeline.favorite;
  if (pipeline.category) snapshot.category = pipeline.category;
  return snapshot;
}

/**
 * secret 参数脱敏（写入快照前）：
 * `type='secret'` 一律转 `mode='user'`、删除 `value` / `default`、打 `secretRef: true`。
 * 依据：`validateParamValues` 对 fixed 直接取 `p.value`；`validateParamSchema` 要求 fixed 必须有 value。
 */
export function secretSafeParams(params: ToolParam[] | undefined): ToolParam[] | undefined {
  if (!params) return params;
  return params.map((param) => {
    if (param.type !== 'secret') return { ...param };
    const { value: _value, default: _default, ...rest } = param;
    return { ...rest, mode: 'user', secretRef: true };
  });
}

/** 工具快照 + secret 脱敏 */
export function forkToolSnapshot(tool: Tool): ToolSnapshot {
  const snapshot = toolSnapshotOf(tool);
  if (snapshot.command?.params) {
    snapshot.command = { ...snapshot.command, params: secretSafeParams(snapshot.command.params) };
  }
  return snapshot;
}

/** 流水线快照 + secret 脱敏（内联脚本 params） */
export function forkPipelineSnapshot(pipeline: PipelineDef): PipelineSnapshot {
  const snapshot = pipelineSnapshotOf(pipeline);
  snapshot.steps = snapshot.steps.map((step) => ({
    ...step,
    scripts: (step.scripts ?? []).map((script) => {
      if (script.source !== 'inline' || !script.params) return script;
      return { ...script, params: secretSafeParams(script.params) };
    }),
  }));
  return snapshot;
}

/** 对已有快照再执行一次 secret 脱敏（幂等；读取外部快照/旧数据时兜底） */
export function sanitizeEmbedSnapshot(snapshot: EmbedSnapshot): EmbedSnapshot {
  if (snapshot.kind === 'tool' && snapshot.tool) {
    const tool = snapshot.tool;
    if (!tool.command?.params) return snapshot;
    return {
      ...snapshot,
      tool: { ...tool, command: { ...tool.command, params: secretSafeParams(tool.command.params) } },
    };
  }
  if (snapshot.kind === 'pipeline' && snapshot.pipeline) {
    const pipeline = snapshot.pipeline;
    return {
      ...snapshot,
      pipeline: {
        ...pipeline,
        steps: (pipeline.steps ?? []).map((step) => ({
          ...step,
          scripts: (step.scripts ?? []).map((script) =>
            script.params ? { ...script, params: secretSafeParams(script.params) } : script,
          ),
        })),
      },
    };
  }
  return snapshot;
}

/** 快照 → 内存工具（执行侧 / 展示侧复用；不含 runtimeOverride / 排序等非快照字段） */
export function toolFromSnapshot(
  snapshot: ToolSnapshot,
  opts: { id?: string; now?: number } = {},
): Tool {
  const now = opts.now ?? Date.now();
  const tool: Tool = {
    id: opts.id ?? `fork:${snapshot.sourceId}`,
    name: snapshot.name,
    description: snapshot.description ?? '',
    aliases: snapshot.aliases ?? [],
    type: snapshot.type ?? 'command',
    createdAt: now,
    updatedAt: now,
  };
  if (snapshot.command) tool.command = snapshot.command;
  if (snapshot.file) tool.file = snapshot.file;
  if (snapshot.app) tool.app = snapshot.app;
  if (snapshot.bookmark) tool.bookmark = snapshot.bookmark;
  if (snapshot.risk) tool.risk = snapshot.risk;
  if (snapshot.pinned !== undefined) tool.pinned = snapshot.pinned;
  if (snapshot.favorite !== undefined) tool.favorite = snapshot.favorite;
  if (snapshot.category) tool.category = snapshot.category;
  return tool;
}

/** 快照 → 内存流水线（保留 step.id / script.id） */
export function pipelineFromSnapshot(
  snapshot: PipelineSnapshot,
  opts: { id?: string; now?: number } = {},
): PipelineDef {
  const now = opts.now ?? Date.now();
  const def: PipelineDef = {
    id: opts.id ?? `fork:${snapshot.sourceId}`,
    name: snapshot.name,
    description: snapshot.description ?? '',
    steps: (snapshot.steps ?? []).map((step): PipelineStep => ({ ...step, scripts: step.scripts ?? [] })),
    createdAt: now,
    updatedAt: now,
  };
  if (snapshot.risk) def.risk = snapshot.risk;
  if (snapshot.pinned !== undefined) def.pinned = snapshot.pinned;
  if (snapshot.favorite !== undefined) def.favorite = snapshot.favorite;
  if (snapshot.category) def.category = snapshot.category;
  return def;
}

/** 疑似密钥文本模式（派生保存提示用；只提示不拦截） */
const SECRET_LIKE_PATTERNS: RegExp[] = [
  /\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /\bsk-[A-Za-z0-9_-]{8,}/,
  /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd|pwd)\s*[:=]\s*['"]?(?!\$)[^\s'"]{6,}/i,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
];

/**
 * 判断文本是否疑似包含硬编码密钥（Bearer 令牌 / sk- / token= / password= 等）。
 * 用于派生保存前提示（只提示不拦截）；`$WB_ARG_token` 这类变量引用不命中。
 */
export function containsSecretLikeText(text: string | undefined): boolean {
  if (!text) return false;
  return SECRET_LIKE_PATTERNS.some((re) => re.test(text));
}

// ============================================================
// 重新同步差异（只读 diff 视图用）：本地副本快照 vs 来源实体当前定义
// ============================================================

export type ForkDiffKind = 'add' | 'remove' | 'change';
export type ForkDiffArea = 'meta' | 'step' | 'stopStep' | 'param' | 'pipelineStep' | 'script';

export interface ForkDiffItem {
  kind: ForkDiffKind;
  area: ForkDiffArea;
  /** 1 基序号（步骤 / 脚本在所属容器内的位置；meta 不填） */
  index?: number;
  /** 名称 / 标签（步骤名、脚本标签、参数名；meta 为空） */
  name: string;
  /** 脚本所属步骤名（仅 area=script） */
  parent?: string;
  /** 字段代码（UI 按代码本地化展示） */
  field: string;
  /** 本地副本（旧）值；新增项缺省 */
  before?: string;
  /** 来源实体（新）值；删除项缺省 */
  after?: string;
}

export interface ForkDiffResult {
  items: ForkDiffItem[];
  /** 本地副本与来源实体当前定义完全一致 */
  unchanged: boolean;
}

function clipText(value: unknown, max = 300): string {
  const text =
    typeof value === 'string'
      ? value
      : value === undefined || value === null
        ? ''
        : JSON.stringify(value);
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return '—';
  return normalized.length > max ? `${normalized.slice(0, max)}…` : normalized;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  } catch {
    return false;
  }
}

type DiffBase = Pick<ForkDiffItem, 'area' | 'index' | 'name' | 'parent'>;

function pushField(
  out: ForkDiffItem[],
  base: DiffBase,
  field: string,
  before: unknown,
  after: unknown,
): void {
  if (sameValue(before, after)) return;
  const beforeText =
    before === undefined || before === null || before === '' ? undefined : clipText(before);
  const afterText = after === undefined || after === null || after === '' ? undefined : clipText(after);
  if (beforeText === undefined && afterText === undefined) return;
  out.push({
    kind: 'change',
    ...base,
    field,
    ...(beforeText !== undefined ? { before: beforeText } : {}),
    ...(afterText !== undefined ? { after: afterText } : {}),
  });
}

function stepSummary(step: Step): string {
  return `[${step.type}] ${step.name || '—'} · ${clipText(step.command, 200)}`;
}

function paramSummary(param: ToolParam): string {
  const parts = [param.type, `mode=${param.mode}`];
  if (param.required) parts.push('required');
  if (param.type !== 'secret') {
    if (param.default !== undefined && param.default !== '') parts.push(`default=${clipText(param.default, 80)}`);
    if (param.value !== undefined && param.value !== '') parts.push(`value=${clipText(param.value, 80)}`);
  }
  if (param.label) parts.push(`label=${param.label}`);
  return parts.join(' · ');
}

function scriptSummary(script: PipelineScript): string {
  return `source=${script.source} label=${script.label || '—'}${
    script.toolId ? ` toolId=${script.toolId}` : ''
  }`;
}

function pipelineStepSummary(step: PipelineStep): string {
  return `kind=${step.kind} mode=${step.mode} scripts=${(step.scripts ?? [])
    .map((script) => script.label || script.id)
    .join(', ')}`;
}

function diffStepList(
  out: ForkDiffItem[],
  beforeSteps: Step[],
  afterSteps: Step[],
  area: 'step' | 'stopStep',
): void {
  const maxLen = Math.max(beforeSteps.length, afterSteps.length);
  for (let i = 0; i < maxLen; i += 1) {
    const before = beforeSteps[i];
    const after = afterSteps[i];
    const base: DiffBase = { area, index: i + 1, name: after?.name || before?.name || '' };
    if (!before && after) {
      out.push({
        kind: 'add',
        ...base,
        field: 'step',
        after: clipText(stepSummary(after)),
      });
      continue;
    }
    if (before && !after) {
      out.push({
        kind: 'remove',
        ...base,
        field: 'step',
        before: clipText(stepSummary(before)),
      });
      continue;
    }
    if (!before || !after) continue;
    pushField(out, base, 'name', before.name, after.name);
    pushField(out, base, 'type', before.type, after.type);
    pushField(out, base, 'command', before.command, after.command);
    pushField(out, base, 'cwd', before.cwd, after.cwd);
    pushField(out, base, 'shell', before.shell, after.shell);
    pushField(out, base, 'timeout', before.timeout, after.timeout);
    pushField(out, base, 'display', before.display, after.display);
    pushField(out, base, 'lifecycle', before.lifecycle, after.lifecycle);
    pushField(out, base, 'runtime', before.runtime, after.runtime);
    pushField(out, base, 'variants', before.variants, after.variants);
  }
}

function diffToolParams(
  out: ForkDiffItem[],
  beforeParams: ToolParam[] | undefined,
  afterParams: ToolParam[] | undefined,
): void {
  const beforeMap = new Map((beforeParams ?? []).map((param) => [param.name, param]));
  const afterMap = new Map((afterParams ?? []).map((param) => [param.name, param]));
  const names = new Set<string>([...beforeMap.keys(), ...afterMap.keys()]);
  for (const name of names) {
    const before = beforeMap.get(name);
    const after = afterMap.get(name);
    const base: DiffBase = { area: 'param', name };
    if (!before && after) {
      out.push({ kind: 'add', ...base, field: 'param', after: clipText(paramSummary(after)) });
      continue;
    }
    if (before && !after) {
      out.push({ kind: 'remove', ...base, field: 'param', before: clipText(paramSummary(before)) });
      continue;
    }
    if (!before || !after) continue;
    // secret 参数：只比较非敏感属性，绝不输出值（before/after 快照已脱敏，这里再兜一层）
    pushField(out, base, 'type', before.type, after.type);
    pushField(out, base, 'mode', before.mode, after.mode);
    pushField(out, base, 'required', before.required, after.required);
    pushField(out, base, 'label', before.label, after.label);
    pushField(out, base, 'inject', before.inject, after.inject);
    if (before.type === 'secret' || after.type === 'secret') continue;
    pushField(out, base, 'default', before.default, after.default);
    pushField(out, base, 'value', before.mode === 'fixed' ? before.value : undefined, after.mode === 'fixed' ? after.value : undefined);
    pushField(out, base, 'options', before.options, after.options);
  }
}

function diffToolSnapshots(before: ToolSnapshot, after: ToolSnapshot, out: ForkDiffItem[]): void {
  const meta: DiffBase = { area: 'meta', name: '' };
  pushField(out, meta, 'name', before.name, after.name);
  pushField(out, meta, 'description', before.description, after.description);
  pushField(out, meta, 'risk', before.risk, after.risk);
  pushField(out, meta, 'category', before.category, after.category);
  pushField(out, meta, 'healthChecks', before.command?.healthChecks, after.command?.healthChecks);
  diffStepList(out, before.command?.start?.steps ?? [], after.command?.start?.steps ?? [], 'step');
  diffStepList(out, before.command?.stop?.steps ?? [], after.command?.stop?.steps ?? [], 'stopStep');
  diffToolParams(out, before.command?.params, after.command?.params);
}

function diffPipelineSnapshots(
  before: PipelineSnapshot,
  after: PipelineSnapshot,
  out: ForkDiffItem[],
): void {
  const meta: DiffBase = { area: 'meta', name: '' };
  pushField(out, meta, 'name', before.name, after.name);
  pushField(out, meta, 'description', before.description, after.description);
  pushField(out, meta, 'risk', before.risk, after.risk);
  pushField(out, meta, 'category', before.category, after.category);

  const beforeSteps = before.steps ?? [];
  const afterSteps = after.steps ?? [];
  const beforeById = new Map(beforeSteps.map((step, index) => [step.id, { step, index }]));
  const afterById = new Map(afterSteps.map((step, index) => [step.id, { step, index }]));

  for (const [id, entry] of afterById) {
    if (beforeById.has(id)) continue;
    out.push({
      kind: 'add',
      area: 'pipelineStep',
      index: entry.index + 1,
      name: entry.step.name || '',
      field: 'step',
      after: clipText(pipelineStepSummary(entry.step)),
    });
  }
  for (const [id, entry] of beforeById) {
    if (afterById.has(id)) continue;
    out.push({
      kind: 'remove',
      area: 'pipelineStep',
      index: entry.index + 1,
      name: entry.step.name || '',
      field: 'step',
      before: clipText(pipelineStepSummary(entry.step)),
    });
  }

  for (const [id, afterEntry] of afterById) {
    const beforeEntry = beforeById.get(id);
    if (!beforeEntry) continue;
    const beforeStep = beforeEntry.step;
    const afterStep = afterEntry.step;
    const stepBase: DiffBase = {
      area: 'pipelineStep',
      index: afterEntry.index + 1,
      name: afterStep.name || beforeStep.name || '',
    };
    pushField(out, stepBase, 'name', beforeStep.name, afterStep.name);
    pushField(out, stepBase, 'kind', beforeStep.kind, afterStep.kind);
    pushField(out, stepBase, 'mode', beforeStep.mode, afterStep.mode);
    pushField(out, stepBase, 'onFail', beforeStep.onFail, afterStep.onFail);
    pushField(out, stepBase, 'config', beforeStep.config, afterStep.config);

    const beforeScripts = beforeStep.scripts ?? [];
    const afterScripts = afterStep.scripts ?? [];
    const beforeScriptMap = new Map(beforeScripts.map((script, index) => [script.id, { script, index }]));
    const afterScriptMap = new Map(afterScripts.map((script, index) => [script.id, { script, index }]));

    for (const [scriptId, entry] of afterScriptMap) {
      if (beforeScriptMap.has(scriptId)) continue;
      out.push({
        kind: 'add',
        area: 'script',
        index: entry.index + 1,
        name: entry.script.label || entry.script.id,
        parent: afterStep.name || beforeStep.name || '',
        field: 'script',
        after: clipText(scriptSummary(entry.script)),
      });
    }
    for (const [scriptId, entry] of beforeScriptMap) {
      if (afterScriptMap.has(scriptId)) continue;
      out.push({
        kind: 'remove',
        area: 'script',
        index: entry.index + 1,
        name: entry.script.label || entry.script.id,
        parent: beforeStep.name || afterStep.name || '',
        field: 'script',
        before: clipText(scriptSummary(entry.script)),
      });
    }

    for (const [scriptId, afterScriptEntry] of afterScriptMap) {
      const beforeScriptEntry = beforeScriptMap.get(scriptId);
      if (!beforeScriptEntry) continue;
      const beforeScript = beforeScriptEntry.script;
      const afterScript = afterScriptEntry.script;
      const scriptBase: DiffBase = {
        area: 'script',
        index: afterScriptEntry.index + 1,
        name: afterScript.label || beforeScript.label || afterScript.id,
        parent: afterStep.name || beforeStep.name || '',
      };
      pushField(out, scriptBase, 'source', beforeScript.source, afterScript.source);
      pushField(out, scriptBase, 'label', beforeScript.label, afterScript.label);
      pushField(out, scriptBase, 'toolId', beforeScript.toolId, afterScript.toolId);
      pushField(out, scriptBase, 'args', beforeScript.args, afterScript.args);
      pushField(out, scriptBase, 'params', beforeScript.params, afterScript.params);

      const beforeInner = beforeScript.step;
      const afterInner = afterScript.step;
      if (beforeInner && !afterInner) {
        pushField(out, scriptBase, 'step', stepSummary(beforeInner), undefined);
      } else if (!beforeInner && afterInner) {
        pushField(out, scriptBase, 'step', undefined, stepSummary(afterInner));
      } else if (beforeInner && afterInner) {
        pushField(out, scriptBase, 'name', beforeInner.name, afterInner.name);
        pushField(out, scriptBase, 'type', beforeInner.type, afterInner.type);
        pushField(out, scriptBase, 'command', beforeInner.command, afterInner.command);
        pushField(out, scriptBase, 'cwd', beforeInner.cwd, afterInner.cwd);
        pushField(out, scriptBase, 'shell', beforeInner.shell, afterInner.shell);
        pushField(out, scriptBase, 'timeout', beforeInner.timeout, afterInner.timeout);
        pushField(out, scriptBase, 'display', beforeInner.display, afterInner.display);
        pushField(out, scriptBase, 'lifecycle', beforeInner.lifecycle, afterInner.lifecycle);
        pushField(out, scriptBase, 'runtime', beforeInner.runtime, afterInner.runtime);
        pushField(out, scriptBase, 'variants', beforeInner.variants, afterInner.variants);
      }
    }
  }
}

/**
 * 比较本地副本快照与来源实体当前定义，输出结构化差异（只读 diff 视图用）。
 * 本地快照缺失 / 类型不一致时返回整体替换条目；secret 参数不输出值。
 */
export function diffForkSnapshots(
  current: EmbedSnapshot | undefined,
  incoming: EmbedSnapshot,
): ForkDiffResult {
  const items: ForkDiffItem[] = [];
  const currentSnap =
    current && current.kind === incoming.kind ? sanitizeEmbedSnapshot(current) : undefined;
  const nextSnap = sanitizeEmbedSnapshot(incoming);
  if (!currentSnap) {
    items.push({
      kind: 'change',
      area: 'meta',
      name: '',
      field: 'snapshot',
      after: 'incoming-entity-definition',
    });
    return { items, unchanged: false };
  }
  if (nextSnap.kind === 'tool' && nextSnap.tool && currentSnap.tool) {
    diffToolSnapshots(currentSnap.tool, nextSnap.tool, items);
  } else if (nextSnap.kind === 'pipeline' && nextSnap.pipeline && currentSnap.pipeline) {
    diffPipelineSnapshots(currentSnap.pipeline, nextSnap.pipeline, items);
  }
  return { items, unchanged: items.length === 0 };
}
