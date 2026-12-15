import { useI18n } from '../i18n';
import { IconCollapseAll, IconExpandAll } from './Icons';

/** 工具栏「全部折叠 / 全部展开」按钮（模块页与工具页共用） */
export function CollapseAllButton({
  allCollapsed,
  disabled,
  onToggle,
}: {
  allCollapsed: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const label = allCollapsed ? t('common.expandAll') : t('common.collapseAll');
  return (
    <button
      className="icon-btn"
      onClick={onToggle}
      title={label}
      aria-label={label}
      disabled={disabled}
    >
      {allCollapsed ? <IconExpandAll size={18} /> : <IconCollapseAll size={18} />}
    </button>
  );
}
