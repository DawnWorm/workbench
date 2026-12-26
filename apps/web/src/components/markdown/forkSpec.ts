import {
  EMBED_SNAPSHOT_VERSION,
  containsSecretLikeText,
  forkPipelineSnapshot,
  forkToolSnapshot,
  pipelineFromSnapshot,
  toolFromSnapshot,
  type EmbedSpec,
  type PipelineDef,
  type PipelineStep,
  type Tool,
  type ToolParam,
} from '@workbench/shared';
import { api } from '../../api/client';
import type { EmbedEntity } from './embedLoader';
import type { PipelineDefPayload } from '../PipelineDefEditor';
import type { ToolDefPayload } from '../ToolDefEditor';

/** 规模闸兜底阈值（实际下发自 `GET /api/notes/fork-limits`，来源 AppConfig.noteExec） */
const FALLBACK_FORK_LIMITS = { bytes: 8 * 1024, steps: 20 };
let forkLimitsPromise: Promise<{ bytes: number; steps: number }> | null = null;

/** 读取规模闸阈值（模块级缓存；失败回退默认值） */
function loadForkLimits(): Promise<{ bytes: number; steps: number }> {
  if (!forkLimitsPromise) {
    forkLimitsPromise = api
      .get<{ bytes: number; steps: number }>('/api/notes/fork-limits', { noRetry: true })
      .then((res) => ({
        bytes: Number(res.bytes) > 0 ? Number(res.bytes) : FALLBACK_FORK_LIMITS.bytes,
        steps: Number(res.steps) > 0 ? Number(res.steps) : FALLBACK_FORK_LIMITS.steps,
      }))
      .catch(() => FALLBACK_FORK_LIMITS);
  }
  return forkLimitsPromise;
}

export function newUnitId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `u-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

/** 汇总派生内容中的命令文本（疑似密钥保存提示用） */
function forkCommandText(spec: EmbedSpec): string {
  const snap = spec.snapshot;
  if (!snap) return '';
  if (snap.kind === 'tool' && snap.tool) {
    const cmd = snap.tool.command;
    return [
      ...(cmd?.start?.steps ?? []).map((step) => step.command ?? ''),
      ...(cmd?.stop?.steps ?? []).map((step) => step.command ?? ''),
    ].join('\n');
  }
  if (snap.kind === 'pipeline' && snap.pipeline) {
    const out: string[] = [];
    for (const step of snap.pipeline.steps ?? []) {
      for (const script of step.scripts ?? []) {
        if (script.step?.command) out.push(script.step.command);
        for (const value of Object.values(script.args ?? {})) out.push(value);
      }
    }
    return out.join('\n');
  }
  return '';
}

function utf8Bytes(text: string): number {
  try {
    return new TextEncoder().encode(text).length;
  } catch {
    return text.length;
  }
}

/** 派生快照 → 本地展示实体（不请求实体；损坏/缺失返回 null） */
export function localEntityOf(spec: EmbedSpec): EmbedEntity | null {
  const snap = spec.snapshot;
  if (!snap) return null;
  const id = spec.unit ?? `fork:${spec.id ?? spec.name ?? 'unit'}`;
  if (snap.kind === 'tool' && snap.tool) return { kind: 'tool', tool: toolFromSnapshot(snap.tool, { id }) };
  if (snap.kind === 'pipeline' && snap.pipeline) {
    return { kind: 'pipeline', pipeline: pipelineFromSnapshot(snap.pipeline, { id }) };
  }
  return null;
}

function forkSizeExceeded(spec: EmbedSpec, limits: { bytes: number; steps: number }): boolean {
  const snap = spec.snapshot;
  if (!snap) return false;
  const steps =
    snap.kind === 'tool' ? snap.tool?.command?.start?.steps?.length ?? 0 : snap.pipeline?.steps?.length ?? 0;
  if (steps > limits.steps) return true;
  try {
    return utf8Bytes(JSON.stringify(snap)) > limits.bytes;
  } catch {
    return false;
  }
}

/** 工具编辑结果 → Tool（派生保存用；base 提供 id/aliases 等非编辑字段） */
function toolOfPayload(base: Tool, payload: ToolDefPayload): Tool {
  const next: Tool = {
    ...base,
    name: payload.name,
    description: payload.description,
    type: payload.type,
    pinned: payload.pinned,
    favorite: payload.favorite,
  };
  if (payload.category) next.category = payload.category;
  else delete next.category;
  if (payload.risk) next.risk = payload.risk;
  else delete next.risk;
  if (payload.type === 'command' && payload.command) {
    next.command = {
      start: payload.command.start,
      stop: payload.command.stop,
      healthChecks: payload.command.healthChecks,
      params: payload.params ?? [],
    };
  }
  if (payload.type === 'file' && payload.file) next.file = payload.file;
  if (payload.type === 'app' && payload.app) next.app = payload.app;
  if (payload.type === 'bookmark' && payload.bookmark) next.bookmark = payload.bookmark;
  return next;
}

/** 工具编辑结果 → 派生围栏描述（写入快照；secret 参数已脱敏） */
export function toolForkSpec(spec: EmbedSpec, payload: ToolDefPayload): EmbedSpec {
  const unit = spec.unit ?? newUnitId();
  const base =
    spec.snapshot?.kind === 'tool' && spec.snapshot.tool
      ? toolFromSnapshot(spec.snapshot.tool, { id: unit })
      : toolFromSnapshot(
          { sourceId: spec.id ?? spec.name ?? 'tool', name: spec.name ?? '', description: '', type: 'command' },
          { id: unit },
        );
  const snap = forkToolSnapshot(toolOfPayload(base, payload));
  const origin = spec.origin ?? spec.id;
  const originName = spec.originName ?? spec.name;
  return {
    kind: 'tool',
    id: spec.id ?? spec.origin ?? spec.name,
    name: payload.name,
    executable: spec.executable,
    collapsed: spec.collapsed,
    mode: 'fork',
    unit,
    ...(origin ? { origin } : {}),
    ...(originName ? { originName } : {}),
    forkedAt: Date.now(),
    snapshot: { v: EMBED_SNAPSHOT_VERSION, kind: 'tool', tool: snap },
  };
}

/** 流水线编辑结果 → 派生围栏描述（写入快照；内联脚本 secret 参数已脱敏） */
export function pipelineForkSpec(spec: EmbedSpec, payload: PipelineDefPayload): EmbedSpec {
  const unit = spec.unit ?? newUnitId();
  const now = Date.now();
  const base: PipelineDef =
    spec.snapshot?.kind === 'pipeline' && spec.snapshot.pipeline
      ? pipelineFromSnapshot(spec.snapshot.pipeline, { id: unit, now })
      : { id: unit, name: spec.name ?? '', description: '', steps: [], createdAt: now, updatedAt: now };
  const edited: PipelineDef = {
    ...base,
    name: payload.name,
    description: payload.description,
    pinned: payload.pinned,
    favorite: payload.favorite,
    steps: payload.steps as PipelineStep[],
    category: payload.category || undefined,
    risk: payload.risk ?? undefined,
  };
  const snap = forkPipelineSnapshot(edited);
  const origin = spec.origin ?? spec.id;
  const originName = spec.originName ?? spec.name;
  return {
    kind: 'pipeline',
    id: spec.id ?? spec.origin ?? spec.name,
    name: payload.name,
    executable: spec.executable,
    collapsed: spec.collapsed,
    mode: 'fork',
    unit,
    ...(origin ? { origin } : {}),
    ...(originName ? { originName } : {}),
    forkedAt: now,
    snapshot: { v: EMBED_SNAPSHOT_VERSION, kind: 'pipeline', pipeline: snap },
  };
}

/**
 * 派生保存前校验（只提示不拦截，二次确认）：
 * 1) 规模闸：超过阈值提醒会写入正文，建议另存为实体；
 * 2) 命令文本疑似硬编码密钥提醒。
 */
export async function confirmForkSave(
  next: EmbedSpec,
  t: (key: string, vars?: Record<string, string | number>) => string,
): Promise<boolean> {
  const limits = await loadForkLimits();
  if (
    forkSizeExceeded(next, limits) &&
    !window.confirm(
      t('embed.sizeWarn', {
        bytes: String(Math.round(limits.bytes / 1024)),
        steps: String(limits.steps),
      }),
    )
  ) {
    return false;
  }
  if (containsSecretLikeText(forkCommandText(next)) && !window.confirm(t('embed.secretWarn'))) {
    return false;
  }
  return true;
}

/** 工具参数去掉 secretRef 回源标记（另存为实体 / 导出用） */
export function stripSecretRefParams(params: ToolParam[] | undefined): ToolParam[] | undefined {
  if (!params) return params;
  return params.map((param) => {
    if (!param.secretRef) return { ...param };
    const { secretRef: _secretRef, ...rest } = param;
    return rest;
  });
}

/** 流水线各脚本参数去掉 secretRef 回源标记 */
export function stripSecretRefsFromSteps(steps: PipelineStep[] | undefined): PipelineStep[] {
  return (steps ?? []).map((step) => ({
    ...step,
    scripts: (step.scripts ?? []).map((script) =>
      script.params?.length ? { ...script, params: stripSecretRefParams(script.params) } : script,
    ),
  }));
}
