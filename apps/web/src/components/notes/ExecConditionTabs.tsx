import { useI18n } from '../../i18n';
import type { ExecConditionKey, ExecVariants } from './noteExecEditor';

const PLATFORM_TABS: ExecConditionKey[] = ['any', 'win', 'mac', 'linux'];

export interface ExecConditionTabsProps {
  /** 条件类型；未知类型不渲染（预留扩展） */
  conditionType: 'platform';
  variants: ExecVariants;
  /** 当前选中的条件 */
  active: ExecConditionKey;
  /** 切换条件（不修改内容，切换标签页不丢其他平台内容） */
  onChange: (key: ExecConditionKey) => void;
}

/** 执行条件标签页：通用 / Windows / macOS / Linux；有内容的平台显示圆点 */
export function ExecConditionTabs({ conditionType, variants, active, onChange }: ExecConditionTabsProps) {
  const { t } = useI18n();
  if (conditionType !== 'platform') return null;

  return (
    <div className="exec-cond-tabs" role="tablist" aria-label={t('notes.exec.conditionLabel')}>
      {PLATFORM_TABS.map((key) => (
        <button
          key={key}
          type="button"
          role="tab"
          aria-selected={active === key}
          className={`exec-cond-tab ${active === key ? 'active' : ''} ${
            variants[key] !== undefined ? 'filled' : ''
          }`}
          onClick={() => onChange(key)}
        >
          {t(`notes.exec.condition.${key}`)}
          {variants[key] !== undefined && <span className="exec-cond-dot" aria-hidden="true" />}
        </button>
      ))}
    </div>
  );
}
