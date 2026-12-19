import { useI18n } from '../i18n';
import { IconClose, IconSearch } from './Icons';

/** `?focus=` 收敛提示条：显示当前单条记录或「记录不存在」，可一键清除 */
export function FocusBanner({
  name,
  missing,
  onClear,
}: {
  name?: string;
  missing: boolean;
  onClear: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className={`focus-banner ${missing ? 'missing' : ''}`} role="status">
      <IconSearch size={15} />
      <span className="focus-banner-text">
        {missing ? t('focus.missing') : t('focus.only', { name: name ?? '' })}
      </span>
      <button
        type="button"
        className="icon-btn"
        onClick={onClear}
        title={t('focus.clear')}
        aria-label={t('focus.clear')}
      >
        <IconClose size={14} />
      </button>
    </div>
  );
}
