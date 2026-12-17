import type { PreviewResult } from '@workbench/shared';
import { translateSys, useI18n } from '../i18n';
import { IconClose } from './Icons';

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
              {step.scripts.map((sc) => (
                <div className="preview-script" key={sc.scriptId}>
                  <div className="preview-script-head">
                    <span className={`preview-status ${sc.status}`}>{statusLabel(sc.status)}</span>
                    <span className="preview-script-label">{sc.label || '—'}</span>
                    {sc.status !== 'skipped' && (
                      <span className="preview-meta">
                        {t('pipelines.previewExit', { code: String(sc.exitCode ?? '—') })} · {sc.durationMs}ms
                      </span>
                    )}
                  </div>
                  {sc.error && sc.status !== 'skipped' && (
                    <div className="form-error inline">{translateSys(sc.error)}</div>
                  )}
                  {sc.status === 'skipped' && (
                    <div className="field-hint">{translateSys(sc.error ?? 'sys:previewNotRunnable')}</div>
                  )}
                  {sc.log && <pre className="log-view preview-log">{sc.log}</pre>}
                </div>
              ))}
            </div>
          ))}

          {result && !result.ok && <div className="form-error inline">{t('pipelines.previewFailed')}</div>}
        </div>
      </div>
    </div>
  );
}
