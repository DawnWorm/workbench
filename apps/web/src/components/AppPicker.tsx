import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { useI18n } from '../i18n';
import { IconClose, IconSearch, IconTools } from './Icons';

interface InstalledApp {
  appId: string;
  name: string;
  detail?: string;
}

/**
 * 系统应用选择器：从「已安装应用列表」中挑选，替代手工输入 appId。
 * 支持关键词过滤（名称/路径），点击即回填。
 */
export function AppPicker({
  onPick,
  onClose,
}: {
  onPick: (app: InstalledApp) => void;
  onClose: () => void;
}) {
  const [apps, setApps] = useState<InstalledApp[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [keyword, setKeyword] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const { t } = useI18n();

  const load = async (refresh = false) => {
    setLoading(true);
    setError('');
    try {
      const res = await api.listApps<{ apps: InstalledApp[] }>(refresh);
      setApps(res.apps ?? []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    setTimeout(() => searchRef.current?.focus(), 100);
  }, []);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return apps;
    return apps.filter(
      (a) =>
        a.name.toLowerCase().includes(kw) || (a.detail ?? '').toLowerCase().includes(kw),
    );
  }, [apps, keyword]);

  return (
    <div className="modal-overlay">
      <div className="modal app-picker" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{t('appPicker.title')}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}><IconClose size={18} /></button>
        </div>

        <div className="app-picker-search">
          <IconSearch size={17} />
          <input
            ref={searchRef}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={t('appPicker.searchPlaceholder')}
          />
          {keyword && (
            <button className="app-picker-clear" onClick={() => setKeyword('')} title={t('common.clear')}>
              <IconClose size={14} />
            </button>
          )}
        </div>

        <div className="app-picker-body">
          {loading ? (
            <div className="app-picker-tip">{t('appPicker.scanning')}</div>
          ) : error ? (
            <div className="app-picker-tip error">
              {t('appPicker.loadFailed', { message: error })}
              <button className="btn small secondary" onClick={() => void load(true)}>{t('common.retry')}</button>
            </div>
          ) : filtered.length === 0 ? (
            <div className="app-picker-tip">
              {apps.length === 0 ? t('appPicker.none') : t('appPicker.noMatch', { keyword })}
            </div>
          ) : (
            <ul className="app-list">
              {filtered.map((a) => (
                <li key={a.appId}>
                  <button className="app-item" onClick={() => onPick(a)} title={a.appId}>
                    <span className="app-item-icon"><IconTools size={17} /></span>
                    <span className="app-item-text">
                      <span className="app-item-name">{a.name}</span>
                      <span className="app-item-path">{a.detail ?? a.appId}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="app-picker-foot">
          <span className="app-picker-count">
            {loading ? '' : t('appPicker.count', { shown: filtered.length, total: apps.length })}
          </span>
          <button className="btn small secondary" onClick={() => void load(true)} disabled={loading}>
            {t('appPicker.rescan')}
          </button>
        </div>
      </div>
    </div>
  );
}
