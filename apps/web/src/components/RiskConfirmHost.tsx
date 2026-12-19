import { useCallback, useEffect, useState } from 'react';
import type { RiskLevel } from '@workbench/shared';
import { useI18n } from '../i18n';
import { IconWarning } from './Icons';

/** 执行前风险确认请求（§6.1 全局统一规范） */
export interface RiskConfirmRequest {
  /** 实体名称，用于标题 */
  name: string;
  /** 未标识视为 low */
  risk?: RiskLevel;
  /** 补充说明（实体类型 / 动作） */
  detail?: string;
  onConfirm: () => void | Promise<void>;
}

/**
 * 执行前风险确认宿主：任何执行入口在真正触发前都走这里，
 * 展示风险等级并二次确认（high 额外醒目提示）。
 */
export function RiskConfirmHost({
  request,
  onClose,
}: {
  request: RiskConfirmRequest | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!request) setBusy(false);
  }, [request]);

  if (!request) return null;

  const risk: RiskLevel = request.risk ?? 'low';
  const riskLabel =
    risk === 'high' ? t('tools.riskHigh') : risk === 'medium' ? t('tools.riskMedium') : t('tools.riskLow');

  const confirm = async () => {
    setBusy(true);
    try {
      await request.onConfirm();
    } finally {
      setBusy(false);
      onClose();
    }
  };

  return (
    <div className="modal-overlay" onClick={() => (busy ? undefined : onClose())}>
      <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{t('risk.title')}</h3>
        </div>
        <div className="form">
          <div className="risk-confirm-name">{request.name}</div>
          {request.detail && <div className="field-hint">{request.detail}</div>}
          <div className={`risk-confirm-level risk-${risk}`}>
            <span className="risk-dot" /> {t('risk.level', { level: riskLabel })}
          </div>
          {risk === 'high' && (
            <div className="callout warning risk-confirm-warning">
              <IconWarning size={16} />
              <span>{t('risk.highWarning')}</span>
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn secondary" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button className="btn" onClick={() => void confirm()} disabled={busy}>
            {busy ? t('risk.executing') : t('risk.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 宿主状态管理：`ask` 打开确认，确认后执行回调 */
export function useRiskConfirm() {
  const [request, setRequest] = useState<RiskConfirmRequest | null>(null);
  const ask = useCallback((next: RiskConfirmRequest) => setRequest(next), []);
  const close = useCallback(() => setRequest(null), []);
  return { request, ask, close };
}
