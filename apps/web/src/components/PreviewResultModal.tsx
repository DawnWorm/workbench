import { useState, type MouseEvent } from 'react';
import type { PreviewResult, PreviewScriptResult } from '@workbench/shared';
import { translateSys, useI18n } from '../i18n';
import { IconClose, IconLog } from './Icons';
import { LogPopover, type LogPopoverAnchor } from './LogPopover';

interface LogTarget {
  key: string;
  title: string;
  anchor: LogPopoverAnchor;
  script: PreviewScriptResult;
  error?: string;
}

/**
 * 预执行结果弹窗（流水线草稿 / 工具草稿共用）。
 * 预执行在本机真实执行、不隔离环境、不写执行记录，弹窗内固定提示。
 */
export function PreviewResultModal({
  result,
  running,
  error,
  onClose,
}: {
  result: PreviewResult | null;
  running: boolean;
  error?: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [logTarget, setLogTarget] = useState<LogTarget | null>(null);
  const statusLabel = (status: 'succeeded' | 'failed' | 'skipped') =>
    status === 'succeeded'
      ? t('pipelines.previewOk')
      : status === 'failed'
        ? t('pipelines.previewFail')
        : t('pipelines.previewSkipped');

  return (
    <div className="modal-overlay">
      <div className="modal preview-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{t('pipelines.previewTitle')}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <IconClose size={18} />
          </button>
        </div>

        <div className="preview-body">
          <div className="field-hint">{t('pipelines.previewHint')}</div>
          {running && <div className="preview-running">{t('pipelines.previewing')}</div>}
          {error && <div className="form-error inline">{error}</div>}

          {result?.steps.map((step) => (
            <div className="preview-step" key={step.stepId}>
              <div className="preview-step-head">
                <span className={`preview-status ${step.status}`}>{statusLabel(step.status)}</span>
                <span className="preview-step-name">{step.name || t('pipelines.previewUnnamedStep')}</span>
              </div>
              {step.scripts.map((sc) => {
                const isOpen = logTarget?.key === `${step.stepId}:${sc.scriptId}`;
                const showLogBtn = sc.status !== 'skipped' && Boolean(sc.log || sc.error);
                return (
                  <div className="preview-script" key={sc.scriptId}>
                    <div className="preview-script-head">
                      <span className={`preview-status ${sc.status}`}>{statusLabel(sc.status)}</span>
                      <span className="preview-script-label">{sc.label || '—'}</span>
                      {sc.status !== 'skipped' && (
                        <span className="preview-meta">
                          {t('pipelines.previewExit', { code: String(sc.exitCode ?? '—') })} · {sc.durationMs}ms
                        </span>
                      )}
                      {showLogBtn && (
                        <button
                          type="button"
                          className={`run-log-btn ${isOpen ? 'active' : ''}`}
                          title={t('pipelineRun.viewLog')}
                          aria-label={t('pipelineRun.viewLog')}
                          aria-expanded={isOpen}
                          onClick={(e: MouseEvent<HTMLButtonElement>) => {
                            e.stopPropagation();
                            if (isOpen) {
                              setLogTarget(null);
                              return;
                            }
                            const rect = e.currentTarget.getBoundingClientRect();
                            setLogTarget({
                              key: `${step.stepId}:${sc.scriptId}`,
                              title: `${step.name || t('pipelines.previewUnnamedStep')} · ${sc.label || '—'}`,
                              anchor: { top: rect.top, bottom: rect.bottom, right: rect.right },
                              script: sc,
                              error: sc.error,
                            });
                          }}
                        >
                          <IconLog size={14} />
                        </button>
                      )}
                    </div>
                    {sc.status === 'skipped' && (
                      <div className="field-hint">{translateSys(sc.error ?? 'sys:previewNotRunnable')}</div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}

          {result && !result.ok && <div className="form-error inline">{t('pipelines.previewFailed')}</div>}
        </div>
      </div>

      {logTarget && (
        <LogPopover
          anchor={logTarget.anchor}
          title={logTarget.title}
          scripts={[
            {
              scriptId: logTarget.script.scriptId,
              label: logTarget.script.label || '—',
              log: logTarget.script.log || '',
            },
          ]}
          error={logTarget.error}
          onClose={() => setLogTarget(null)}
        />
      )}
    </div>
  );
}
