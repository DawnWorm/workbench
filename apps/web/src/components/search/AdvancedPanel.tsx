import { useCallback, useState } from 'react';
import type { SearchTypeGroup } from '@workbench/shared';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';
import { IconChevron } from '../Icons';
import type { AdvancedFilter } from '../../hooks/useGlobalSearch';

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** 目录树节点：懒加载子目录，范围由服务端限定在默认目录内（§4.2） */
function DirNode({
  path,
  depth,
  selected,
  onToggle,
}: {
  path: string;
  depth: number;
  selected: string[];
  onToggle: (path: string, next: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [children, setChildren] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);
  const canExpand = depth < 6;

  const expand = useCallback(async () => {
    const next = !open;
    setOpen(next);
    if (next && children === null) {
      setLoading(true);
      try {
        const res = await api.get<{ dirs: string[] }>(`/api/search/dirs?path=${encodeURIComponent(path)}`);
        setChildren(res.dirs);
      } catch {
        setChildren([]);
      } finally {
        setLoading(false);
      }
    }
  }, [open, children, path]);

  const checked = selected.includes(path);

  return (
    <div className="search-tree-node" style={{ paddingLeft: depth * 16 }}>
      <div className="search-tree-row">
        {canExpand ? (
          <button
            type="button"
            className="search-tree-expand"
            onClick={() => void expand()}
            aria-label={open ? 'collapse' : 'expand'}
          >
            <IconChevron size={14} className={open ? 'chevron-open' : ''} />
          </button>
        ) : (
          <span className="search-tree-expand" />
        )}
        <label className="search-tree-label" title={path}>
          <input
            type="checkbox"
            name="search-dir"
            checked={checked}
            onChange={(e) => onToggle(path, e.target.checked)}
          />
          <span>{baseName(path)}</span>
        </label>
      </div>
      {open && (
        <div className="search-tree-children">
          {loading && <div className="field-hint">…</div>}
          {!loading && children && children.length === 0 && (
            <div className="field-hint search-tree-empty">—</div>
          )}
          {children?.map((child) => (
            <DirNode key={child} path={child} depth={depth + 1} selected={selected} onToggle={onToggle} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 高级选项面板（§4.2）：目录 / 类型 / 匹配方式，只收窄不扩大。
 */
export function AdvancedPanel({
  advanced,
  onChange,
  defaultDirs,
  enabledTypes,
  contentAvailable,
  onGoSettings,
}: {
  advanced: AdvancedFilter;
  onChange: (next: AdvancedFilter) => void;
  defaultDirs: string[];
  enabledTypes: SearchTypeGroup[];
  contentAvailable: boolean;
  onGoSettings: () => void;
}) {
  const { t } = useI18n();

  const toggleDir = (dir: string, next: boolean) => {
    const dirs = next
      ? [...new Set([...advanced.dirs, dir])]
      : advanced.dirs.filter((item) => item !== dir);
    onChange({ ...advanced, dirs });
  };

  const toggleType = (type: SearchTypeGroup, next: boolean) => {
    // types 为空表示「全部已启用类型」；取消勾选时以全部类型为基准展开成子集
    const base = advanced.types.length === 0 ? enabledTypes : advanced.types;
    const types = next
      ? enabledTypes.filter((item) => item === type || base.includes(item))
      : base.filter((item) => item !== type);
    // 至少保留一种类型（与设置页「至少保留一种文件类型」一致）
    if (types.length === 0) return;
    const all = enabledTypes.every((item) => types.includes(item));
    onChange({ ...advanced, types: all ? [] : types });
  };

  return (
    <div className="search-advanced">
      <div className="search-advanced-section">
        <div className="search-advanced-title">
          <span>{t('search.advancedDirs')}</span>
          {defaultDirs.length === 0 && (
            <button type="button" className="link-btn" onClick={onGoSettings}>
              {t('search.goSettings')}
            </button>
          )}
        </div>
        {defaultDirs.length === 0 ? (
          <div className="field-hint">{t('search.advancedNoDirs')}</div>
        ) : (
          <div className="search-tree">
            {defaultDirs.map((dir) => (
              <DirNode key={dir} path={dir} depth={0} selected={advanced.dirs} onToggle={toggleDir} />
            ))}
          </div>
        )}
      </div>

      <div className="search-advanced-section">
        <div className="search-advanced-title">{t('search.advancedTypes')}</div>
        <div className="search-filter-types">
          {enabledTypes.map((type) => {
            const checked = advanced.types.length === 0 || advanced.types.includes(type);
            return (
              <label key={type} className="search-filter-check">
                <input
                  type="checkbox"
                  name="search-type"
                  checked={checked}
                  onChange={(e) => toggleType(type, e.target.checked)}
                />
                <span>{t(`search.type.${type}`)}</span>
              </label>
            );
          })}
        </div>
      </div>

      <div className="search-advanced-section">
        <div className="search-advanced-title">{t('search.advancedMode')}</div>
        <div className="search-filter-modes">
          <label className="search-filter-check">
            <input
              type="radio"
              name="search-mode"
              checked={advanced.mode === 'name'}
              onChange={() => onChange({ ...advanced, mode: 'name' })}
            />
            <span>{t('search.modeName')}</span>
          </label>
          <label className={`search-filter-check ${contentAvailable ? '' : 'disabled'}`}>
            <input
              type="radio"
              name="search-mode"
              checked={contentAvailable && advanced.mode === 'name+content'}
              disabled={!contentAvailable}
              onChange={() => onChange({ ...advanced, mode: 'name+content' })}
            />
            <span>{t('search.modeContent')}</span>
          </label>
        </div>
        {!contentAvailable && <div className="field-hint">{t('search.modeUnavailable')}</div>}
      </div>

      <div className="search-advanced-footer">
        <button
          type="button"
          className="link-btn"
          onClick={() => onChange({ dirs: [], types: [], mode: 'name+content' })}
        >
          {t('search.advancedReset')}
        </button>
      </div>
    </div>
  );
}
