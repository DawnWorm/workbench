import { useI18n } from '../../i18n';
import { IconClose } from '../Icons';

/** 打开方式选择：只列服务端候选，不接受自由命令（§11.2） */
export function OpenWithPicker({
  path,
  options,
  onChoose,
  onClose,
}: {
  path: string;
  options: Array<{ id: string; label: string }>;
  onChoose: (optionId: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{t('search.openWithTitle')}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <IconClose size={18} />
          </button>
        </div>
        <div className="form">
          <div className="field-hint search-openwith-path" title={path}>{path}</div>
          {options.length === 0 ? (
            <div className="field-hint">{t('search.openWithEmpty')}</div>
          ) : (
            options.map((o) => (
              <button key={o.id} className="btn secondary" onClick={() => onChoose(o.id)}>
                {o.label}
              </button>
            ))
          )}
        </div>
        <div className="modal-footer">
          <button className="btn secondary" onClick={onClose}>{t('common.cancel')}</button>
        </div>
      </div>
    </div>
  );
}
