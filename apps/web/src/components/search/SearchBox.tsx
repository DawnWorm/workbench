import { useEffect, useRef } from 'react';
import { useI18n } from '../../i18n';
import { IconSearch } from '../Icons';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * 共用检索框（§5.1）：输入、清除、Enter 提交、`Cmd/Ctrl+K` 聚焦。
 */
export function SearchBox({
  value,
  onChange,
  onSubmit,
  autoFocus,
  showShortcut,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  autoFocus?: boolean;
  showShortcut?: boolean;
}) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  return (
    <div className="search-hero">
      <IconSearch size={20} className="search-hero-icon" />
      <input
        ref={inputRef}
        className="search-hero-input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onSubmit?.();
          }
        }}
        placeholder={t('search.placeholder')}
        aria-label={t('search.placeholder')}
        spellCheck={false}
      />
      {showShortcut && !value && <kbd className="search-kbd">{IS_MAC ? '⌘K' : 'Ctrl K'}</kbd>}
      {value && (
        <button
          type="button"
          className="link-btn"
          onClick={() => {
            onChange('');
            inputRef.current?.focus();
          }}
        >
          {t('common.clear')}
        </button>
      )}
    </div>
  );
}
