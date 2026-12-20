import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AgentSettingsTab } from '../components/settings/AgentSettingsTab';
import { ThemeSettingsTab } from '../components/settings/ThemeSettingsTab';
import { RuntimeSettingsTab } from '../components/settings/RuntimeSettingsTab';
import { SearchSettingsTab } from '../components/settings/SearchSettingsTab';
import { BackupPanel } from '../components/settings/BackupPanel';
import { useI18n } from '../i18n';
import { IconAgent, IconSearch, IconSun, IconTools, IconTrash } from '../components/Icons';

type TabKey = 'agent' | 'theme' | 'runtime' | 'search' | 'backup';

/** 设置页：左侧 Tab（窄屏自动变为顶部横向 Tab） */
export function SettingsPage() {
  const { t } = useI18n();
  const [params] = useSearchParams();
  const [tab, setTab] = useState<TabKey>('theme');

  // 支持 `?tab=search` 直达（查找页「去设置」用）
  const tabParam = params.get('tab');
  useEffect(() => {
    if (
      tabParam === 'agent' ||
      tabParam === 'theme' ||
      tabParam === 'runtime' ||
      tabParam === 'search' ||
      tabParam === 'backup'
    ) {
      setTab(tabParam);
    }
  }, [tabParam]);

  // 顺序即优先级：主题置顶，其次运行环境、查找与索引，最后智能体
  const tabs: { id: TabKey; label: string; Icon: typeof IconAgent }[] = [
    { id: 'theme', label: t('settings.tabTheme'), Icon: IconSun },
    { id: 'runtime', label: t('settings.tabRuntime'), Icon: IconTools },
    { id: 'search', label: t('settings.tabSearch'), Icon: IconSearch },
    { id: 'agent', label: t('settings.tabAgent'), Icon: IconAgent },
    { id: 'backup', label: t('settings.tabBackup'), Icon: IconTrash },
  ];

  return (
    <div className={`settings-card ${tab === 'search' ? 'settings-card-wide' : ''}`}>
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
          {tab === 'theme' ? (
            <ThemeSettingsTab />
          ) : tab === 'runtime' ? (
            <RuntimeSettingsTab />
          ) : tab === 'search' ? (
            <SearchSettingsTab />
          ) : tab === 'backup' ? (
            <BackupPanel />
          ) : (
            <AgentSettingsTab />
          )}
        </div>
      </div>
    </div>
  );
}
