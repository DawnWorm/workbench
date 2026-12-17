import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { RiskLevel, Tool } from '@workbench/shared';
import { api } from '../../api/client';
import { useToolRunning } from '../../api/useToolRunning';
import { translateSys, useI18n } from '../../i18n';
import { stripStepMarkers } from '../../pipeline/step-markdown';
import {
  IconClose,
  IconEdit,
  IconFile,
  IconPipelines,
  IconPin,
  IconRocket,
  IconStar,
  IconTools,
} from '../Icons';
import { EnhancedMarkdown } from '../markdown/EnhancedMarkdown';
import { EntityReadonly } from '../markdown/EntityReadonly';
import { EmbedFallback } from '../markdown/EmbedFallback';
import { embedLoader, isNotFoundError, loadEntityById, type EmbedEntity } from '../markdown/embedLoader';
import { OpenWithModal } from '../OpenWithModal';

interface ExecuteResponse {
  ok: boolean;
  message: string;
  needsOpenWith?: boolean;
  openWithOptions?: { label: string; command: string }[];
}

/** 实体预览弹窗：Markdown 描述（支持嵌入）+ 只读步骤脚本 + 跳转/打开入口（无执行按钮） */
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
              <button className="btn small secondary" onClick={openEditor}>
                <IconEdit size={14} /> {t('preview.openInEditor')}
              </button>
              {tool?.type === 'file' && tool.file?.path && (
                <button className="btn small secondary" onClick={() => void openTool(tool)}>
                  <IconFile size={14} /> {t('preview.openFile')}
                </button>
              )}
              {tool?.type === 'app' && tool.app?.appId && (
                <button
                  className="btn small secondary"
                  onClick={() => void openTool(tool)}
                  disabled={appRunning}
                >
                  <IconRocket size={14} /> {appRunning ? t('common.opened') : t('preview.openApp')}
                </button>
              )}
            </div>

            {actionError && <div className="form-error">{actionError}</div>}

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

            <EntityReadonly entity={entity} />
          </>
        )}

        <div className="modal-footer">
          <button className="btn secondary" onClick={onClose}>
            {t('preview.close')}
          </button>
        </div>
      </div>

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
