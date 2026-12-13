import { useEffect, useState } from 'react';
import type { Settings, UILanguage } from '@workbeach/shared';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';
import { useTheme } from '../../theme/ThemeContext';
import { IconMoon, IconSettings, IconSun } from '../Icons';

/** 主题设置：外观、导航位置、侧边栏、界面语言 */
export function ThemeSettingsTab() {
  const { theme, setTheme, navPosition, setNavPosition, sidebarCollapsed, setSidebarCollapsed } =
    useTheme();
  const { t, locale, setLocale } = useI18n();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api
      .get<Settings>('/api/settings')
      .then((s) => {
        setTheme(s.theme);
        setNavPosition(s.navPosition);
      })
      .catch(() => {});
  }, []);

  const persist = async (next: Partial<Settings>) => {
    setSaving(true);
    try {
      await api.put('/api/settings', next);
    } finally {
      setSaving(false);
    }
  };

  const changeLocale = async (next: UILanguage) => {
    if (next === locale) return;
    setLocale(next);
    await persist({ language: next });
  };

  const themeOptions = [
    { value: 'light', label: t('settings.theme.light'), Icon: IconSun },
    { value: 'dark', label: t('settings.theme.dark'), Icon: IconMoon },
    { value: 'system', label: t('settings.theme.system'), Icon: IconSettings },
  ] as const;

  return (
    <>
      <div className="settings-section">
        <span className="settings-label">{t('settings.theme.appearance')}</span>
        <div className="choice-group">
          {themeOptions.map(({ value, label, Icon }) => (
            <button
              key={value}
              className={`choice ${theme === value ? 'selected' : ''}`}
              onClick={() => {
                setTheme(value);
                void persist({ theme: value });
              }}
            >
              <Icon size={20} />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="settings-section">
        <span className="settings-label">{t('settings.theme.navPosition')}</span>
        <div className="choice-group">
          <button
            className={`choice ${navPosition === 'left' ? 'selected' : ''}`}
            onClick={() => {
              setNavPosition('left');
              void persist({ navPosition: 'left' });
            }}
          >
            <span className="choice-visual nav-left-visual"><i /><b /></span>
            <span>{t('settings.theme.navLeft')}</span>
          </button>
          <button
            className={`choice ${navPosition === 'top' ? 'selected' : ''}`}
            onClick={() => {
              setNavPosition('top');
              void persist({ navPosition: 'top' });
            }}
          >
            <span className="choice-visual nav-top-visual"><i /><b /></span>
            <span>{t('settings.theme.navTop')}</span>
          </button>
        </div>
      </div>

      <div className="settings-section">
        <span className="settings-label">{t('settings.theme.language')}</span>
        <div className="choice-group">
          {(
            [
              { value: 'zh', label: t('settings.theme.zh') },
              { value: 'en', label: t('settings.theme.en') },
            ] as const
          ).map(({ value, label }) => (
            <button
              key={value}
              className={`choice ${locale === value ? 'selected' : ''}`}
              onClick={() => void changeLocale(value)}
            >
              <span>{label}</span>
            </button>
          ))}
        </div>
        <span className="settings-hint" style={{ marginTop: 10 }}>
          {t('settings.theme.languageDesc')}
        </span>
      </div>

      {navPosition === 'left' && (
        <div className="settings-section">
          <span className="settings-label">{t('settings.theme.sidebar')}</span>
          <div className="switch-row">
            <div className="switch-row-text">
              <div className="switch-row-title">{t('settings.theme.expandSidebar')}</div>
              <div className="switch-row-desc">{t('settings.theme.expandSidebarDesc')}</div>
            </div>
            <button
              type="button"
              className={`switch ${sidebarCollapsed ? '' : 'on'}`}
              role="switch"
              aria-checked={!sidebarCollapsed}
              aria-label={t('settings.theme.expandSidebar')}
              onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
            >
              <span className="switch-dot" />
            </button>
          </div>
        </div>
      )}

      {saving && <div className="badge" style={{ marginTop: 16 }}>{t('common.saving')}</div>}
    </>
  );
}
