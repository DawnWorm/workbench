import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { useI18n } from '../i18n';
import { IconClose, IconSearch, IconTools } from './Icons';

/** 无默认打开方式时的选择弹窗（工具执行返回 needsOpenWith 时使用） */
export function OpenWithModal({
  options,
  onChoose,
  onClose,
}: {
  options: { label: string; command: string }[];
  onChoose: (command: string) => void;
  onClose: () => void;
}) {
  const [custom, setCustom] = useState('');
  const [apps, setApps] = useState<{ label: string; command: string }[]>([]);
  const [appsLoading, setAppsLoading] = useState(true);
  const [appsError, setAppsError] = useState('');
  const [keyword, setKeyword] = useState('');
  const { t } = useI18n();

  useEffect(() => {
    let alive = true;
    setAppsLoading(true);
    setAppsError('');
    api
      .get<{ apps: { label: string; command: string }[] }>('/api/picker/open-with-apps', { noRetry: true })
      .then((res) => {
        if (alive) setApps(res.apps ?? []);
      })
      .catch((e) => {
        if (alive) setAppsError((e as Error).message);
      })
      .finally(() => {
        if (alive) setAppsLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return apps;
    return apps.filter(
      (a) => a.label.toLowerCase().includes(kw) || a.command.toLowerCase().includes(kw),
    );
  }, [apps, keyword]);

  return (
    <div className="modal-overlay">
      <div className="modal app-picker" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{t('tools.openWithTitle')}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}><IconClose size={18} /></button>
        </div>

        {options.length > 0 && (
          <div className="open-with-recommended">
            <div className="open-with-section-title">{t('tools.openWithRecommended')}</div>
            {options.map((o) => (
              <button key={o.command} className="btn secondary" onClick={() => onChoose(o.command)}>
                {o.label}
              </button>
            ))}
          </div>
        )}

        <div className="app-picker-search">
          <IconSearch size={17} />
          <input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={t('tools.openWithAppsSearch')}
          />
          {keyword && (
            <button className="app-picker-clear" onClick={() => setKeyword('')} title={t('common.clear')}>
              <IconClose size={14} />
            </button>
          )}
        </div>

        <div className="app-picker-body">
          {appsLoading ? (
            <div className="app-picker-tip">{t('tools.openWithAppsLoading')}</div>
          ) : appsError ? (
            <div className="app-picker-tip error">{appsError}</div>
          ) : filtered.length === 0 ? (
            <div className="app-picker-tip">{t('tools.openWithAppsEmpty')}</div>
          ) : (
            <ul className="app-list">
              {filtered.map((a) => (
                <li key={a.command}>
                  <button className="app-item" onClick={() => onChoose(a.command)} title={a.command}>
                    <span className="app-item-icon"><IconTools size={17} /></span>
                    <span className="app-item-text">
                      <span className="app-item-name">{a.label}</span>
                      <span className="app-item-path">{a.command}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="open-with-custom">
          <label>{t('tools.openWithCustom')}</label>
          <input
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder={t('tools.openWithPlaceholder')}
          />
        </div>

        <div className="modal-footer">
          <button className="btn secondary" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn" onClick={() => custom.trim() && onChoose(custom.trim())}>{t('tools.useThis')}</button>
        </div>
      </div>
    </div>
  );
}
