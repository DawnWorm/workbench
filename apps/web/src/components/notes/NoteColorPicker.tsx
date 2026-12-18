import { NOTE_COLOR_KEYS, type NoteColorKey } from '@workbench/shared';
import { useI18n } from '../../i18n';
import { IconCircleSlash } from '../Icons';

/** 调色板选择器：9 色 + 「无标识」（纯图标） */
export function NoteColorPicker({
  value,
  onChange,
  allowNone = true,
}: {
  value?: NoteColorKey;
  onChange: (value?: NoteColorKey) => void;
  allowNone?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="note-color-picker" role="group" aria-label={t('notes.colorLabel')}>
      {allowNone && (
        <button
          type="button"
          className={`note-color-none ${value ? '' : 'active'}`}
          title={t('notes.colorNone')}
          aria-label={t('notes.colorNone')}
          aria-pressed={!value}
          onClick={() => onChange(undefined)}
        >
          <IconCircleSlash size={12} />
        </button>
      )}
      {NOTE_COLOR_KEYS.map((key) => (
        <button
          key={key}
          type="button"
          className={`note-color-swatch note-color-${key} ${value === key ? 'active' : ''}`}
          title={t(`notes.color.${key}`)}
          aria-label={t(`notes.color.${key}`)}
          aria-pressed={value === key}
          onClick={() => onChange(key)}
        />
      ))}
    </div>
  );
}
