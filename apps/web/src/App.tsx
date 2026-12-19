import { useEffect, useState } from 'react';
import { Routes, Route, NavLink, Navigate, useLocation, matchPath } from 'react-router-dom';
import { useTheme } from './theme/ThemeContext';
import { useI18n } from './i18n';
import { api } from './api/client';
import { AgentPage } from './pages/AgentPage';
import { ModulesPage } from './pages/ModulesPage';
import { PipelinesPage } from './pages/PipelinesPage';
import { PipelineEditorPage } from './pages/PipelineEditorPage';
import { PipelineRunPage } from './pages/PipelineRunPage';
import { ToolsPage } from './pages/ToolsPage';
import { NotesPage } from './pages/NotesPage';
import { SearchPage } from './pages/SearchPage';
import { SettingsPage } from './pages/SettingsPage';
import {
  IconAgent,
  IconModules,
  IconNotes,
  IconPipelines,
  IconSearch,
  IconTools,
  IconSettings,
  IconChevron,
  IconSun,
  IconMoon,
} from './components/Icons';
import { NoticeHost } from './components/NoticeHost';
import { SearchOverlay } from './components/search/SearchOverlay';
import './styles/app.css';

function Sidebar() {
  const { sidebarCollapsed, setSidebarCollapsed, navPosition } = useTheme();
  const { t } = useI18n();
  const collapsed = sidebarCollapsed && navPosition === 'left';

  const items = [
    { to: '/agent', label: t('nav.agent'), Icon: IconAgent },
    { to: '/search', label: t('nav.search'), Icon: IconSearch },
    { to: '/modules', label: t('nav.modules'), Icon: IconModules },
    { to: '/notes', label: t('nav.notes'), Icon: IconNotes },
    { to: '/pipelines', label: t('nav.pipelines'), Icon: IconPipelines },
    { to: '/tools', label: t('nav.tools'), Icon: IconTools },
    { to: '/settings', label: t('nav.settings'), Icon: IconSettings },
  ];

  return (
    <nav className={`sidebar ${collapsed ? 'collapsed' : ''}`}>
      <div className="sidebar-brand">
        <div className="brand-mark">W</div>
        {!collapsed && <span className="brand-name">{t('app.name')}</span>}
      </div>

      <div className="sidebar-nav">
        {items.map(({ to, label, Icon }) => (
          <NavLink
            key={to}
            to={to}
            className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
            title={collapsed ? label : undefined}
          >
            <Icon size={20} />
            {!collapsed && <span className="nav-label">{label}</span>}
          </NavLink>
        ))}
      </div>

      <button
        className="collapse-toggle"
        onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
        title={collapsed ? t('app.expand') : t('app.collapse')}
      >
        <IconChevron size={18} className={collapsed ? 'chevron-right' : ''} />
        {!collapsed && <span>{t('app.collapse')}</span>}
      </button>
    </nav>
  );
}

function Topbar() {
  const { resolvedTheme, setTheme } = useTheme();
  const { locale, setLocale, t } = useI18n();
  const location = useLocation();

  const titles: Record<string, { title: string; subtitle: string }> = {
    '/agent': { title: t('page.agentTitle'), subtitle: t('page.agentSubtitle') },
    '/search': { title: t('page.searchTitle'), subtitle: t('page.searchSubtitle') },
    '/modules': { title: t('page.modulesTitle'), subtitle: t('page.modulesSubtitle') },
    '/notes': { title: t('page.notesTitle'), subtitle: t('page.notesSubtitle') },
    '/tools': { title: t('page.toolsTitle'), subtitle: t('page.toolsSubtitle') },
    '/settings': { title: t('page.settingsTitle'), subtitle: t('page.settingsSubtitle') },
  };
  const meta = location.pathname.startsWith('/pipelines')
    ? { title: t('page.pipelinesTitle'), subtitle: t('page.pipelinesSubtitle') }
    : titles[location.pathname] ?? { title: t('app.name'), subtitle: '' };

  const toggleLocale = () => {
    const next = locale === 'zh' ? 'en' : 'zh';
    setLocale(next);
    // 语言偏好落库，换设备后也能带上
    void api.put('/api/settings', { language: next }).catch(() => {});
  };

  return (
    <header className="topbar">
      <div className="topbar-heading">
        <h1>{meta.title}</h1>
        <span className="topbar-subtitle">{meta.subtitle}</span>
      </div>
      <div style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
        <button
          type="button"
          className="lang-toggle"
          onClick={toggleLocale}
          title={t('app.languageToggle')}
          aria-label={t('app.languageToggle')}
        >
          {locale === 'zh' ? '中' : 'ENG'}
        </button>
        <button
          className="icon-btn theme-toggle"
          onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
          title={resolvedTheme === 'dark' ? t('app.themeToLight') : t('app.themeToDark')}
        >
          {resolvedTheme === 'dark' ? <IconSun size={18} /> : <IconMoon size={18} />}
        </button>
      </div>
    </header>
  );
}

export function App() {
  const { navPosition } = useTheme();
  const location = useLocation();
  const isAgent = location.pathname === '/agent' || location.pathname === '/';
  const isSettings = location.pathname === '/settings';
  // 笔记页常驻挂载：切到其它菜单只隐藏不卸载，编辑中的笔记与已加载列表得以保留
  const isNotes = location.pathname === '/notes';
  // 编排页常驻挂载：新增/编辑期间切到其它菜单只隐藏不卸载，已填内容与已加载状态得以保留
  const isPipelineEditor = Boolean(
    matchPath('/pipelines/new', location.pathname) || matchPath('/pipelines/:id/edit', location.pathname),
  );
  const [lastEditorPath, setLastEditorPath] = useState<string | null>(null);
  useEffect(() => {
    if (isPipelineEditor) setLastEditorPath(location.pathname);
  }, [isPipelineEditor, location.pathname]);
  const editorPath = isPipelineEditor ? location.pathname : lastEditorPath;

  // Cmd/Ctrl+K 唤起覆盖层（页内快捷键，不接管系统级快捷键）
  const [searchOpen, setSearchOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className={`app-layout nav-${navPosition}`}>
      <Sidebar />
      <main className="main-area">
        <Topbar />
        <NoticeHost />
        <div className="content">
          {/* 智能体页常驻挂载：切换菜单只隐藏不卸载，聊天内容与流式连接得以保留 */}
          <div className="agent-keepalive" hidden={!isAgent}>
            <AgentPage />
          </div>
          {/* 设置页常驻挂载：保留 Tab 与各设置项已加载的状态，切走再回不重新加载（仅内存，不持久化） */}
          <div className="settings-keepalive" hidden={!isSettings}>
            <SettingsPage />
          </div>
          {/* 笔记页常驻挂载：切换菜单不卸载，编辑态与草稿状态保留（草稿另存本地，防意外退出） */}
          <div className="notes-keepalive" hidden={!isNotes}>
            <NotesPage />
          </div>
          {/* 编排页常驻挂载：切换菜单不卸载，新增/编辑内容保留（仅内存，不持久化） */}
          <div className="pipeline-editor-keepalive" hidden={!isPipelineEditor}>
            <PipelineEditorPage path={editorPath} active={isPipelineEditor} />
          </div>
          <Routes>
            <Route path="/" element={<Navigate to="/agent" replace />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/modules" element={<ModulesPage />} />
            {/* /notes 由常驻容器渲染，这里仅占位以匹配路由 */}
            <Route path="/notes" element={null} />
            <Route path="/pipelines" element={<PipelinesPage />} />
            {/* /pipelines/new 与 /pipelines/:id/edit 由常驻容器渲染，这里仅占位以匹配路由 */}
            <Route path="/pipelines/new" element={null} />
            <Route path="/pipelines/:id/edit" element={null} />
            <Route path="/pipelines/:id/runs/:runId" element={<PipelineRunPage />} />
            <Route path="/tools" element={<ToolsPage />} />
            {/* /settings 由常驻容器渲染，这里仅占位以匹配路由 */}
            <Route path="/settings" element={null} />
          </Routes>
        </div>
      </main>
      <SearchOverlay open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  );
}
