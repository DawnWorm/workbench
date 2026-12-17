import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { PipelineDef, PipelineRequiredParam, Tool, ToolRunRecord } from '@workbench/shared';
import { api } from '../../api/client';
import { translateSys, useI18n } from '../../i18n';
import { IconChevronDown, IconChevronUp, IconPipelines, IconPlay, IconTools } from '../Icons';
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

/** 嵌入实体卡片：只读、按名称折叠、按围栏开关提供执行入口 */
export function EmbeddedEntityCard({ spec, allowExecute }: { spec: EmbedSpec; allowExecute: boolean }) {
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
        <span className="embed-card-kind">
          {spec.kind === 'tool' ? t('embed.typeTool') : t('embed.typePipeline')}
        </span>
        {entity?.ambiguous && <span className="embed-ambiguous-badge">{t('embed.ambiguousName')}</span>}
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
        <span className="embed-card-arrow">
          {collapsed ? <IconChevronDown size={15} /> : <IconChevronUp size={15} />}
        </span>
      </div>

      {!collapsed && (
        <div className="embed-card-body">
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
    </div>
  );
}
