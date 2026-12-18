import { useI18n } from '../i18n';
import { IconPin, IconPlay, IconStar, IconTag } from './Icons';

/** 开关行：图标 + 标题 + 说明 + 右侧切换 */
export function ToggleRow({
  icon,
  title,
  desc,
  checked,
  onChange,
  accent,
}: {
  icon: 'pin' | 'star' | 'play';
  title: string;
  desc?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  accent?: 'primary' | 'warning';
}) {
  const { t } = useI18n();
  const Icon = icon === 'pin' ? IconPin : icon === 'play' ? IconPlay : IconStar;
  return (
    <button
      type="button"
      className={`toggle-row ${checked ? 'on' : ''} ${accent ?? 'primary'}`}
      onClick={() => onChange(!checked)}
      aria-pressed={checked}
    >
      <span className="toggle-row-icon"><Icon size={17} /></span>
      <span className="toggle-row-text">
        <span className="toggle-row-title">{title}</span>
        {desc && <span className="toggle-row-desc">{desc}</span>}
      </span>
      <span className="switch" aria-hidden="true"><span className="switch-dot" /></span>
    </button>
  );
}

/** 分类输入：自由文本 + 已有分类建议（datalist），支持动态新建 */
export function CategoryInput({
  value,
  onChange,
  existing,
}: {
  value: string;
  onChange: (v: string) => void;
  existing: string[];
}) {
  const { t } = useI18n();
  return (
    <div className="form-row">
      <label>
        <IconTag size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />
        {t('item.categoryLabel')}
      </label>
      <input
        list="wb-category-options"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t('item.categoryPlaceholder')}
      />
      <datalist id="wb-category-options">
        {existing.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
    </div>
  );
}
