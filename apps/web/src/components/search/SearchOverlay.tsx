import { useEffect } from 'react';
import { useI18n } from '../../i18n';
import { SearchPanel } from './SearchPanel';

/**
 * `Cmd/Ctrl+K` 覆盖层（§5.1）：复用整页的检索组件，Esc 关闭。
 */
export function SearchOverlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="search-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={t('search.overlayTitle')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="search-overlay-panel">
        <SearchPanel autoFocus showShortcut onNavigate={onClose} />
        <div className="search-overlay-hint">{t('search.overlayHint')}</div>
      </div>
    </div>
  );
}
