import { useEffect, useRef, useState } from 'react';
import type { Module, Step, HealthCheck } from '@workbench/shared';
import { api } from '../api/client';
import { useModuleStatuses } from '../api/useModuleStatuses';
import { useEntitySearch } from '../api/useSearch';
import { StatusDot, useStatusLabel } from '../components/StatusDot';
import { translateSys, useI18n } from '../i18n';
import { PipelineEditor } from '../components/PipelineEditor';
import { ToggleRow, CategoryInput } from '../components/ItemSettings';
import { AutoGrowTextarea } from '../components/AutoGrowTextarea';
import { PathPickerInput } from '../components/PathPickerInput';
import { RiskConfirmHost, useRiskConfirm } from '../components/RiskConfirmHost';
import { loadViewMode, saveViewMode, type ViewMode } from '../components/viewMode';
import { loadCollapsed, saveCollapsed } from '../components/collapseState';
import { useFavoriteToggle, FavToggleButton, FavoriteGroup } from '../components/FavoriteSection';
import { FocusBanner } from '../components/FocusBanner';
import { useFocusFilter } from '../hooks/useFocusFilter';
import { CollapseAllButton } from '../components/CollapseAllButton';
import { useDragReorder } from '../components/useDragReorder';
import { notify } from '../components/NoticeHost';
import { groupByCategory, hasAnyCategory, sortByPinned } from '../components/grouping';
import {
  IconModules,
  IconSearch,
  IconPlus,
  IconPlay,
  IconStop,
  IconExternal,
  IconEdit,
  IconTrash,
  IconInbox,
  IconClose,
  IconListView,
  IconCardView,
  IconPin,
  IconChevronDown,
  IconTag,
  IconSort,
  IconGrip,
} from '../components/Icons';

const EMPTY_STEP: Step = {
  name: '',
  type: 'script-file',
  command: '',
  shell: 'bash',
  timeout: 60,
  display: 'background',
  onFail: 'abort',
};

export function ModulesPage() {
  const { t } = useI18n();
  const statusLabel = useStatusLabel();
  const [modules, setModules] = useState<Module[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Module | null>(null);
  const [loading, setLoading] = useState(true);
  const probeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 正在启动/等待就绪的模块 id → 用于卡片/列表蒙层
  const [busyId, setBusyId] = useState<string | null>(null);
  // 分类分组折叠状态（按页面持久化）
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => loadCollapsed('modules'));
  useEffect(() => {
    saveCollapsed('modules', collapsed);
  }, [collapsed]);
  // 收藏区展开状态（共享 hook）
  const [favOpen, setFavOpen] = useFavoriteToggle('module');
  // 拖拽排序（共享 hook）
  const [sortMode, setSortMode] = useState(false);
  const [moduleCategoryOrder, setModuleCategoryOrder] = useState<string[]>([]);
  const toggleCollapse = (key: string) =>
    setCollapsed((c) => ({ ...c, [key]: !c[key] }));
  const [busyText, setBusyText] = useState(t('modules.busyStarting'));
  const [view, setView] = useState<ViewMode>(() => loadViewMode('modules'));
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const statuses = useModuleStatuses();
  const { results, search, active, clear } = useEntitySearch('module');
  const risk = useRiskConfirm();

  const load = async () => {
    try {
      setModules(await api.get<Module[]>('/api/modules'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  // 读取分类顺序（来自 settings）
  const loadCategoryOrder = async () => {
    try {
      const s = await api.get<{ moduleCategoryOrder?: string[] }>('/api/settings');
      setModuleCategoryOrder(s.moduleCategoryOrder ?? []);
    } catch {
      /* 忽略 */
    }
  };

  useEffect(() => {
    void loadCategoryOrder();
  }, []);

  useEffect(() => () => {
    if (probeTimerRef.current) clearTimeout(probeTimerRef.current);
  }, []);

  /** 往占位 tab 写入「启动中」过渡页，避免用户看到白屏 */
  const renderLoadingPage = (popup: Window | null, name: string) => {
    if (!popup) return;
    try {
      popup.document.title = t('modules.loadingPageTitle', { name });
      popup.document.body.innerHTML = `
        <div style="position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;background:#f8fafc;font-family:-apple-system,'PingFang SC',sans-serif;color:#0f172a">
          <div style="width:44px;height:44px;border:3px solid #e2e8f0;border-top-color:#2563eb;border-radius:50%;animation:wbs .8s linear infinite"></div>
          <div style="font-size:15px;font-weight:600">${t('modules.loadingPageTitle', { name })}</div>
          <div style="font-size:13px;color:#94a3b8">${t('modules.loadingPageDesc')}</div>
          <style>@keyframes wbs{to{transform:rotate(360deg)}}</style>
        </div>`;
    } catch {
      /* 跨进程写入失败时忽略，导航后自然恢复 */
    }
  };

  /** 轮询探测 openUrl，直到真正可访问后再导航 tab */
  const waitAndOpen = (
    popup: Window | null,
    url: string,
    name: string,
    onDone?: () => void,
    deadlineMs = 600000,
  ) => {
    const deadline = Date.now() + deadlineMs;
    let elapsed = 0;
    const tick = async () => {
      try {
        const res = await api.probe<{ ok: boolean }>(url);
        if (res.ok) {
          if (popup && !popup.closed) popup.location.href = url;
          else window.open(url, '_blank');
          notify(t('modules.readyToast', { name }), 'success');
          onDone?.();
          return;
        }
      } catch {
        /* 继续等待 */
      }
      elapsed += 2;
      setBusyText(t('modules.busyWaitingSeconds', { seconds: elapsed }));
      if (Date.now() >= deadline) {
        try { popup?.close(); } catch { /* ignore */ }
        notify(t('modules.readyTimeout'), 'warning');
        onDone?.();
        return;
      }
      probeTimerRef.current = setTimeout(tick, 2000);
    };
    void tick();
  };

  const openCreate = () => {
    setEditing(null);
    setShowForm(true);
  };
  const openEdit = (m: Module) => {
    setEditing(m);
    setShowForm(true);
  };
  const toggleView = (v: ViewMode) => {
    setView(v);
    saveViewMode('modules', v);
  };
  const openSearch = () => {
    setSearchOpen(true);
    setTimeout(() => searchRef.current?.focus(), 0);
  };
  const closeSearch = () => {
    clear();
    setSearchOpen(false);
  };

  const doStart = async (m: Module) => {
    const needOpen = Boolean(m.openUrl);
    if (probeTimerRef.current) clearTimeout(probeTimerRef.current);

    // 点击同步阶段先开占位 tab（规避弹窗拦截），并立即写入「启动中」过渡页，避免白屏
    const popup = needOpen ? window.open('', '_blank') : null;
    if (needOpen && !popup) notify(t('modules.popupBlocked'), 'warning');
    renderLoadingPage(popup, m.name);

    setBusyId(m.id);
    setBusyText(t('modules.busyStarting'));
    notify(t('modules.startingToast', { name: m.name }), 'info', true);
    try {
      const res = await api.post<{ status: { status: string; error?: string }; openUrl?: string }>(
        `/api/modules/${m.id}/start`,
      );
      const url = res.openUrl ?? m.openUrl;
      if (res.status?.status === 'error') {
        try { popup?.close(); } catch { /* ignore */ }
        setBusyId(null);
        notify(t('modules.startFailed', { message: translateSys(res.status.error) || t('common.error') }), 'error');
        return;
      }
      if (url) {
        // 关键：探测 openUrl 本身可访问后才导航，不再依赖模块健康检查状态
        setBusyText(t('modules.busyWaiting'));
        waitAndOpen(popup, url, m.name, () => setBusyId(null));
      } else {
        try { popup?.close(); } catch { /* ignore */ }
        setBusyId(null);
        notify(t('modules.startedNoUrl', { name: m.name }), 'warning');
      }
    } catch (e) {
      try { popup?.close(); } catch { /* ignore */ }
      setBusyId(null);
      notify(t('modules.startFailed', { message: (e as Error).message }), 'error');
    }
  };

  const doStop = async (m: Module) => {
    try {
      await api.post(`/api/modules/${m.id}/stop`);
      notify(t('modules.stopped', { name: m.name }), 'success');
    } catch (e) {
      notify(t('modules.stopFailed', { message: (e as Error).message }), 'error');
    }
  };

  /** 启停前风险确认（§6.1 全局规范） */
  const handleStart = (m: Module) => {
    risk.ask({
      name: m.name,
      detail: t('search.entity.module'),
      onConfirm: () => doStart(m),
    });
  };

  const handleStop = (m: Module) => {
    risk.ask({
      name: m.name,
      detail: t('search.entity.module'),
      onConfirm: () => doStop(m),
    });
  };

  const handleOpen = (m: Module) => {
    if (!m.openUrl) {
      notify(t('modules.noOpenUrl'), 'warning');
      return;
    }
    const win = window.open(m.openUrl, '_blank');
    if (!win) notify(t('modules.popupBlocked'), 'warning');
  };

  /** 快捷切换置顶：已置顶则取消，否则置顶 */
  const handleTogglePin = async (m: Module) => {
    try {
      await api.put(`/api/modules/${m.id}`, { pinned: !m.pinned });
      notify(t(m.pinned ? 'modules.unpinnedToast' : 'modules.pinnedToast', { name: m.name }), 'success');
      await load();
    } catch (e) {
      notify(t('common.opFailed', { message: (e as Error).message }), 'error');
    }
  };

  const handleDelete = async (m: Module) => {
    if (!confirm(t('common.confirmDeleteModule', { name: m.name }))) return;
    await api.del(`/api/modules/${m.id}`);
    await load();
  };

  const favorites = sortByPinned(modules.filter((m) => m.favorite));
  // 查找页 ?focus=<id>：只展示单条，跳过收藏/分类/拖拽
  const focus = useFocusFilter(modules, { loading });

  // 无分类时也要让置顶项排最前
  const filtered = sortByPinned(
    active ? modules.filter((m) => results.some((r) => r.kind === 'module' && r.id === m.id)) : modules,
  );

  const baseGroups = groupByCategory(filtered, {
    categoryOrder: moduleCategoryOrder,
    respectPinned: !sortMode,
    uncategorizedLabel: t('item.uncategorized'),
  });
  const { groups, itemProps, groupProps } = useDragReorder<Module>({
    kind: 'module',
    baseGroups,
    sortMode,
    onError: (msg) => notify(t('common.saveOrderFailed', { message: msg }), 'error'),
  });
  // 最后一个仍展开的分组：添加卡片跟随它，保持网格连续排列
  const lastExpandedKey = groups.filter((g) => !collapsed[g.key]).pop()?.key ?? null;
  // 全部折叠/展开：以当前可见分组为准
  const allGroupsCollapsed = groups.length > 0 && groups.every((g) => collapsed[g.key]);
  const toggleAllGroups = () => {
    if (allGroupsCollapsed) {
      setCollapsed({});
    } else {
      setCollapsed(Object.fromEntries(groups.map((g) => [g.key, true])));
    }
  };
  /** 结束排序：重新拉取模块与分类顺序，让新顺序立即生效（否则本地仍是旧 sortOrder） */
  const exitSortMode = () => {
    setSortMode(false);
    void load();
    void loadCategoryOrder();
  };

  // 添加卡片：卡片模式为网格项（跟随最后一张），列表模式为底部整行
  const addTile =
    active || loading ? null : view === 'card' ? (
      <button className="add-tile add-tile-cell" onClick={openCreate} key="__add__">
        <span className="add-tile-icon"><IconPlus size={24} /></span>
        <span>{t('modules.addTitle')}</span>
        <small>{t('modules.addDesc')}</small>
      </button>
    ) : (
      <button className="add-tile add-tile-inline" onClick={openCreate} key="__add__">
        <span className="add-tile-icon"><IconPlus size={22} /></span>
        <span>{t('modules.addTitle')}</span>
      </button>
    );

  const renderModuleCard = (m: Module, groupKey = '') => {
    const status = statuses[m.id]?.status ?? 'stopped';
    const canOpen = status === 'running' && Boolean(m.openUrl);
    const running = status === 'running';
    const hasState = status !== 'stopped';
    const stateLabel = statusLabel(status);
    const dp = itemProps(m.id, groupKey);
    return (
      <div
        className={[
          'card',
          canOpen && !sortMode ? 'card-clickable' : '',
          m.pinned ? 'card-pinned' : '',
          hasState ? `st-${status}` : '',
          running ? 'card-running' : '',
          sortMode ? 'sortable' : '',
          dp.over ? 'drag-over' : '',
        ].filter(Boolean).join(' ')}
        key={m.id}
        title={sortMode ? t('modules.dragSort') : canOpen ? t('modules.clickToOpen') : undefined}
        onClick={sortMode || !canOpen ? undefined : () => handleOpen(m)}
        draggable={dp.draggable}
        onDragStart={dp.onDragStart}
        onDragOver={dp.onDragOver}
        onDrop={dp.onDrop}
        onDragEnd={dp.onDragEnd}
      >
        <div className="card-tools" onClick={(e) => e.stopPropagation()}>
          <button
            className={`card-tool pin ${m.pinned ? 'active' : ''}`}
            onClick={() => handleTogglePin(m)}
            title={m.pinned ? t('common.unpin') : t('common.pin')}
            aria-pressed={Boolean(m.pinned)}
          >
            <IconPin size={15} />
          </button>
          <button className="card-tool" onClick={() => openEdit(m)} title={t('common.edit')}><IconEdit size={15} /></button>
          <button className="card-tool danger" onClick={() => handleDelete(m)} title={t('common.delete')}><IconTrash size={15} /></button>
        </div>
        <div className="card-header">
          <div className={`card-icon ${hasState ? 'has-status' : ''}`}>
            <IconModules size={20} />
            {hasState && <span className={`status-dot ${status}`} title={stateLabel} />}
          </div>
          <span className="card-title">{m.name}</span>
          {active && m.category && (
            <span className="cat-chip" title={m.category}>
              <IconTag size={11} />{m.category}
            </span>
          )}
        </div>
        <div className="card-desc">{m.description || t('common.noDescription')}</div>
        {running ? (
          <div className="card-status-line"><span className="flag flag-running">{t('status.running')}</span></div>
        ) : (
          <StatusDot status={status} />
        )}
        {statuses[m.id]?.currentStep && (
          <div className="meta-row">{t('modules.currentStep', { step: translateSys(statuses[m.id].currentStep) })}</div>
        )}
        {m.openUrl && <div className="meta-row">🔗 {m.openUrl}</div>}
        <div className="card-actions" onClick={(e) => e.stopPropagation()}>
          <button className="btn small" onClick={() => handleStart(m)} disabled={status === 'starting' || status === 'running'}>
            <IconPlay size={14} /> {t('common.start')}
          </button>
          <button className="btn small secondary" onClick={() => handleStop(m)} disabled={status === 'stopped' || status === 'stopping'}>
            <IconStop size={14} /> {t('common.stop')}
          </button>
          <button className="btn small secondary" onClick={() => handleOpen(m)} disabled={!m.openUrl}>
            <IconExternal size={14} /> {t('common.open')}
          </button>
        </div>
        {busyId === m.id && (
          <div className="card-busy" onClick={(e) => e.stopPropagation()}>
            <span className="spinner" />
            <span className="busy-text">{busyText}</span>
          </div>
        )}
      </div>
    );
  };

  const renderModuleRow = (m: Module, groupKey = '') => {
    const status = statuses[m.id]?.status ?? 'stopped';
    const canOpen = status === 'running' && Boolean(m.openUrl);
    const running = status === 'running';
    const hasState = status !== 'stopped';
    const dp = itemProps(m.id, groupKey);
    return (
      <div
        className={[
          'list-row',
          canOpen && !sortMode ? 'list-clickable' : '',
          m.pinned ? 'row-pinned' : '',
          hasState ? `st-${status}` : '',
          sortMode ? 'sortable' : '',
          dp.over ? 'drag-over' : '',
        ].filter(Boolean).join(' ')}
        key={m.id}
        title={sortMode ? t('modules.dragSort') : canOpen ? t('modules.clickToOpenRow') : undefined}
        onClick={sortMode || !canOpen ? undefined : () => handleOpen(m)}
        draggable={dp.draggable}
        onDragStart={dp.onDragStart}
        onDragOver={dp.onDragOver}
        onDrop={dp.onDrop}
        onDragEnd={dp.onDragEnd}
      >
        <div className={`list-icon ${hasState ? 'has-status' : ''}`}>
          <IconModules size={20} />
          {hasState && <span className={`status-dot ${status}`} title={statusLabel(status)} />}
        </div>
        <div className="list-main">
          <div className="list-name">
            {m.name}
            {active && m.category && (
              <span className="cat-chip" title={m.category}>
                <IconTag size={11} />{m.category}
              </span>
            )}
          </div>
          <div className="list-desc">{m.description || t('common.noDescription')}</div>
        </div>
        <div className="list-status">
          {running ? <span className="flag flag-running">{t('status.running')}</span> : <StatusDot status={status} />}
        </div>
        <div className="list-actions" onClick={(e) => e.stopPropagation()}>
          <button className="btn small" onClick={() => handleStart(m)} disabled={status === 'starting' || status === 'running'}><IconPlay size={14} /> {t('common.start')}</button>
          <button className="btn small secondary" onClick={() => handleStop(m)} disabled={status === 'stopped' || status === 'stopping'}><IconStop size={14} /> {t('common.stop')}</button>
          <button className="btn small secondary" onClick={() => handleOpen(m)} disabled={!m.openUrl}><IconExternal size={14} /> {t('common.open')}</button>
          <span className="list-tools">
            <button
              className={`card-tool pin ${m.pinned ? 'active' : ''}`}
              onClick={() => handleTogglePin(m)}
              title={m.pinned ? t('common.unpin') : t('common.pin')}
            >
              <IconPin size={15} />
            </button>
            <button className="card-tool" onClick={() => openEdit(m)} title={t('common.edit')}><IconEdit size={15} /></button>
            <button className="card-tool danger" onClick={() => handleDelete(m)} title={t('common.delete')}><IconTrash size={15} /></button>
          </span>
        </div>
        {busyId === m.id && (
          <div className="list-busy" onClick={(e) => e.stopPropagation()}>
            <span className="spinner" />
            <span className="busy-text">{busyText}</span>
          </div>
        )}
      </div>
    );
  };

  return (
    <div>
      <div className="toolbar">
        <div className="toolbar-spacer" />
        <div className={`search-inline ${searchOpen ? 'open' : ''}`}>
          {searchOpen ? (
            <>
              <IconSearch size={18} />
              <input
                ref={searchRef}
                className="search-input"
                placeholder={t('common.searchPlaceholder')}
                onChange={(e) => search(e.target.value)}
                onBlur={() => { if (!searchRef.current?.value) closeSearch(); }}
              />
              <button className="search-close" onClick={closeSearch} title={t('common.closeSearch')}>
                <IconClose size={16} />
              </button>
            </>
          ) : (
            <button className="icon-btn" onClick={openSearch} title={t('common.search')}>
              <IconSearch size={18} />
            </button>
          )}
        </div>
        <FavToggleButton
          count={favorites.length}
          open={favOpen}
          onToggle={() => setFavOpen((v) => !v)}
        />
        <CollapseAllButton
          allCollapsed={allGroupsCollapsed}
          disabled={!hasAnyCategory(filtered) || groups.length === 0 || sortMode || focus.active}
          onToggle={toggleAllGroups}
        />
        <button
          className={`icon-btn ${sortMode ? 'active-sort' : ''}`}
          onClick={() => (sortMode ? exitSortMode() : setSortMode(true))}
          title={sortMode ? t('common.finishSort') : t('common.reorder')}
          disabled={active || focus.active || filtered.length < 2}
        >
          <IconSort size={18} />
        </button>
        <div className="view-toggle" title={t('common.toggleView')}>
          <button
            className={view === 'card' ? 'active' : ''}
            onClick={() => toggleView('card')}
            title={t('common.cardView')}
          >
            <IconCardView size={17} />
          </button>
          <button
            className={view === 'list' ? 'active' : ''}
            onClick={() => toggleView('list')}
            title={t('common.listView')}
          >
            <IconListView size={17} />
          </button>
        </div>
      </div>


      {sortMode && (
        <div className="sort-hint">
          <IconGrip size={15} />
          {t('modules.sortHint')}
        </div>
      )}

      {focus.focusId && (
        <FocusBanner name={focus.focused?.name} missing={focus.missing} onClear={focus.clear} />
      )}

      {focus.active ? (
        <div className={view === 'card' ? 'grid' : 'list-view'}>
          {focus.items.map((m) => (view === 'card' ? renderModuleCard(m) : renderModuleRow(m)))}
        </div>
      ) : loading ? (
        <div className="empty">
          <div className="empty-icon"><IconModules size={28} /></div>
          <div className="empty-title">{t('common.loading')}</div>
        </div>
      ) : filtered.length === 0 ? (
        <div className="empty">
          <div className="empty-icon"><IconInbox size={28} /></div>
          <div className="empty-title">{active ? t('modules.emptySearchTitle') : t('modules.emptyTitle')}</div>
          <div className="empty-desc">
            {active ? t('modules.emptySearchDesc') : t('modules.emptyDesc')}
          </div>
          {!active && <div className="empty-add-slot">{addTile}</div>}
        </div>
      ) : (
        <>
          {!active && favOpen && (
            <FavoriteGroup
              items={favorites}
              view={view}
              renderItem={(m) => (view === 'card' ? renderModuleCard(m) : renderModuleRow(m))}
            />
          )}
          {hasAnyCategory(filtered) ? (
        groups.map((g, gi) => {
          const isCollapsed = collapsed[g.key];
          const isLast = gi === groups.length - 1;
          const gp = groupProps(g.key);
          return (
            <section
              className={`group ${sortMode ? 'group-sortable' : ''} ${
                gp.over ? 'group-drag-over' : ''
              }`}
              key={g.key}
            >
              <button
                className="group-head"
                onClick={() => (sortMode ? undefined : toggleCollapse(g.key))}
                aria-expanded={!isCollapsed}
                draggable={gp.draggable}
                onDragStart={gp.onDragStart}
                onDragOver={gp.onDragOver}
                onDrop={gp.onDrop}
                onDragEnd={gp.onDragEnd}
                title={sortMode ? t('modules.dragCategory') : undefined}
              >
                <IconChevronDown size={16} className={`group-chevron ${isCollapsed ? 'collapsed' : ''}`} />
                {g.uncategorized ? null : <IconTag size={16} className="group-icon" />}
                <span className="group-title">{g.label}</span>
                <span className="group-count">{g.items.length}</span>
              </button>
              {!isCollapsed && (
                <div className={view === 'card' ? 'grid' : 'list-view'}>
                  {g.items.map((m) => (view === 'card' ? renderModuleCard(m, g.key) : renderModuleRow(m, g.key)))}
                  {view === 'card' && !sortMode && g.key === lastExpandedKey && addTile}
                </div>
              )}
            </section>
          );
        })
      ) : (
        <div className={view === 'card' ? 'grid' : 'list-view'}>
          {groups[0]?.items.map((m) => (view === 'card' ? renderModuleCard(m, groups[0].key) : renderModuleRow(m, groups[0].key)))}
          {view === 'card' && !sortMode && addTile}
        </div>
      )}
      {/* 所有分组都折叠时的兜底入口（否则添加卡片会随分组一起消失） */}
      {view === 'card' && !sortMode && lastExpandedKey === null && (
        <div className="grid grid-add">{addTile}</div>
      )}

          {/* 列表模式：添加按钮置底 */}
          {view === 'list' && addTile}
        </>
      )}

      {showForm && (
        <ModuleForm
          initial={editing ?? undefined}
          existingCategories={[...new Set(modules.map((m) => m.category).filter(Boolean) as string[])]}
          onClose={() => { setShowForm(false); setEditing(null); }}
          onSaved={() => void load()}
        />
      )}

      <RiskConfirmHost request={risk.request} onClose={risk.close} />
    </div>
  );
}

function ModuleForm({
  initial,
  existingCategories,
  onClose,
  onSaved,
}: {
  initial?: Module;
  existingCategories: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [openUrl, setOpenUrl] = useState(initial?.openUrl ?? '');
  const [pinned, setPinned] = useState(initial?.pinned ?? false);
  const [favorite, setFavorite] = useState(initial?.favorite ?? false);
  const [category, setCategory] = useState(initial?.category ?? '');
  const [startSteps, setStartSteps] = useState<Step[]>(
    initial?.start.steps.length ? initial.start.steps.map((s) => ({ ...s })) : [{ ...EMPTY_STEP }],
  );
  const [stopSteps, setStopSteps] = useState<Step[]>(
    initial?.stop.steps.length ? initial.stop.steps.map((s) => ({ ...s })) : [],
  );
  const [healthChecks, setHealthChecks] = useState<HealthCheck[]>(
    initial?.healthChecks.map((h) => ({ ...h })) ?? [],
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const addStep = (which: 'start' | 'stop') => {
    if (which === 'start') setStartSteps((s) => [...s, { ...EMPTY_STEP }]);
    else setStopSteps((s) => [...s, { ...EMPTY_STEP }]);
  };
  const updateStep = (which: 'start' | 'stop', idx: number, patch: Partial<Step>) => {
    const setter = which === 'start' ? setStartSteps : setStopSteps;
    setter((s) => s.map((st, i) => (i === idx ? { ...st, ...patch } : st)));
  };
  const removeStep = (which: 'start' | 'stop', idx: number) => {
    const setter = which === 'start' ? setStartSteps : setStopSteps;
    setter((s) => s.filter((_, i) => i !== idx));
  };
  const addCheck = () => setHealthChecks((c) => [...c, { type: 'url', target: '', interval: 3, timeout: 3 }]);

  const save = async () => {
    if (!name.trim()) { setError(t('modules.nameRequired')); return; }
    setSaving(true);
    setError('');
    const payload = {
      name,
      description,
      openUrl: openUrl || undefined,
      pinned,
      favorite,
      category: category.trim() || undefined,
      start: { steps: startSteps.filter((s) => s.command.trim()) },
      stop: { steps: stopSteps.filter((s) => s.command.trim()) },
      healthChecks: healthChecks.filter((h) => h.target.trim()),
    };
    try {
      if (initial) await api.put(`/api/modules/${initial.id}`, payload);
      else await api.post('/api/modules', payload);
      onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{initial ? t('modules.formEdit', { name: initial.name }) : t('modules.formCreate')}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}><IconClose size={18} /></button>
        </div>

        <div className="form">
          <div className="form-grid">
            <div className="form-row">
              <label>{t('modules.fieldName')}</label>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('modules.namePlaceholder')} />
            </div>
            <div className="form-row">
              <label>{t('modules.fieldOpenUrl')}</label>
              <input value={openUrl} onChange={(e) => setOpenUrl(e.target.value)} placeholder="http://127.0.0.1:3015" />
            </div>
          </div>
          <div className="form-row">
            <label>{t('modules.fieldDesc')}</label>
            <AutoGrowTextarea
              className="desc-input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('modules.descPlaceholder')}
              minRows={2}
              maxHeight={160}
            />
          </div>

          <div className="form-section">
            <div className="form-section-head"><div><span className="form-section-title">{t('modules.displaySection')}</span><span className="form-section-hint">{t('modules.displayHint')}</span></div></div>
            <div className="toggle-grid">
              <ToggleRow
                icon="pin"
                title={t('modules.pinTitle')}
                desc={t('modules.pinDesc')}
                checked={pinned}
                onChange={setPinned}
              />
              <ToggleRow
                icon="star"
                title={t('modules.favTitle')}
                desc={t('modules.favDesc')}
                checked={favorite}
                onChange={setFavorite}
                accent="warning"
              />
            </div>
            <CategoryInput value={category} onChange={setCategory} existing={existingCategories} />
          </div>

          <PipelineEditor
            title={t('modules.startPipeline')}
            hint={t('modules.startPipelineHint')}
            steps={startSteps}
            onChange={(p, i) => updateStep('start', i, p)}
            onRemove={(i) => removeStep('start', i)}
            onAdd={() => addStep('start')}
          />

          <PipelineEditor
            title={t('modules.stopPipeline')}
            hint={t('modules.stopPipelineHint')}
            steps={stopSteps}
            onChange={(p, i) => updateStep('stop', i, p)}
            onRemove={(i) => removeStep('stop', i)}
            onAdd={() => addStep('stop')}
          />

          <div className="form-section">
            <div className="form-section-head">
              <div>
                <span className="form-section-title">{t('modules.health')}</span>
                <span className="form-section-hint">{t('modules.healthHint')}</span>
              </div>
              <button className="btn secondary small" type="button" onClick={addCheck}><IconPlus size={14} /> {t('common.add')}</button>
            </div>
            {healthChecks.map((h, i) => (
              <div className="check-row" key={`h${i}`}>
                <select
                  value={h.type}
                  onChange={(e) => setHealthChecks((c) => c.map((x, j) => (j === i ? { ...x, type: e.target.value as HealthCheck['type'] } : x)))}
                >
                  <option value="url">URL</option>
                  <option value="port">{t('modules.healthPort')}</option>
                  <option value="script">{t('modules.healthScript')}</option>
                </select>
                {h.type === 'script' ? (
                  <PathPickerInput
                    value={h.target}
                    onChange={(p) => setHealthChecks((c) => c.map((x, j) => (j === i ? { ...x, target: p } : x)))}
                    kinds={['file']}
                    placeholder={t('modules.healthTargetPlaceholder')}
                  />
                ) : (
                  <input
                    value={h.target}
                    placeholder={h.type === 'url' ? 'http://127.0.0.1:3015' : '127.0.0.1:8483'}
                    onChange={(e) => setHealthChecks((c) => c.map((x, j) => (j === i ? { ...x, target: e.target.value } : x)))}
                  />
                )}
                <button className="row-remove" type="button" onClick={() => setHealthChecks((c) => c.filter((_, j) => j !== i))} title={t('common.remove')}><IconTrash size={15} /></button>
              </div>
            ))}
          </div>

          {error && <div className="form-error">{error}</div>}
        </div>

        <div className="modal-footer">
          <button className="btn secondary" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn" onClick={save} disabled={saving}>{saving ? t('common.saving') : t('common.save')}</button>
        </div>
      </div>
    </div>
  );
}
