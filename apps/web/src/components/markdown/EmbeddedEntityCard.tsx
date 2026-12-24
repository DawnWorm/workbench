import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { PipelineDef, PipelineRequiredParam, Tool, ToolRunRecord } from '@workbench/shared';
import { api } from '../../api/client';
import { translateSys, useI18n } from '../../i18n';
import { IconChevronDown, IconChevronUp, IconClose, IconEdit, IconPipelines, IconPlay, IconTools } from '../Icons';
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
import type { EmbedSpec } from './embedParser';

interface ExecuteResponse {
  ok: boolean;
  message: string;
  needsOpenWith?: boolean;
  openWithOptions?: { label: string; command: string }[];
  runId?: string;
  script?: string;
}

type LoadStatus = 'loading' | 'ready' | 'notfound' | 'error';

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
      const command = script.source === 'inline' ? script.step?.command?.trim() : '';
      if (command) out.push('', '```', command, '```', '');
    }
  }
  return out.join('\n').trim();
}

/** 嵌入实体卡片：只读、按名称折叠、按围栏开关提供执行入口；编辑态支持本地二次编辑内容 */
export function EmbeddedEntityCard({
  spec,
  allowExecute,
  editable = false,
  onSaveContent,
}: {
  spec: EmbedSpec;
  allowExecute: boolean;
  /** 笔记编辑态：允许在笔记内二次编辑嵌入内容（不影响原实体） */
  editable?: boolean;
  /** 保存本地内容；传 undefined 表示恢复实体原始内容 */
  onSaveContent?: (content: string | undefined) => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [entity, setEntity] = useState<EmbedEntity | null>(null);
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

  const load = () => {
    setStatus('loading');
    setEntity(null);
    loadEmbedEntity(spec)
      .then((result) => {
        if (!result) {
          setStatus('notfound');
          return;
        }
        setEntity(result);
        setStatus('ready');
      })
      .catch((err) => setStatus(isNotFoundError(err) ? 'notfound' : 'error'));
  };

  useEffect(load, [spec.kind, spec.id, spec.name]);

  const retry = () => {
    embedLoader.clear();
    load();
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
    if (!entity) return;
    if (entity.kind === 'tool') {
      const tool = entity.tool;
      if (tool.type === 'command' && userParamsOf(tool).length > 0) {
        setPromptTool(tool);
        return;
      }
      await execTool(tool);
      return;
    }
    const pipeline = entity.pipeline;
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

  const title = entity
    ? entity.kind === 'tool'
      ? entity.tool.name
      : entity.pipeline.name
    : spec.name ?? spec.id ?? '';

  const description = entity
    ? entity.kind === 'tool'
      ? entity.tool.description
      : entity.pipeline.description
    : '';
  const customContent = spec.content?.trim() ?? '';

  return (
    <div className="embed-card" data-embed-depth="1">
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
        {entity?.ambiguous && <span className="embed-ambiguous-badge">{t('embed.ambiguousName')}</span>}
        {customContent && <span className="embed-local-badge">{t('embed.localEdited')}</span>}
        {allowExecute && spec.executable && status === 'ready' && (
          <button
            className="embed-exec-btn"
            disabled={execState === 'running'}
            onClick={(e) => {
              e.stopPropagation();
              void execute();
            }}
          >
            <IconPlay size={13} />
            {execState === 'running' ? t('embed.executing') : t('common.execute')}
          </button>
        )}
        {editable && onSaveContent && (
          <button
            type="button"
            className="embed-card-edit"
            title={t('embed.editContent')}
            aria-label={t('embed.editContent')}
            onClick={(e) => {
              e.stopPropagation();
              setEditDraft(spec.content?.trim() || (entity ? materializeEntityContent(entity, t) : ''));
              setEditOpen(true);
            }}
          >
            <IconEdit size={13} />
          </button>
        )}
        <span className="embed-card-arrow">
          {collapsed ? <IconChevronDown size={15} /> : <IconChevronUp size={15} />}
        </span>
      </div>

      {!collapsed && (
        <div className="embed-card-body">
          {customContent ? (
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
              {status === 'ready' && entity && (
                <>
                  {description?.trim() && (
                    <div className="embed-card-desc">
                      <MarkdownBlock
                        text={entity.kind === 'pipeline' ? stripStepMarkers(description) : description}
                      />
                    </div>
                  )}
                  <EntityReadonly entity={entity} />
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
