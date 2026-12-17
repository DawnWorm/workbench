import { useState } from 'react';
import { useI18n } from '../i18n';
import { IconClose } from './Icons';

/** 无默认打开方式时的选择弹窗（工具执行返回 needsOpenWith 时使用） */
export function OpenWithModal({
  options,
  onChoose,
  onClose,
}: {
  options: { label: string; command: string }[];
  onChoose: (command: string) => void;
  onClose: () => void;
}) {
  const [custom, setCustom] = useState('');
  const { t } = useI18n();
  return (
    <div className="modal-overlay">
      <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{t('tools.openWithTitle')}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}><IconClose size={18} /></button>
        </div>
        <div className="form">
          {options.map((o) => (
            <button key={o.command} className="btn secondary" onClick={() => onChoose(o.command)}>{o.label}</button>
          ))}
          <div className="form-row">
            <label>{t('tools.openWithCustom')}</label>
            <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder={t('tools.openWithPlaceholder')} />
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn secondary" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn" onClick={() => custom.trim() && onChoose(custom.trim())}>{t('tools.useThis')}</button>
        </div>
      </div>
    </div>
  );
}
