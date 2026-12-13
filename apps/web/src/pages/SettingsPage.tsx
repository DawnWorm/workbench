import { useState } from 'react';
import { AgentSettingsTab } from '../components/settings/AgentSettingsTab';
import { ThemeSettingsTab } from '../components/settings/ThemeSettingsTab';
import { RuntimeSettingsTab } from '../components/settings/RuntimeSettingsTab';
import { useI18n } from '../i18n';
import { IconAgent, IconSun, IconTools } from '../components/Icons';

type TabKey = 'agent' | 'theme' | 'runtime';

/** 设置页：左侧 Tab（窄屏自动变为顶部横向 Tab） */
export function SettingsPage() {
  const { t } = useI18n();
  const [tab, setTab] = useState<TabKey>('theme');

  // 顺序即优先级：主题置顶，其次运行环境，最后智能体
  const tabs: { id: TabKey; label: string; Icon: typeof IconAgent }[] = [
    { id: 'theme', label: t('settings.tabTheme'), Icon: IconSun },
    { id: 'runtime', label: t('settings.tabRuntime'), Icon: IconTools },
    { id: 'agent', label: t('settings.tabAgent'), Icon: IconAgent },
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
          {tab === 'theme' ? <ThemeSettingsTab /> : tab === 'runtime' ? <RuntimeSettingsTab /> : <AgentSettingsTab />}
        </div>
      </div>
    </div>
  );
}
