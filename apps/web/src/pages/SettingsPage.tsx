import { useState } from 'react';
import { AgentSettingsTab } from '../components/settings/AgentSettingsTab';
import { ThemeSettingsTab } from '../components/settings/ThemeSettingsTab';
import { useI18n } from '../i18n';
import { IconAgent, IconSun } from '../components/Icons';

type TabKey = 'agent' | 'theme';

/** 设置页：左侧 Tab（窄屏自动变为顶部横向 Tab） */
export function SettingsPage() {
  const { t } = useI18n();
  const [tab, setTab] = useState<TabKey>('agent');

  const tabs: { id: TabKey; label: string; Icon: typeof IconAgent }[] = [
    { id: 'agent', label: t('settings.tabAgent'), Icon: IconAgent },
    { id: 'theme', label: t('settings.tabTheme'), Icon: IconSun },
  ];

  return (
    <div className="settings-card">
      <div className="settings-shell">
        <nav className="settings-nav" role="tablist" aria-orientation="vertical">
          {tabs.map(({ id, label, Icon }) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              className={`settings-nav-item ${tab === id ? 'active' : ''}`}
              onClick={() => setTab(id)}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </nav>

        <div className="settings-body" role="tabpanel">
          {tab === 'agent' ? <AgentSettingsTab /> : <ThemeSettingsTab />}
        </div>
      </div>
    </div>
  );
}
