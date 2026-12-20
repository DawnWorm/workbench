import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { PipelineDef, PipelineRequiredParam, RiskLevel, Tool, ToolParam } from '@workbench/shared';
import { api } from '../../api/client';
import { useToolRunning } from '../../api/useToolRunning';
import { translateSys, useI18n } from '../../i18n';
import { stripStepMarkers } from '../../pipeline/step-markdown';
import {
  IconClose,
  IconEdit,
  IconExternal,
  IconHistory,
  IconPipelines,
  IconPin,
  IconPlay,
  IconRocket,
  IconStar,
  IconTools,
} from '../Icons';
import { EnhancedMarkdown } from '../markdown/EnhancedMarkdown';
import { EntityReadonly } from '../markdown/EntityReadonly';
import { EmbedFallback } from '../markdown/EmbedFallback';
import { embedLoader, isNotFoundError, loadEntityById, type EmbedEntity } from '../markdown/embedLoader';
import { OpenWithModal } from '../OpenWithModal';
import { ParamPromptModal } from '../runtime/ParamPromptModal';
import { PipelineParamModal } from '../runtime/PipelineParamModal';
import { loadToolParamValues, saveParamValues } from '../runtime/paramMemory';
import { RiskConfirmHost, useRiskConfirm } from '../RiskConfirmHost';
import { notify } from '../NoticeHost';
import { PipelineRunHistory } from './PipelineRunHistory';
import { ToolRunHistory } from './ToolRunHistory';

interface ExecuteResponse {
  ok: boolean;
  message: string;
  needsOpenWith?: boolean;
  openWithOptions?: { label: string; command: string }[];
}

/** 是否有引用的工具已被删除（与列表页执行校验一致） */
function hasMissingTool(p: PipelineDef): boolean {
  return (p.steps ?? []).some((s) => (s.scripts ?? []).some((sc) => sc.source === 'tool' && sc.available === false));
}

/** 实体预览弹窗：Markdown 描述（支持嵌入）+ 只读步骤脚本 + 图标化操作栏（编辑/执行/执行记录） */
export function EntityPreviewModal({
  open,
  kind,
  entityId,
  onClose,
  onOpenEditor,
}: {
  open: boolean;
  kind: 'tool' | 'pipeline';
  entityId: string;
  onClose: () => void;
  /** 工具：在编辑页打开（由列表页提供打开编辑表单的能力） */
  onOpenEditor?: (tool: Tool) => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  // app 类型工具的运行状态：已运行时禁用「打开应用」，与工具列表行为一致
  const { statuses: runningMap, refresh: refreshRunning } = useToolRunning();
  const [status, setStatus] = useState<'loading' | 'ready' | 'notfound' | 'error'>('loading');
  const [entity, setEntity] = useState<EmbedEntity | null>(null);
  const [actionError, setActionError] = useState('');
  const [openWith, setOpenWith] = useState<{ toolId: string; options: { label: string; command: string }[] } | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [paramList, setParamList] = useState<PipelineRequiredParam[] | null>(null);
  const [executing, setExecuting] = useState(false);
  // 命令工具执行：用户参数弹窗与风险确认
  const [toolPromptParams, setToolPromptParams] = useState<ToolParam[] | null>(null);
  const [runningTool, setRunningTool] = useState(false);
  const riskConfirm = useRiskConfirm();

  const load = () => {
    setStatus('loading');
    setEntity(null);
    loadEntityById(kind, entityId)
      .then((result) => {
        setEntity(result);
        setStatus('ready');
      })
      .catch((err) => setStatus(isNotFoundError(err) ? 'notfound' : 'error'));
  };

  useEffect(() => {
    if (open) {
      setActionError('');
      setShowHistory(false);
      setParamList(null);
      load();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, kind, entityId]);

  if (!open) return null;

  const retry = () => {
    embedLoader.clear();
    load();
  };

  const tool = entity?.kind === 'tool' ? entity.tool : null;
  const pipeline = entity?.kind === 'pipeline' ? entity.pipeline : null;
  const name = tool?.name ?? pipeline?.name ?? '';
  const description = tool?.description ?? pipeline?.description ?? '';
  const risk = tool?.risk ?? pipeline?.risk;
  const category = tool?.category ?? pipeline?.category;
  const pinned = tool?.pinned ?? pipeline?.pinned;
  const favorite = tool?.favorite ?? pipeline?.favorite;

  const riskLabel = (r: RiskLevel) =>
    r === 'high' ? t('tools.riskHigh') : r === 'medium' ? t('tools.riskMedium') : t('tools.riskLow');

  const openEditor = () => {
    if (kind === 'pipeline') {
      onClose();
      navigate(`/pipelines/${entityId}/edit`);
      return;
    }
    if (tool && onOpenEditor) {
      onOpenEditor(tool);
      return;
    }
    onClose();
    navigate('/tools');
  };

  const openTool = async (target: Tool) => {
    setActionError('');
    try {
      const res = await api.post<ExecuteResponse>(`/api/tools/${target.id}/execute`, undefined, { noRetry: true });
      if (res.needsOpenWith && res.openWithOptions) {
        setOpenWith({ toolId: target.id, options: res.openWithOptions });
      } else if (res.ok === false) {
        setActionError(translateSys(res.message) || res.message);
      } else if (target.type === 'app') {
        // 应用启动需要时间：稍后刷新运行状态，使按钮切换为「已打开」
        setTimeout(() => void refreshRunning(), 1200);
      }
    } catch (e) {
      setActionError((e as Error).message);
    }
  };

  /** 命令工具：真正执行（参数已收集 / 风险已确认后） */
  const runCommandTool = async (target: Tool, args?: Record<string, string>) => {
    setActionError('');
    setRunningTool(true);
    try {
      const res = await api.post<ExecuteResponse>(`/api/tools/${target.id}/execute`, args ? { args } : undefined, { noRetry: true });
      if (res.ok === false) {
        setActionError(translateSys(res.message) || res.message);
      } else {
        notify(`${target.name}: ${t('common.executeDone')}`, 'success');
      }
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setRunningTool(false);
    }
  };

  /** 命令工具执行入口：有 user 参数先弹窗，再风险确认后执行 */
  const executeCommandTool = (target: Tool) => {
    const ask = (target.command?.params ?? []).filter((p) => p.mode === 'user');
    if (ask.length) {
      setToolPromptParams(ask);
      return;
    }
    riskConfirm.ask({
      name: target.name,
      risk: target.risk,
      detail: t('embed.typeTool'),
      onConfirm: () => runCommandTool(target),
    });
  };

  const doRunPipeline = async (target: PipelineDef, args: Record<string, string>) => {
    setActionError('');
    setExecuting(true);
    try {
      const res = await api.post<{ runId: string }>(`/api/pipelines/${target.id}/execute`, { args });
      onClose();
      navigate(`/pipelines/${target.id}/runs/${res.runId}`);
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setExecuting(false);
    }
  };

  const runPipeline = async () => {
    if (!pipeline || executing) return;
    setActionError('');
    if (hasMissingTool(pipeline)) {
      notify(t('pipelines.toolMissingWarn'), 'warning');
      return;
    }
    if (!pipeline.steps || pipeline.steps.length === 0) {
      notify(t('pipelines.noStepsWarn'), 'warning');
      return;
    }
    try {
      const list = await api.get<PipelineRequiredParam[]>(`/api/pipelines/${pipeline.id}/params`);
      if (list.length > 0) {
        setParamList(list);
        return;
      }
      await doRunPipeline(pipeline, {});
    } catch (e) {
      setActionError((e as Error).message);
    }
  };

  const appRunning = tool ? Boolean(runningMap[tool.id]) : false;

  return (
    <div className="modal-overlay">
      <div className="modal modal-lg" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>
            {t('preview.title')}
            {name ? ` · ${name}` : ''}
          </h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <IconClose size={18} />
          </button>
        </div>

        {status === 'loading' && <EmbedFallback kind="loading" />}
        {status === 'notfound' && <EmbedFallback kind="notfound" />}
        {status === 'error' && <EmbedFallback kind="error" onRetry={retry} />}

        {status === 'ready' && entity && (
          <>
            <div className="entity-preview-bar">
              <div className="entity-preview-meta">
                <span className="type-chip">
                  {kind === 'tool' ? <IconTools size={12} /> : <IconPipelines size={12} />}
                  {kind === 'tool' ? t('embed.typeTool') : t('embed.typePipeline')}
                </span>
                {category && <span className="entity-preview-chip">{category}</span>}
                {risk && (
                  <span className={`flag flag-risk risk-${risk}`}>
                    <span className="risk-dot" /> {riskLabel(risk)}
                  </span>
                )}
                {pinned && (
                  <span className="flag flag-pin">
                    <IconPin size={12} /> {t('common.pin')}
                  </span>
                )}
                {favorite && (
                  <span className="flag flag-fav">
                    <IconStar size={12} /> {t('common.favorite')}
                  </span>
                )}
              </div>

              <div className="entity-preview-actions">
              <button
                className="btn secondary small icon"
                onClick={openEditor}
                title={t('preview.openInEditor')}
                aria-label={t('preview.openInEditor')}
              >
                <IconEdit size={15} />
              </button>
              {kind === 'pipeline' && (
                <button
                  className="btn secondary small icon"
                  onClick={() => setShowHistory(true)}
                  title={t('pipelineRun.history')}
                  aria-label={t('pipelineRun.history')}
                >
                  <IconHistory size={15} />
                </button>
              )}
              {kind === 'tool' && tool?.type === 'command' && (
                <button
                  className="btn secondary small icon"
                  onClick={() => setShowHistory(true)}
                  title={t('toolRun.history')}
                  aria-label={t('toolRun.history')}
                >
                  <IconHistory size={15} />
                </button>
              )}
              {kind === 'pipeline' && (
                <button
                  className="btn primary small icon"
                  onClick={() => void runPipeline()}
                  title={t('preview.runPipeline')}
                  aria-label={t('preview.runPipeline')}
                  disabled={executing}
                >
                  <IconPlay size={15} />
                </button>
              )}
              {tool?.type === 'command' && (
                <button
                  className="btn primary small icon"
                  onClick={() => executeCommandTool(tool)}
                  title={t('common.execute')}
                  aria-label={t('common.execute')}
                  disabled={runningTool}
                >
                  <IconPlay size={15} />
                </button>
              )}
              {tool?.type === 'file' && tool.file?.path && (
                <button
                  className="btn secondary small icon"
                  onClick={() => void openTool(tool)}
                  title={t('preview.openFile')}
                  aria-label={t('preview.openFile')}
                >
                  <IconExternal size={15} />
                </button>
              )}
              {tool?.type === 'bookmark' && tool.bookmark?.url && (
                <button
                  className="btn secondary small icon"
                  onClick={() => void openTool(tool)}
                  title={t('preview.openUrl')}
                  aria-label={t('preview.openUrl')}
                >
                  <IconExternal size={15} />
                </button>
              )}
              {tool?.type === 'app' && tool.app?.appId && (
                <button
                  className="btn secondary small icon"
                  onClick={() => void openTool(tool)}
                  title={appRunning ? t('common.opened') : t('preview.openApp')}
                  aria-label={appRunning ? t('common.opened') : t('preview.openApp')}
                  disabled={appRunning}
                >
                  <IconRocket size={15} />
                </button>
              )}
              </div>
            </div>

            {actionError && <div className="form-error">{actionError}</div>}

            <div className="preview-section">
              <div className="preview-section-title">{t('preview.descriptionSection')}</div>
              <div className="entity-preview-desc">
                {description.trim() ? (
                  <EnhancedMarkdown
                    text={entity.kind === 'pipeline' ? stripStepMarkers(description) : description}
                    allowExecute
                  />
                ) : (
                  <div className="embed-card-empty">{t('preview.emptyDescription')}</div>
                )}
              </div>
            </div>

            <div className="preview-section">
              {status === 'ready' && entity && (
                <div className="preview-section-title">
                  {entity.kind === 'tool' ? t('embed.typeTool') : t('embed.typePipeline')}
                  {' · '}{t('embed.steps')}
                </div>
              )}
              <EntityReadonly entity={entity} />
            </div>
          </>
        )}

        <div className="modal-footer">
          <button className="btn secondary" onClick={onClose}>
            {t('preview.close')}
          </button>
        </div>
      </div>

      {showHistory && kind === 'pipeline' && (
        <div className="modal-overlay">
          <div className="modal exec-history-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{t('pipelineRun.history')}</h3>
              <button className="icon-btn" onClick={() => setShowHistory(false)} title={t('common.close')}>
                <IconClose size={18} />
              </button>
            </div>
            <PipelineRunHistory pipelineId={entityId} hideTitle />
          </div>
        </div>
      )}

      {showHistory && kind === 'tool' && tool?.type === 'command' && (
        <div className="modal-overlay">
          <div className="modal exec-history-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{t('toolRun.history')}</h3>
              <button className="icon-btn" onClick={() => setShowHistory(false)} title={t('common.close')}>
                <IconClose size={18} />
              </button>
            </div>
            <ToolRunHistory toolId={entityId} hideTitle />
          </div>
        </div>
      )}

      {paramList && pipeline && (
        <PipelineParamModal
          pipelineName={pipeline.name}
          params={paramList}
          onSubmit={(values) => {
            const target = pipeline;
            setParamList(null);
            void doRunPipeline(target, values);
          }}
          onClose={() => setParamList(null)}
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

      {toolPromptParams && tool && (
        <ParamPromptModal
          toolName={tool.name}
          params={toolPromptParams}
          initial={loadToolParamValues(tool.id)}
          onSubmit={(values, remember) => {
            saveParamValues(tool.id, values, remember);
            const target = tool;
            setToolPromptParams(null);
            riskConfirm.ask({
              name: target.name,
              risk: target.risk,
              detail: t('embed.typeTool'),
              onConfirm: () => runCommandTool(target, values),
            });
          }}
          onClose={() => setToolPromptParams(null)}
        />
      )}

      <RiskConfirmHost request={riskConfirm.request} onClose={riskConfirm.close} />
    </div>
  );
}
