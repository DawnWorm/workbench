import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  EMBED_SNAPSHOT_VERSION,
  diffForkSnapshots,
  forkPipelineSnapshot,
  forkToolSnapshot,
  type EmbedSpec,
  type ForkDiffItem,
  type ForkDiffResult,
  type PipelineDef,
  type PipelineRequiredParam,
  type Tool,
  type ToolRunRecord,
} from '@workbench/shared';
import { api } from '../../api/client';
import { translateSys, useI18n } from '../../i18n';
import {
  IconChevronDown,
  IconChevronUp,
  IconClose,
  IconEdit,
  IconPipelines,
  IconPlay,
  IconRefresh,
  IconSave,
  IconSliders,
  IconTools,
  IconUndo,
} from '../Icons';
import { MarkdownBlock } from '../agent/MarkdownBlock';
import { stripStepMarkers } from '../../pipeline/step-markdown';
import { ParamPromptModal } from '../runtime/ParamPromptModal';
import { PipelineParamModal } from '../runtime/PipelineParamModal';
import { userParamsOf } from '../runtime/BatchExecuteModal';
import { OpenWithModal } from '../OpenWithModal';
import { CodeBlock } from './CodeBlock';
import { EmbedFallback } from './EmbedFallback';
import { EntityReadonly } from './EntityReadonly';
import { embedLoader, isNotFoundError, loadEmbedEntity, type EmbedEntity } from './embedLoader';
import { notify } from '../NoticeHost';
import { ForkEditModal } from '../notes/ForkEditModal';
import { localEntityOf, newUnitId, stripSecretRefParams, stripSecretRefsFromSteps } from './forkSpec';

interface ExecuteResponse {
  ok: boolean;
  message: string;
  needsOpenWith?: boolean;
  openWithOptions?: { label: string; command: string }[];
  runId?: string;
  script?: string;
}

type LoadStatus = 'loading' | 'ready' | 'notfound' | 'error' | 'broken';

function uniqueEntityName(base: string, existing: string[]): string {
  const name = base.trim() || 'untitled';
  if (!existing.includes(name)) return name;
  let index = 2;
  while (existing.includes(`${name} (${index})`)) index += 1;
  return `${name} (${index})`;
}

/** 另存为实体：工具快照 → 创建接口载荷 */
function toolCreatePayload(tool: Tool, name: string): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    name,
    description: tool.description ?? '',
    type: tool.type,
    pinned: Boolean(tool.pinned),
    favorite: Boolean(tool.favorite),
    risk: tool.risk ?? null,
  };
  if (tool.category) payload.category = tool.category;
  if (tool.type === 'command' && tool.command) {
    payload.command = {
      start: tool.command.start,
      stop: tool.command.stop,
      healthChecks: tool.command.healthChecks,
    };
    payload.params = stripSecretRefParams(tool.command.params);
  } else if (tool.type === 'file' && tool.file) {
    payload.file = tool.file;
  } else if (tool.type === 'app' && tool.app) {
    payload.app = tool.app;
  } else if (tool.type === 'bookmark' && tool.bookmark) {
    payload.bookmark = tool.bookmark;
  }
  return payload;
}

/** 另存为实体：流水线快照 → 创建接口载荷（脱敏后的参数保留 user 口径，不带 secretRef 标记） */
function pipelineCreatePayload(pipeline: PipelineDef, name: string): Record<string, unknown> {
  return {
    name,
    description: pipeline.description ?? '',
    pinned: Boolean(pipeline.pinned),
    favorite: Boolean(pipeline.favorite),
    risk: pipeline.risk ?? null,
    ...(pipeline.category ? { category: pipeline.category } : {}),
    steps: stripSecretRefsFromSteps(pipeline.steps),
  };
}

const DIFF_FIELD_KEYS: Record<string, string> = {
  name: 'embed.diffFieldName',
  description: 'embed.diffFieldDescription',
  risk: 'embed.diffFieldRisk',
  category: 'embed.diffFieldCategory',
  healthChecks: 'embed.diffFieldHealthChecks',
  step: 'embed.diffFieldStep',
  script: 'embed.diffFieldScript',
  command: 'embed.diffFieldCommand',
  cwd: 'embed.diffFieldCwd',
  timeout: 'embed.diffFieldTimeout',
  display: 'embed.diffFieldDisplay',
  lifecycle: 'embed.diffFieldLifecycle',
  shell: 'embed.diffFieldShell',
  type: 'embed.diffFieldType',
  runtime: 'embed.diffFieldRuntime',
  variants: 'embed.diffFieldVariants',
  param: 'embed.diffFieldParam',
  mode: 'embed.diffFieldMode',
  required: 'embed.diffFieldRequired',
  default: 'embed.diffFieldDefault',
  value: 'embed.diffFieldValue',
  label: 'embed.diffFieldLabel',
  inject: 'embed.diffFieldInject',
  options: 'embed.diffFieldOptions',
  args: 'embed.diffFieldArgs',
  params: 'embed.diffFieldParams',
  source: 'embed.diffFieldSource',
  toolId: 'embed.diffFieldToolId',
  kind: 'embed.diffFieldKind',
  onFail: 'embed.diffFieldOnFail',
  config: 'embed.diffFieldConfig',
  snapshot: 'embed.diffFieldSnapshot',
};

type TranslateFn = (key: string, vars?: Record<string, string | number>) => string;

function diffFieldLabel(field: string, t: TranslateFn): string {
  const key = DIFF_FIELD_KEYS[field];
  return key ? t(key) : field;
}

function diffTargetText(item: ForkDiffItem, t: TranslateFn): string {
  const index = item.index !== undefined ? String(item.index) : '';
  switch (item.area) {
    case 'meta':
      return t('embed.diffAreaMeta');
    case 'step':
      return t('embed.diffAreaStep', { index, name: item.name || '—' });
    case 'stopStep':
      return t('embed.diffAreaStopStep', { index, name: item.name || '—' });
    case 'param':
      return t('embed.diffAreaParam', { name: item.name });
    case 'pipelineStep':
      return t('embed.diffAreaPipelineStep', { index, name: item.name || '—' });
    case 'script':
      return t('embed.diffAreaScript', { step: item.parent ?? '—', name: item.name });
    default:
      return item.name;
  }
}

/** 还原为引用：清除派生标记与快照，回到来源实体 */
function restoreRefSpec(spec: EmbedSpec): EmbedSpec {
  return {
    kind: spec.kind,
    id: spec.origin ?? spec.id,
    name: spec.originName ?? spec.name,
    executable: spec.executable,
    collapsed: spec.collapsed,
  };
}

/** 把实体当前内容物化为 Markdown，作为笔记内二次编辑的初始草稿（不写回实体） */
function materializeEntityContent(entity: EmbedEntity, t: (key: string) => string): string {
  const out: string[] = [];
  if (entity.kind === 'tool') {
    const tool = entity.tool;
    if (tool.description?.trim()) out.push(tool.description.trim(), '');
    if (tool.type === 'bookmark') {
      if (tool.bookmark?.url) out.push(`${t('embed.url')}：${tool.bookmark.url}`);
      return out.join('\n').trim();
    }
    if (tool.type === 'app') {
      if (tool.app?.appId) out.push(`${t('embed.appPath')}：${tool.app.appId}`);
      return out.join('\n').trim();
    }
    if (tool.type === 'file') {
      if (tool.file?.path) out.push(`${t('embed.path')}：${tool.file.path}`);
      return out.join('\n').trim();
    }
    const steps = tool.command?.start.steps ?? [];
    out.push(`## ${t('embed.steps')}`, '');
    if (steps.length === 0) out.push(t('embed.noSteps'), '');
    steps.forEach((step, index) => {
      out.push(`${index + 1}. ${step.name || `${t('embed.steps')} ${index + 1}`}`);
      if (step.cwd?.trim()) out.push(`${t('embed.cwd')}：${step.cwd.trim()}`);
      if (step.command?.trim()) out.push('', '```', step.command.trim(), '```', '');
    });
    const params = tool.command?.params ?? [];
    out.push(`## ${t('embed.params')}`, '');
    if (params.length === 0) out.push(t('embed.noParams'));
    else {
      for (const p of params) {
        out.push(`- ${p.label || p.name} (${p.type})${p.required ? ' *' : ''}`);
      }
    }
    return out.join('\n').trim();
  }

  const pipeline = entity.pipeline;
  const desc = stripStepMarkers(pipeline.description ?? '').trim();
  if (desc) out.push(desc, '');
  out.push(`## ${t('embed.steps')}`, '');
  const steps = pipeline.steps ?? [];
  if (steps.length === 0) out.push(t('embed.noSteps'));
  for (const [index, step] of steps.entries()) {
    out.push(`### ${index + 1}. ${step.name || '—'}`, '');
    for (const script of step.scripts ?? []) {
      const refTag = script.source === 'tool' ? `（${t('embed.referencedTool')}）` : '';
      out.push(`- ${script.label || '—'}${refTag}`);
      if (script.source === 'inline' && script.step?.cwd?.trim()) {
        out.push(`${t('embed.cwd')}：${script.step.cwd.trim()}`);
      }
      const command = script.source === 'inline' ? script.step?.command?.trim() : '';
      if (command) out.push('', '```', command, '```', '');
    }
  }
  return out.join('\n').trim();
}

/**
 * 嵌入实体卡片：
 * - 引用态：按名称折叠、加载实体只读展示、本地说明文字覆盖、执行走实体 API；
 * - 派生态（`mode=fork`）：直接渲染快照（不请求实体）、支持在笔记中调整（结构化草稿编辑器）、
 *   还原为引用、损坏态兜底；卡片内不提供执行（执行走笔记执行面板 / 执行单元按钮）。
 */
export function EmbeddedEntityCard({
  spec,
  allowExecute,
  editable = false,
  onSaveContent,
  onSaveSpec,
}: {
  spec: EmbedSpec;
  allowExecute: boolean;
  /** 笔记编辑态：允许在笔记内二次编辑嵌入内容 / 派生调整（不影响原实体） */
  editable?: boolean;
  /** 保存本地内容；传 undefined 表示恢复实体原始内容 */
  onSaveContent?: (content: string | undefined) => void;
  /** 写回完整嵌入描述（派生保存 / 还原为引用） */
  onSaveSpec?: (next: EmbedSpec) => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const isFork = spec.mode === 'fork';
  const localEntity = isFork ? localEntityOf(spec) : null;

  const [remoteEntity, setRemoteEntity] = useState<EmbedEntity | null>(null);
  const [remoteStatus, setRemoteStatus] = useState<LoadStatus>('loading');
  const [originUpdated, setOriginUpdated] = useState(false);
  const [collapsed, setCollapsed] = useState(spec.collapsed);
  const [execState, setExecState] = useState<'idle' | 'running'>('idle');
  const [execMessage, setExecMessage] = useState('');
  const [execFailed, setExecFailed] = useState(false);
  const [execScript, setExecScript] = useState<string | undefined>();
  const [promptTool, setPromptTool] = useState<Tool | null>(null);
  const [pipelinePrompt, setPipelinePrompt] = useState<{ pipeline: PipelineDef; params: PipelineRequiredParam[] } | null>(null);
  const [openWith, setOpenWith] = useState<{ toolId: string; options: { label: string; command: string }[] } | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [editDraft, setEditDraft] = useState('');
  const [actionKey, setActionKey] = useState<'save-entity' | 'resync' | null>(null);
  const [resyncDiff, setResyncDiff] = useState<{ next: EmbedSpec; diff: ForkDiffResult } | null>(null);
  const [structEdit, setStructEdit] = useState<EmbedEntity | null>(null);

  // 引用态：加载实体（派生态不发请求，直接用快照）
  useEffect(() => {
    if (isFork) return;
    let alive = true;
    setRemoteStatus('loading');
    setRemoteEntity(null);
    loadEmbedEntity(spec)
      .then((result) => {
        if (!alive) return;
        if (!result) {
          setRemoteStatus('notfound');
          return;
        }
        setRemoteEntity(result);
        setRemoteStatus('ready');
      })
      .catch((err) => {
        if (alive) setRemoteStatus(isNotFoundError(err) ? 'notfound' : 'error');
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec.kind, spec.id, spec.name, isFork]);

  // 派生态：来源实体是否已更新（只做轻提示，失败静默）
  useEffect(() => {
    if (!isFork || !spec.origin || !spec.forkedAt) {
      setOriginUpdated(false);
      return;
    }
    let alive = true;
    const origin = spec.origin;
    const forkedAt = spec.forkedAt;
    embedLoader
      .loadEntityById(spec.kind, origin)
      .then((res) => {
        if (!alive) return;
        const updatedAt = res.kind === 'tool' ? res.tool.updatedAt : res.pipeline.updatedAt;
        setOriginUpdated(Boolean(updatedAt && forkedAt && updatedAt > forkedAt));
      })
      .catch(() => {
        if (alive) setOriginUpdated(false);
      });
    return () => {
      alive = false;
    };
  }, [isFork, spec.kind, spec.origin, spec.forkedAt]);

  const status: LoadStatus = isFork ? (spec.broken || !localEntity ? 'broken' : 'ready') : remoteStatus;
  const activeEntity: EmbedEntity | null = isFork ? localEntity : remoteEntity;

  const retry = () => {
    embedLoader.clear();
    if (isFork) return;
    setRemoteStatus('loading');
    setRemoteEntity(null);
    loadEmbedEntity(spec)
      .then((result) => {
        if (!result) {
          setRemoteStatus('notfound');
          return;
        }
        setRemoteEntity(result);
        setRemoteStatus('ready');
      })
      .catch((err) => setRemoteStatus(isNotFoundError(err) ? 'notfound' : 'error'));
  };

  /** 轮询真实执行结果：启动成功不等于执行完成 */
  const pollRun = (runId: string) => {
    const startedAt = Date.now();
    const nextInterval = () => (Date.now() - startedAt < 30_000 ? 2000 : 10000);
    const tick = async () => {
      try {
        const rec = await api.get<ToolRunRecord>(`/api/tools/runs/${runId}`, { noRetry: true });
        if (rec.status === 'running') {
          setTimeout(() => void tick(), nextInterval());
          return;
        }
        if (rec.status === 'failed') {
          setExecFailed(true);
          setExecMessage(t('embed.execFailed', { message: translateSys(rec.error ?? '') || t('tools.execFailedStatus') }));
          setExecScript(rec.script);
        } else {
          setExecFailed(false);
          setExecMessage(t('embed.executed'));
          setExecScript(undefined);
        }
      } catch {
        /* 记录过期或服务重启：停止轮询 */
      }
    };
    setTimeout(() => void tick(), 1000);
  };

  const execTool = async (tool: Tool, args?: Record<string, string>) => {
    setExecState('running');
    setExecMessage('');
    setExecFailed(false);
    setExecScript(undefined);
    try {
      const res = await api.post<ExecuteResponse>(
        `/api/tools/${tool.id}/execute`,
        args ? { args } : undefined,
        { noRetry: true },
      );
      if (res.needsOpenWith && res.openWithOptions) {
        setOpenWith({ toolId: tool.id, options: res.openWithOptions });
      }
      if (res.ok === false) {
        setExecFailed(true);
        setExecMessage(translateSys(res.message) || res.message);
        setExecScript(res.script);
      } else if (res.runId) {
        setExecMessage(t('embed.executing'));
        pollRun(res.runId);
      } else {
        setExecMessage(t('embed.executed'));
      }
    } catch (e) {
      setExecFailed(true);
      setExecMessage(t('embed.execFailed', { message: (e as Error).message }));
    } finally {
      setExecState('idle');
    }
  };

  const execPipeline = async (pipeline: PipelineDef, args?: Record<string, string>) => {
    setExecState('running');
    setExecMessage('');
    setExecFailed(false);
    try {
      const res = await api.post<{ runId: string }>(`/api/pipelines/${pipeline.id}/execute`, { args: args ?? {} });
      navigate(`/pipelines/${pipeline.id}/runs/${res.runId}`);
    } catch (e) {
      setExecFailed(true);
      setExecMessage(t('embed.execFailed', { message: (e as Error).message }));
    } finally {
      setExecState('idle');
    }
  };

  const execute = async () => {
    if (!activeEntity) return;
    // 派生卡片不提供卡片内执行，统一由笔记执行面板 / 执行单元按钮（走笔记执行会话 + 风险确认）
    if (isFork) return;
    if (activeEntity.kind === 'tool') {
      const tool = activeEntity.tool;
      if (tool.type === 'command' && userParamsOf(tool).length > 0) {
        setPromptTool(tool);
        return;
      }
      await execTool(tool);
      return;
    }
    const pipeline = activeEntity.pipeline;
    if (!pipeline.steps || pipeline.steps.length === 0) {
      setExecFailed(true);
      setExecMessage(t('embed.noSteps'));
      return;
    }
    try {
      const params = await api.get<PipelineRequiredParam[]>(`/api/pipelines/${pipeline.id}/params`);
      if (params.length > 0) {
        setPipelinePrompt({ pipeline, params });
        return;
      }
      await execPipeline(pipeline, {});
    } catch (e) {
      setExecFailed(true);
      setExecMessage(t('embed.execFailed', { message: (e as Error).message }));
    }
  };

  const openStructEdit = () => {
    if (!activeEntity || !onSaveSpec) return;
    if (activeEntity.kind === 'tool' && activeEntity.tool.type !== 'command') return;
    setStructEdit(activeEntity);
  };

  const restoreAsReference = () => {
    if (!onSaveSpec) return;
    if (!window.confirm(t('embed.restoreConfirm'))) return;
    onSaveSpec(restoreRefSpec(spec));
  };

  /** 另存为实体：按当前快照创建新实体（重名追加 " (2)"），成功后围栏改回引用新实体 */
  const saveAsEntity = async () => {
    if (!activeEntity || !onSaveSpec || actionKey) return;
    setActionKey('save-entity');
    try {
      if (activeEntity.kind === 'tool') {
        const list = await api.get<Tool[]>('/api/tools');
        const name = uniqueEntityName(activeEntity.tool.name, list.map((item) => item.name));
        const created = await api.post<Tool>('/api/tools', toolCreatePayload(activeEntity.tool, name));
        onSaveSpec({
          kind: 'tool',
          id: created.id,
          name: created.name,
          executable: spec.executable,
          collapsed: spec.collapsed,
        });
        notify(t('embed.saveAsEntityDone', { name: created.name }), 'success');
      } else {
        const list = await api.get<PipelineDef[]>('/api/pipelines');
        const name = uniqueEntityName(activeEntity.pipeline.name, list.map((item) => item.name));
        const created = await api.post<PipelineDef>(
          '/api/pipelines',
          pipelineCreatePayload(activeEntity.pipeline, name),
        );
        onSaveSpec({
          kind: 'pipeline',
          id: created.id,
          name: created.name,
          executable: spec.executable,
          collapsed: spec.collapsed,
        });
        notify(t('embed.saveAsEntityDone', { name: created.name }), 'success');
      }
    } catch (e) {
      notify(t('common.opFailed', { message: (e as Error).message }), 'error');
    } finally {
      setActionKey(null);
    }
  };

  /** 重新同步：拉来源实体当前定义 → 与本地副本比较 → 弹出只读差异预览 → 确认后覆盖（保留单元 id） */
  const resyncFromOrigin = async () => {
    if (!onSaveSpec || actionKey) return;
    const origin = spec.origin ?? spec.id;
    if (!origin) return;
    setActionKey('resync');
    try {
      const unit = spec.unit ?? newUnitId();
      let next: EmbedSpec;
      if (spec.kind === 'tool') {
        const tool = await api.get<Tool>(`/api/tools/${origin}`, { noRetry: true });
        next = {
          kind: 'tool',
          id: tool.id,
          name: tool.name,
          executable: spec.executable,
          collapsed: spec.collapsed,
          mode: 'fork',
          unit,
          origin: tool.id,
          originName: tool.name,
          forkedAt: Date.now(),
          snapshot: { v: EMBED_SNAPSHOT_VERSION, kind: 'tool', tool: forkToolSnapshot(tool) },
        };
      } else {
        const pipeline = await api.get<PipelineDef>(`/api/pipelines/${origin}`, { noRetry: true });
        next = {
          kind: 'pipeline',
          id: pipeline.id,
          name: pipeline.name,
          executable: spec.executable,
          collapsed: spec.collapsed,
          mode: 'fork',
          unit,
          origin: pipeline.id,
          originName: pipeline.name,
          forkedAt: Date.now(),
          snapshot: { v: EMBED_SNAPSHOT_VERSION, kind: 'pipeline', pipeline: forkPipelineSnapshot(pipeline) },
        };
      }
      const diff = diffForkSnapshots(spec.snapshot, next.snapshot!);
      if (diff.unchanged) {
        notify(t('embed.resyncNoChange'), 'info');
        return;
      }
      setResyncDiff({ next, diff });
    } catch (e) {
      const err = e as { status?: number; message?: string };
      notify(
        err.status === 404 ? t('embed.resyncMissing') : t('common.opFailed', { message: err.message ?? '' }),
        'error',
      );
    } finally {
      setActionKey(null);
    }
  };

  /** 确认用来源实体覆盖本地副本（差异预览后） */
  const confirmResync = () => {
    if (!resyncDiff || !onSaveSpec) return;
    onSaveSpec(resyncDiff.next);
    setResyncDiff(null);
    notify(t('embed.resyncDone'), 'success');
  };

  const title = activeEntity
    ? activeEntity.kind === 'tool'
      ? activeEntity.tool.name
      : activeEntity.pipeline.name
    : spec.name ?? spec.originName ?? spec.id ?? spec.unit ?? '';

  const description = activeEntity
    ? activeEntity.kind === 'tool'
      ? activeEntity.tool.description
      : activeEntity.pipeline.description
    : '';
  // 自由文本覆盖只适用于引用态；派生内容走结构化快照
  const customContent = isFork ? '' : (spec.content?.trim() ?? '');
  const canAdjust =
    editable &&
    Boolean(onSaveSpec) &&
    !spec.broken &&
    status === 'ready' &&
    Boolean(activeEntity) &&
    (activeEntity?.kind === 'pipeline' ||
      (activeEntity?.kind === 'tool' && activeEntity.tool.type === 'command'));
  const busy = execState === 'running';

  return (
    <div className="embed-card" data-embed-depth="1" data-embed-mode={isFork ? 'fork' : 'ref'}>
      <div
        className="embed-card-head"
        role="button"
        tabIndex={0}
        aria-expanded={!collapsed}
        onClick={() => setCollapsed((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setCollapsed((v) => !v);
          }
        }}
      >
        <span className="embed-card-icon">
          {spec.kind === 'tool' ? <IconTools size={15} /> : <IconPipelines size={15} />}
        </span>
        <span className="embed-card-title">{title}</span>
        <span className={`embed-card-kind kind-${spec.kind}`}>
          {spec.kind === 'tool' ? t('embed.typeTool') : t('embed.typePipeline')}
        </span>
        {!isFork && remoteEntity?.ambiguous && <span className="embed-ambiguous-badge">{t('embed.ambiguousName')}</span>}
        {isFork && !spec.broken && (
          <span className="embed-fork-badge">
            {t('embed.localCopyBadge', { source: spec.originName ?? spec.origin ?? '' })}
          </span>
        )}
        {isFork && spec.broken && <span className="embed-broken-badge">{t('embed.localBrokenBadge')}</span>}
        {isFork && originUpdated && !spec.broken && (
          <span className="embed-updated-badge">{t('embed.originUpdated')}</span>
        )}
        {customContent && <span className="embed-local-badge">{t('embed.localEdited')}</span>}
        {allowExecute && spec.executable && status === 'ready' && !isFork && (
          <button
            className="embed-exec-btn"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              void execute();
            }}
          >
            <IconPlay size={13} />
            {busy ? t('embed.executing') : t('common.execute')}
          </button>
        )}
        <span className="embed-card-arrow">
          {collapsed ? <IconChevronDown size={15} /> : <IconChevronUp size={15} />}
        </span>
      </div>

        {(canAdjust || (editable && onSaveContent && !isFork) || (editable && onSaveSpec && isFork)) && (
        <div className="embed-card-actions">
          {canAdjust && (
            <button
              type="button"
              className="embed-card-action"
              aria-label={t('embed.adjust')}
              data-tip={t('embed.adjust')}
              onClick={(e) => {
                e.stopPropagation();
                openStructEdit();
              }}
            >
              <IconSliders size={14} />
            </button>
          )}
          {editable && onSaveContent && !isFork && (
            <button
              type="button"
              className="embed-card-action"
              aria-label={t('embed.editContent')}
              data-tip={t('embed.editContent')}
              onClick={(e) => {
                e.stopPropagation();
                setEditDraft(spec.content?.trim() || (activeEntity ? materializeEntityContent(activeEntity, t) : ''));
                setEditOpen(true);
              }}
            >
              <IconEdit size={14} />
            </button>
          )}
          {editable && onSaveSpec && isFork && !spec.broken && (
            <>
              <button
                type="button"
                className="embed-card-action"
                disabled={actionKey !== null}
                aria-label={actionKey === 'save-entity' ? t('common.saving') : t('embed.saveAsEntity')}
                data-tip={actionKey === 'save-entity' ? t('common.saving') : t('embed.saveAsEntity')}
                onClick={(e) => {
                  e.stopPropagation();
                  void saveAsEntity();
                }}
              >
                <IconSave size={14} />
              </button>
              <button
                type="button"
                className="embed-card-action"
                disabled={actionKey !== null}
                aria-label={actionKey === 'resync' ? t('common.saving') : t('embed.resync')}
                data-tip={actionKey === 'resync' ? t('common.saving') : t('embed.resync')}
                onClick={(e) => {
                  e.stopPropagation();
                  void resyncFromOrigin();
                }}
              >
                <IconRefresh size={14} />
              </button>
            </>
          )}
          {editable && onSaveSpec && isFork && (
            <button
              type="button"
              className="embed-card-action danger"
              disabled={actionKey !== null}
              aria-label={t('embed.restore')}
              data-tip={t('embed.restore')}
              onClick={(e) => {
                e.stopPropagation();
                restoreAsReference();
              }}
            >
              <IconUndo size={14} />
            </button>
          )}
        </div>
        )}

      {!collapsed && (
        <div className="embed-card-body">
          {isFork ? (
            spec.broken || !activeEntity ? (
              <div className="embed-card-broken">
                <div className="field-hint">{t('embed.localBroken')}</div>
              </div>
            ) : (
              <>
                {description?.trim() && (
                  <div className="embed-card-desc">
                    <MarkdownBlock
                      text={activeEntity.kind === 'pipeline' ? stripStepMarkers(description) : description}
                    />
                  </div>
                )}
                <EntityReadonly entity={activeEntity} />
              </>
            )
          ) : customContent ? (
            <>
              <div className="embed-card-custom">
                <MarkdownBlock text={customContent} />
              </div>
              {status === 'notfound' && <div className="field-hint">{t('embed.notFound')}</div>}
            </>
          ) : (
            <>
              {status === 'loading' && <EmbedFallback kind="loading" />}
              {status === 'notfound' && <EmbedFallback kind="notfound" />}
              {status === 'error' && <EmbedFallback kind="error" onRetry={retry} />}
              {status === 'ready' && remoteEntity && (
                <>
                  {description?.trim() && (
                    <div className="embed-card-desc">
                      <MarkdownBlock
                        text={remoteEntity.kind === 'pipeline' ? stripStepMarkers(description) : description}
                      />
                    </div>
                  )}
                  <EntityReadonly entity={remoteEntity} />
                </>
              )}
            </>
          )}
        </div>
      )}

      {execMessage && (
        <div className={execFailed ? 'embed-exec-msg error' : 'embed-exec-msg'}>{execMessage}</div>
      )}

      {execFailed && execScript && (
        <div className="embed-exec-script">
          <CodeBlock text={execScript} />
        </div>
      )}

      {promptTool && (
        <ParamPromptModal
          toolName={promptTool.name}
          params={userParamsOf(promptTool)}
          initial={(() => {
            try {
              return JSON.parse(localStorage.getItem(`wb:tool-params:${promptTool.id}`) ?? '{}') as Record<string, string>;
            } catch {
              return {};
            }
          })()}
          onSubmit={(values, remember) => {
            if (remember) {
              localStorage.setItem(`wb:tool-params:${promptTool.id}`, JSON.stringify(values));
            }
            const tool = promptTool;
            setPromptTool(null);
            void execTool(tool, values);
          }}
          onClose={() => setPromptTool(null)}
        />
      )}

      {pipelinePrompt && (
        <PipelineParamModal
          pipelineName={pipelinePrompt.pipeline.name}
          params={pipelinePrompt.params}
          onSubmit={(values) => {
            const pipeline = pipelinePrompt.pipeline;
            setPipelinePrompt(null);
            void execPipeline(pipeline, values);
          }}
          onClose={() => setPipelinePrompt(null)}
        />
      )}

      {openWith && (
        <OpenWithModal
          options={openWith.options}
          onChoose={async (command) => {
            await api.post(`/api/tools/${openWith.toolId}/open-with`, { openWith: command });
            setOpenWith(null);
          }}
          onClose={() => setOpenWith(null)}
        />
      )}

      {structEdit && (
        <ForkEditModal
          spec={spec}
          activeEntity={structEdit}
          title={title}
          onSave={(next) => onSaveSpec?.(next)}
          onClose={() => setStructEdit(null)}
        />
      )}

      {editOpen && (
        <div
          className="modal-overlay"
          onClick={(e) => {
            e.stopPropagation();
            setEditOpen(false);
          }}
        >
          <div className="modal embed-edit-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{t('embed.editTitle')} · {title}</h3>
              <button className="icon-btn" onClick={() => setEditOpen(false)} title={t('common.close')}>
                <IconClose size={18} />
              </button>
            </div>
            <div className="field-hint">{t('embed.editHint')}</div>
            <textarea
              className="embed-edit-textarea"
              value={editDraft}
              onChange={(e) => setEditDraft(e.target.value)}
              rows={14}
              spellCheck={false}
            />
            <div className="modal-actions">
              {customContent && (
                <button
                  type="button"
                  className="btn secondary"
                  onClick={() => {
                    setEditOpen(false);
                    onSaveContent?.(undefined);
                  }}
                >
                  {t('embed.resetContent')}
                </button>
              )}
              <button type="button" className="btn secondary" onClick={() => setEditOpen(false)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  setEditOpen(false);
                  onSaveContent?.(editDraft.trim() ? editDraft : undefined);
                }}
              >
                {t('common.save')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
