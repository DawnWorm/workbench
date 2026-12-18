import { Fragment, useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { IconStar } from './Icons';
import type { ViewMode } from './viewMode';

/**
 * 收藏区展开状态：按 scope（module / tool）独立持久化，默认展开。
 */
export function useFavoriteToggle(scope: 'module' | 'tool' | 'pipeline' | 'note') {
  const key = `wb:fav-open:${scope}`;
  const [open, setOpen] = useState<boolean>(() => {
    const v = localStorage.getItem(key);
    return v === null ? true : v === '1';
  });
  useEffect(() => {
    localStorage.setItem(key, open ? '1' : '0');
  }, [key, open]);

  return [open, setOpen] as const;
}

/** 工具栏收藏开关按钮（带数量角标），模块页与工具页共用 */
export function FavToggleButton({
  count,
  open,
  onToggle,
}: {
  count: number;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  return (
    <button
      className={`icon-btn fav-toggle ${open ? 'active' : ''}`}
      onClick={onToggle}
      title={count === 0 ? t('favorites.none') : open ? t('favorites.collapse') : t('favorites.expand')}
      disabled={count === 0}
    >
      <IconStar size={18} />
      {count > 0 && <span className="fav-toggle-count">{count}</span>}
    </button>
  );
}

/** 收藏区容器：固定在列表最上方，内容渲染由调用方提供 */
export function FavoriteGroup<T>({
  items,
  view,
  renderItem,
}: {
  items: T[];
  view: ViewMode;
  renderItem: (item: T) => React.ReactNode;
}) {
  const { t } = useI18n();
  if (items.length === 0) return null;
  return (
    <section className="group favorite-group">
      <div className="group-head static">
        <IconStar size={16} className="group-icon star" />
        <span className="group-title">{t('favorites.title')}</span>
        <span className="group-count">{items.length}</span>
      </div>
      <div className={view === 'card' ? 'grid' : 'list-view'}>
        {items.map((item, i) => (
          <Fragment key={i}>{renderItem(item)}</Fragment>
        ))}
      </div>
    </section>
  );
}
