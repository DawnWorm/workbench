import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { PipelineDef, PipelineRequiredParam, RiskLevel, Settings } from '@workbench/shared';
import { api } from '../api/client';
import { useEntitySearch } from '../api/useSearch';
import { useFavoriteToggle, FavToggleButton, FavoriteGroup } from '../components/FavoriteSection';
import { CollapseAllButton } from '../components/CollapseAllButton';
import { FocusBanner } from '../components/FocusBanner';
import { useFocusFilter } from '../hooks/useFocusFilter';
import { useDragReorder } from '../components/useDragReorder';
import { CategoryInput } from '../components/ItemSettings';
import { loadViewMode, saveViewMode, type ViewMode } from '../components/viewMode';
import { loadCollapsed, saveCollapsed } from '../components/collapseState';
import { groupByCategory, hasAnyCategory, sortByPinned } from '../components/grouping';
import { PipelineTransferModal } from '../components/PipelineTransferModal';
import { PipelineParamModal } from '../components/runtime/PipelineParamModal';
import { RiskConfirmHost, useRiskConfirm } from '../components/RiskConfirmHost';
import { EntityPreviewModal } from '../components/preview/EntityPreviewModal';
import { notify } from '../components/NoticeHost';
import { useI18n } from '../i18n';
import {
  IconPipelines,
  IconSearch,
  IconPlus,
  IconEdit,
  IconTrash,
  IconInbox,
  IconClose,
  IconListView,
  IconCardView,
  IconPin,
  IconStar,
  IconChevronDown,
  IconTag,
  IconSort,
  IconGrip,
  IconCopy,
  IconDownload,
  IconUpload,
  IconMore,
  IconPlay,
  IconFile,
} from '../components/Icons';

/** 是否有引用的工具已被删除 */
function hasMissingTool(p: PipelineDef): boolean {
  return p.steps.some((s) => s.scripts.some((sc) => sc.source === 'tool' && sc.available === false));
}

/** 列表/卡片展示用描述：仅展示步骤名称（如「1. 更新代码，2. 编译前端」）；无步骤时回退为用户描述文本 */
function displayDesc(desc: string): string {
  const block = /<!--\s*wb:steps:start\s*-->([\s\S]*?)<!--\s*wb:steps:end\s*-->/.exec(desc);
  if (block) {
    const names = [...block[1].matchAll(/^###\s*(\d+)\.\s*(.+)$/gm)]
      .map((m) => ({ no: m[1], name: m[2].trim() }))
      .filter((x) => x.name && x.name !== '—');
    if (names.length > 0) return names.map((x) => `${x.no}. ${x.name}`).join('，');
  }
  return desc.replace(/<!--\s*wb:steps:(start|end)\s*-->/g, '').trim();
}

export function PipelinesPage() {
  const { t: tr } = useI18n();
  const navigate = useNavigate();
  const [pipelines, setPipelines] = useState<PipelineDef[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<ViewMode>(() => loadViewMode('pipelines'));
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const { results, search, active, clear } = useEntitySearch('pipeline');
  const risk = useRiskConfirm();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => loadCollapsed('pipelines'));
  useEffect(() => {
    saveCollapsed('pipelines', collapsed);
  }, [collapsed]);
  const toggleCollapse = (key: string) => setCollapsed((c) => ({ ...c, [key]: !c[key] }));
  const [favOpen, setFavOpen] = useFavoriteToggle('pipeline');

  const [sortMode, setSortMode] = useState(false);
  const [categoryOrder, setCategoryOrder] = useState<string[]>([]);

  const [batchDeleteMode, setBatchDeleteMode] = useState(false);
  const [batchCategoryMode, setBatchCategoryMode] = useState(false);
  const [batchSel, setBatchSel] = useState<Set<string>>(new Set());
  const [batchCategoryInput, setBatchCategoryInput] = useState('');
  const [batchCategoryTouched, setBatchCategoryTouched] = useState(false);

  const [transfer, setTransfer] = useState<'export' | 'import' | null>(null);
  const [toolbarMenuOpen, setToolbarMenuOpen] = useState(false);
  const [cardMenuFor, setCardMenuFor] = useState<string | null>(null);
  // 预览弹窗：当前预览的流水线 id
  const [previewFor, setPreviewFor] = useState<string | null>(null);

  const [paramFor, setParamFor] = useState<PipelineDef | null>(null);
  const [paramList, setParamList] = useState<PipelineRequiredParam[]>([]);

  const load = async () => {
    try {
      setPipelines(await api.get<PipelineDef[]>('/api/pipelines'));
    } finally {
      setLoading(false);
    }
  };
  const loadCategoryOrder = async () => {
    try {
      const st = await api.get<Settings>('/api/settings');
      setCategoryOrder(st.pipelineCategoryOrder ?? []);
    } catch {
      /* 忽略 */
    }
  };
  useEffect(() => {
    void load();
    void loadCategoryOrder();
  }, []);

  const toggleView = (v: ViewMode) => {
    setView(v);
    saveViewMode('pipelines', v);
  };
  const openSearch = () => {
    setSearchOpen(true);
    setTimeout(() => searchRef.current?.focus(), 0);
  };
  const closeSearch = () => {
    clear();
    setSearchOpen(false);
  };

  const riskLabel = (r: RiskLevel) =>
    r === 'high' ? tr('tools.riskHigh') : r === 'medium' ? tr('tools.riskMedium') : tr('tools.riskLow');

  // ---- 执行 ----
  const executePipelineNow = async (p: PipelineDef, args?: Record<string, string>) => {
    try {
      const res = await api.post<{ runId: string }>(`/api/pipelines/${p.id}/execute`, {
        args: args ?? {},
      });
      navigate(`/pipelines/${p.id}/runs/${res.runId}`);
    } catch (e) {
      notify(tr('pipelines.startFailed', { message: (e as Error).message }), 'error');
    }
  };
  /** 执行前风险确认（§6.1 全局规范） */
  const doExecute = (p: PipelineDef, args?: Record<string, string>) => {
    risk.ask({
      name: p.name,
      risk: p.risk,
      detail: tr('search.entity.pipeline'),
      onConfirm: () => executePipelineNow(p, args),
    });
  };

  const handleRun = async (p: PipelineDef) => {
    if (hasMissingTool(p)) {
      notify(tr('pipelines.toolMissingWarn'), 'warning');
      return;
    }
    if (!p.steps || p.steps.length === 0) {
      notify(tr('pipelines.noStepsWarn'), 'warning');
      return;
    }
    try {
      const list = await api.get<PipelineRequiredParam[]>(`/api/pipelines/${p.id}/params`);
      if (list.length > 0) {
        setParamList(list);
        setParamFor(p);
        return;
      }
      void doExecute(p, {});
    } catch (e) {
      notify(tr('common.opFailed', { message: (e as Error).message }), 'error');
    }
  };

  // ---- 单条操作 ----
  const handleCopy = async (p: PipelineDef) => {
    const name = `${p.name} ${tr('tools.copySuffix')}`;
    try {
      await api.post(`/api/pipelines/${p.id}/duplicate`, { name });
      notify(tr('pipelines.copiedToast', { name }), 'success');
      void load();
    } catch (e) {
      notify(tr('common.opFailed', { message: (e as Error).message }), 'error');
    }
  };
  const togglePin = async (p: PipelineDef) => {
    try {
      await api.put(`/api/pipelines/${p.id}`, { pinned: !p.pinned });
      void load();
    } catch (e) {
      notify(tr('common.opFailed', { message: (e as Error).message }), 'error');
    }
  };
  const toggleFav = async (p: PipelineDef) => {
    try {
      await api.put(`/api/pipelines/${p.id}`, { favorite: !p.favorite });
      void load();
    } catch (e) {
      notify(tr('common.opFailed', { message: (e as Error).message }), 'error');
    }
  };
  const handleDelete = async (p: PipelineDef) => {
    if (!confirm(tr('pipelines.deleteConfirm', { name: p.name }))) return;
    try {
      await api.del(`/api/pipelines/${p.id}`);
      void load();
    } catch (e) {
      notify(tr('common.opFailed', { message: (e as Error).message }), 'error');
    }
  };

  // ---- 批量 ----
  const enterBatchDelete = () => {
    setSortMode(false);
    setBatchCategoryMode(false);
    setBatchSel(new Set());
    setBatchDeleteMode(true);
  };
  const exitBatchDelete = () => {
    setBatchDeleteMode(false);
    setBatchSel(new Set());
  };
  const enterBatchCategory = () => {
    setSortMode(false);
    setBatchDeleteMode(false);
    setBatchSel(new Set());
    setBatchCategoryInput('');
    setBatchCategoryTouched(false);
    setBatchCategoryMode(true);
  };
  const exitBatchCategory = () => {
    setBatchCategoryMode(false);
    setBatchSel(new Set());
  };
  const toggleBatchSel = (id: string) =>
    setBatchSel((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleGroupSel = (ids: string[], select: boolean) =>
    setBatchSel((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (select) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  const executeBatchDelete = async () => {
    const ids = [...batchSel];
    if (ids.length === 0) return;
    if (!confirm(tr('pipelines.confirmBatchDelete', { count: ids.length }))) return;
    try {
      for (const id of ids) await api.del(`/api/pipelines/${id}`);
      exitBatchDelete();
      notify(tr('pipelines.batchDeleted', { count: ids.length }), 'success');
      await load();
    } catch (e) {
      notify(tr('common.opFailed', { message: (e as Error).message }), 'error');
    }
  };
  const firstSelectedCategory =
    [...batchSel].map((id) => pipelines.find((p) => p.id === id)?.category).find(Boolean) ?? '';
  const batchCategoryValue = batchCategoryTouched ? batchCategoryInput : firstSelectedCategory;
  const executeBatchCategory = async () => {
    const name = batchCategoryValue.trim();
    if (batchSel.size === 0 || !name) return;
    try {
      for (const id of [...batchSel]) await api.put(`/api/pipelines/${id}`, { category: name });
      const count = batchSel.size;
      exitBatchCategory();
      notify(tr('pipelines.batchCategorized', { count, category: name }), 'success');
      await load();
    } catch (e) {
      notify(tr('common.opFailed', { message: (e as Error).message }), 'error');
    }
  };
  const batchMode = batchDeleteMode || batchCategoryMode;

  // ---- 排序 / 分组 ----
  const filtered = sortByPinned(
    active ? pipelines.filter((p) => results.some((r) => r.kind === 'pipeline' && r.id === p.id)) : pipelines,
  );
  // 查找页 ?focus=<id>：只展示单条，跳过收藏/分类/拖拽
  const focus = useFocusFilter(pipelines, { loading });
  const baseGroups = groupByCategory(filtered, {
    categoryOrder,
    respectPinned: !sortMode,
    uncategorizedLabel: tr('item.uncategorized'),
  });
  const { groups, itemProps, groupProps } = useDragReorder<PipelineDef>({
    kind: 'pipeline',
    baseGroups,
    sortMode,
    onError: (msg) => alert(tr('common.saveOrderFailed', { message: msg })),
  });
  const lastExpandedKey = groups.filter((g) => !collapsed[g.key]).pop()?.key ?? null;
  const allGroupsCollapsed = groups.length > 0 && groups.every((g) => collapsed[g.key]);
  const toggleAllGroups = () => {
    if (allGroupsCollapsed) setCollapsed({});
    else setCollapsed(Object.fromEntries(groups.map((g) => [g.key, true])));
  };
  const exitSortMode = () => {
    setSortMode(false);
    void load();
    void loadCategoryOrder();
  };
  const favorites = sortByPinned(pipelines.filter((p) => p.favorite));

  const riskBadge = (p: PipelineDef) => {
    if (!p.risk) return null;
    return (
      <span className={`flag flag-risk risk-${p.risk}`} title={`${tr('tools.riskLabel')}: ${riskLabel(p.risk)}`}>
        <span className="risk-dot" /> {riskLabel(p.risk)}
      </span>
    );
  };

  const menuItems = (p: PipelineDef) => (
    <>
      <div className="menu-backdrop" onClick={() => setCardMenuFor(null)} />
      <div className="dropdown-menu">
        <button onClick={() => { setCardMenuFor(null); navigate(`/pipelines/${p.id}/edit`); }}>
          <IconEdit size={16} /> {tr('pipelines.editAction')}
        </button>
        <button onClick={() => { setCardMenuFor(null); setPreviewFor(p.id); }}>
          <IconFile size={16} /> {tr('preview.action')}
        </button>
        <button onClick={() => { setCardMenuFor(null); void handleCopy(p); }}>
          <IconCopy size={16} /> {tr('common.copy')}
        </button>
        <button onClick={() => { setCardMenuFor(null); void togglePin(p); }}>
          <IconPin size={16} /> {p.pinned ? tr('common.unpin') : tr('common.pin')}
        </button>
        <button onClick={() => { setCardMenuFor(null); void toggleFav(p); }}>
          <IconStar size={16} /> {tr('common.favorite')}
        </button>
        <div className="dropdown-sep" />
        <button className="danger" onClick={() => { setCardMenuFor(null); void handleDelete(p); }}>
          <IconTrash size={16} /> {tr('common.delete')}
        </button>
      </div>
    </>
  );

  // 卡片：右上角浮动菜单
  const cardMoreMenu = (p: PipelineDef) => (
    <div className={`card-tools ${cardMenuFor === p.id ? 'menu-open' : ''}`} onClick={(e) => e.stopPropagation()}>
      <div className="menu-anchor">
        <button
          className={`card-tool ${cardMenuFor === p.id ? 'active' : ''}`}
          onClick={() => setCardMenuFor((v) => (v === p.id ? null : p.id))}
          title={tr('common.more')}
          aria-expanded={cardMenuFor === p.id}
        >
          <IconMore size={15} />
        </button>
        {cardMenuFor === p.id && menuItems(p)}
      </div>
    </div>
  );

  const renderCard = (p: PipelineDef, groupKey = '') => {
    const dp = itemProps(p.id, groupKey);
    const selected = batchSel.has(p.id);
    const missing = hasMissingTool(p);
    return (
      <div
        className={[
          'card',
          'card-clickable',
          p.pinned ? 'card-pinned' : '',
          sortMode ? 'sortable' : '',
          batchMode ? 'batch-selectable' : '',
          batchMode && selected ? 'batch-selected' : '',
          dp.over ? 'drag-over' : '',
        ].filter(Boolean).join(' ')}
        key={`c-${p.id}`}
        title={sortMode ? tr('modules.dragSort') : batchMode ? tr('pipelines.batchSelectHint') : undefined}
        onClick={
          batchMode
            ? () => toggleBatchSel(p.id)
            : sortMode
              ? undefined
              : () => setPreviewFor(p.id)
        }
        draggable={dp.draggable}
        onDragStart={dp.onDragStart}
        onDragOver={dp.onDragOver}
        onDrop={dp.onDrop}
        onDragEnd={dp.onDragEnd}
      >
        {batchMode && (
          <input
            type="checkbox"
            className="batch-check"
            checked={selected}
            onChange={() => toggleBatchSel(p.id)}
            onClick={(e) => e.stopPropagation()}
            aria-label={p.name}
          />
        )}
        {!batchMode && !sortMode && cardMoreMenu(p)}
        <div className="card-header">
          <div className="card-icon"><IconPipelines size={20} /></div>
          <span className="card-title">{p.name}</span>
        </div>
        <div className="card-desc md-clamp">
          {displayDesc(p.description) || tr('common.noDescription')}
        </div>
        <div className="card-foot">
          <span className="card-meta">
            {riskBadge(p)}
            {p.favorite && (
              <span className="flag flag-fav" title={tr('common.favorite')}>
                <IconStar size={12} />{tr('common.favorite')}
              </span>
            )}
            {missing && <span className="flag flag-risk risk-high">{tr('pipelines.toolMissingWarn')}</span>}
          </span>
          <div className="card-actions" onClick={(e) => e.stopPropagation()}>
            <button
              className="btn small secondary"
              onClick={() => void handleRun(p)}
              disabled={missing || batchMode}
            >
              <IconPlay size={14} /> {tr('pipelines.runAction')}
            </button>
          </div>
        </div>
      </div>
    );
  };

  const renderRow = (p: PipelineDef, groupKey = '') => {
    const dp = itemProps(p.id, groupKey);
    const selected = batchSel.has(p.id);
    const missing = hasMissingTool(p);
    return (
      <div
        className={[
          'list-row',
          'list-clickable',
          p.pinned ? 'row-pinned' : '',
          sortMode ? 'sortable' : '',
          batchMode ? 'batch-selectable' : '',
          batchMode && selected ? 'batch-selected' : '',
          dp.over ? 'drag-over' : '',
        ].filter(Boolean).join(' ')}
        key={`r-${p.id}`}
        title={sortMode ? tr('modules.dragSort') : batchMode ? tr('pipelines.batchSelectHint') : undefined}
        onClick={
          batchMode
            ? () => toggleBatchSel(p.id)
            : sortMode
              ? undefined
              : () => setPreviewFor(p.id)
        }
        draggable={dp.draggable}
        onDragStart={dp.onDragStart}
        onDragOver={dp.onDragOver}
        onDrop={dp.onDrop}
        onDragEnd={dp.onDragEnd}
      >
        {batchMode && (
          <input
            type="checkbox"
            className="batch-check"
            checked={selected}
            onChange={() => toggleBatchSel(p.id)}
            onClick={(e) => e.stopPropagation()}
            aria-label={p.name}
          />
        )}
        <div className="list-icon"><IconPipelines size={20} /></div>
        <div className="list-main">
          <div className="list-name">
            {p.name}
            {riskBadge(p)}
            {p.favorite && <IconStar size={13} className="inline-star" />}
            {missing && <span className="flag flag-risk risk-high">{tr('pipelines.toolMissingWarn')}</span>}
          </div>
          <div className="list-desc md-clamp">
            {displayDesc(p.description) || tr('common.noDescription')}
          </div>
        </div>
        <div className="list-actions" onClick={(e) => e.stopPropagation()}>
          <button
            className="btn small secondary"
            onClick={() => void handleRun(p)}
            disabled={missing || batchMode}
          >
            <IconPlay size={14} /> {tr('pipelines.runAction')}
          </button>
          {!batchMode && !sortMode && (
            <span className="list-tools">
              <button
                className={`card-tool pin ${p.pinned ? 'active' : ''}`}
                onClick={() => void togglePin(p)}
                title={p.pinned ? tr('common.unpin') : tr('common.pin')}
              >
                <IconPin size={15} />
              </button>
              <button className="card-tool" onClick={() => void handleCopy(p)} title={tr('common.copy')}>
                <IconCopy size={15} />
              </button>
              <button className="card-tool" onClick={() => navigate(`/pipelines/${p.id}/edit`)} title={tr('common.edit')}>
                <IconEdit size={15} />
              </button>
              <button className="card-tool" onClick={() => setPreviewFor(p.id)} title={tr('preview.action')}>
                <IconFile size={15} />
              </button>
              <button className="card-tool danger" onClick={() => void handleDelete(p)} title={tr('common.delete')}>
                <IconTrash size={15} />
              </button>
            </span>
          )}
        </div>
      </div>
    );
  };

  const addTile = active ? null : view === 'card' ? (
    <button className="add-tile add-tile-cell" onClick={() => navigate('/pipelines/new')} key="__add__">
      <span className="add-tile-icon"><IconPlus size={24} /></span>
      <span>{tr('pipelines.createAction')}</span>
      <small>{tr('pipelines.addDesc')}</small>
    </button>
  ) : (
    <button className="add-tile add-tile-inline" onClick={() => navigate('/pipelines/new')} key="__add__">
      <span className="add-tile-icon"><IconPlus size={22} /></span>
      <span>{tr('pipelines.createAction')}</span>
    </button>
  );

  return (
    <div className="page">
      <div className="toolbar">
        <button className="btn small toolbar-create" onClick={() => navigate('/pipelines/new')}>
          <IconPlus size={16} /> {tr('pipelines.createAction')}
        </button>
        <div className="toolbar-group toolbar-data">
          <button className="btn small secondary" onClick={() => setTransfer('import')} title={tr('pipelines.importTitle')}>
            <IconUpload size={15} /> <span className="btn-label">{tr('common.import')}</span>
          </button>
          <button className="btn small secondary" onClick={() => setTransfer('export')} disabled={pipelines.length === 0} title={tr('pipelines.exportTitle')}>
            <IconDownload size={15} /> <span className="btn-label">{tr('common.export')}</span>
          </button>
        </div>
        <div className="toolbar-spacer" />
        <div className={`search-inline ${searchOpen ? 'open' : ''}`}>
          {searchOpen ? (
            <>
              <IconSearch size={18} />
              <input
                ref={searchRef}
                className="search-input"
                placeholder={tr('common.searchPlaceholder')}
                onChange={(e) => search(e.target.value)}
                onBlur={() => {
                  if (!searchRef.current?.value) closeSearch();
                }}
              />
              <button className="search-close" onClick={closeSearch} title={tr('common.closeSearch')}>
                <IconClose size={16} />
              </button>
            </>
          ) : (
            <button className="icon-btn" onClick={openSearch} title={tr('common.search')}>
              <IconSearch size={18} />
            </button>
          )}
        </div>
        <FavToggleButton count={favorites.length} open={favOpen} onToggle={() => setFavOpen((v) => !v)} />
        <CollapseAllButton
          allCollapsed={allGroupsCollapsed}
          disabled={!hasAnyCategory(filtered) || groups.length === 0 || sortMode || focus.active}
          onToggle={toggleAllGroups}
        />
        <div className="view-toggle" title={tr('common.toggleView')}>
          <button className={view === 'card' ? 'active' : ''} onClick={() => toggleView('card')} title={tr('common.cardView')}>
            <IconCardView size={17} />
          </button>
          <button className={view === 'list' ? 'active' : ''} onClick={() => toggleView('list')} title={tr('common.listView')}>
            <IconListView size={17} />
          </button>
        </div>
        <div className="menu-anchor">
          <button
            className={`icon-btn ${toolbarMenuOpen ? 'active-sort' : ''}`}
            onClick={() => {
              setToolbarMenuOpen((v) => !v);
              setCardMenuFor(null);
            }}
            title={tr('common.more')}
            aria-expanded={toolbarMenuOpen}
          >
            <IconMore size={18} />
          </button>
          {toolbarMenuOpen && (
            <>
              <div className="menu-backdrop" onClick={() => setToolbarMenuOpen(false)} />
              <div className="dropdown-menu">
                <button
                  className={sortMode ? 'active' : ''}
                  onClick={() => { setToolbarMenuOpen(false); sortMode ? exitSortMode() : setSortMode(true); }}
                  disabled={active || focus.active || filtered.length < 2}
                >
                  <IconSort size={16} /> {sortMode ? tr('common.finishSort') : tr('common.reorder')}
                </button>
                <button
                  className={batchCategoryMode ? 'active' : ''}
                  onClick={() => { setToolbarMenuOpen(false); batchCategoryMode ? exitBatchCategory() : enterBatchCategory(); }}
                  disabled={pipelines.length === 0}
                >
                  <IconTag size={16} /> {batchCategoryMode ? tr('pipelines.batchCategoryExit') : tr('pipelines.batchCategory')}
                </button>
                <button
                  className={`danger ${batchDeleteMode ? 'active' : ''}`}
                  onClick={() => { setToolbarMenuOpen(false); batchDeleteMode ? exitBatchDelete() : enterBatchDelete(); }}
                  disabled={pipelines.length === 0}
                >
                  <IconTrash size={16} /> {batchDeleteMode ? tr('pipelines.batchDeleteExit') : tr('pipelines.batchDelete')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {focus.focusId && (
        <FocusBanner name={focus.focused?.name} missing={focus.missing} onClear={focus.clear} />
      )}

      {focus.active ? (
        <div className={view === 'card' ? 'grid' : 'list-view'}>
          {focus.items.map((p) => (view === 'card' ? renderCard(p) : renderRow(p)))}
        </div>
      ) : loading ? (
        <div className="empty">
          <div className="empty-icon"><IconPipelines size={28} /></div>
          <div className="empty-title">{tr('common.loading')}</div>
        </div>
      ) : filtered.length === 0 ? (
        <div className="empty">
          <div className="empty-icon"><IconInbox size={28} /></div>
          <div className="empty-title">{active ? tr('pipelines.emptySearchTitle') : tr('pipelines.emptyTitle')}</div>
          <div className="empty-desc">{active ? tr('pipelines.emptySearchDesc') : tr('pipelines.emptyDesc')}</div>
          {!active && <div className="empty-add-slot">{addTile}</div>}
        </div>
      ) : (
        <>
          {sortMode && (
            <div className="sort-hint">
              <IconGrip size={15} />
              {tr('modules.sortHint')}
            </div>
          )}
          {!active && favOpen && (
            <FavoriteGroup
              items={favorites}
              view={view}
              renderItem={(p) => (view === 'card' ? renderCard(p) : renderRow(p))}
            />
          )}
          {hasAnyCategory(filtered) ? (
            groups.map((g, gi) => {
              const isCollapsed = collapsed[g.key];
              const isLast = gi === groups.length - 1;
              const gp = groupProps(g.key);
              const groupIds = g.items.map((p) => p.id);
              const selectedCount = groupIds.filter((id) => batchSel.has(id)).length;
              const allSelected = groupIds.length > 0 && selectedCount === groupIds.length;
              return (
                <section className={`group ${sortMode ? 'group-sortable' : ''} ${gp.over ? 'group-drag-over' : ''}`} key={g.key}>
                  <div className="group-head-row">
                    {batchMode && (
                      <input
                        type="checkbox"
                        className="batch-check group-check"
                        checked={allSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = selectedCount > 0 && !allSelected;
                        }}
                        onChange={(e) => toggleGroupSel(groupIds, e.target.checked)}
                        aria-label={g.label}
                      />
                    )}
                    <button
                      className="group-head"
                      onClick={() => (sortMode ? undefined : toggleCollapse(g.key))}
                      aria-expanded={!isCollapsed}
                      draggable={gp.draggable}
                      onDragStart={gp.onDragStart}
                      onDragOver={gp.onDragOver}
                      onDrop={gp.onDrop}
                      onDragEnd={gp.onDragEnd}
                      title={sortMode ? tr('modules.dragCategory') : undefined}
                    >
                      <IconChevronDown size={16} className={`group-chevron ${isCollapsed ? 'collapsed' : ''}`} />
                      {g.uncategorized ? null : <IconTag size={16} className="group-icon" />}
                      <span className="group-title">{g.label}</span>
                      <span className="group-count">{g.items.length}</span>
                    </button>
                  </div>
                  {!isCollapsed && (
                    <div className={view === 'card' ? 'grid' : 'list-view'}>
                      {g.items.map((p) => (view === 'card' ? renderCard(p, g.key) : renderRow(p, g.key)))}
                      {view === 'card' && !sortMode && g.key === lastExpandedKey && addTile}
                    </div>
                  )}
                </section>
              );
            })
          ) : (
            <div className={view === 'card' ? 'grid' : 'list-view'}>
              {groups[0]?.items.map((p) => (view === 'card' ? renderCard(p, groups[0].key) : renderRow(p, groups[0].key)))}
              {view === 'card' && !sortMode && addTile}
            </div>
          )}
          {view === 'card' && !sortMode && lastExpandedKey === null && <div className="grid grid-add">{addTile}</div>}
          {view === 'list' && addTile}
        </>
      )}

      {batchDeleteMode && (
        <div className="batch-bar">
          <span>{tr('pipelines.batchSelected', { count: batchSel.size })}</span>
          <button className="btn danger" onClick={() => void executeBatchDelete()} disabled={batchSel.size === 0}>
            <IconTrash size={15} /> {tr('pipelines.batchDeleteAction', { count: batchSel.size })}
          </button>
          <button className="btn secondary" onClick={exitBatchDelete}>{tr('pipelines.batchDeleteExit')}</button>
        </div>
      )}
      {batchCategoryMode && (
        <div className="batch-bar">
          <span>{tr('pipelines.batchSelected', { count: batchSel.size })}</span>
          <CategoryInput
            value={batchCategoryValue}
            onChange={(v) => {
              setBatchCategoryTouched(true);
              setBatchCategoryInput(v);
            }}
            existing={[...new Set(pipelines.map((p) => p.category).filter(Boolean) as string[])]}
          />
          <button className="btn" onClick={() => void executeBatchCategory()} disabled={batchSel.size === 0}>
            {tr('pipelines.batchCategoryAction', { count: batchSel.size })}
          </button>
          <button className="btn secondary" onClick={exitBatchCategory}>{tr('pipelines.batchCategoryExit')}</button>
        </div>
      )}

      {transfer && (
        <PipelineTransferModal
          mode={transfer}
          pipelines={pipelines}
          categoryOrder={categoryOrder}
          onClose={() => setTransfer(null)}
          onDone={(msg, kind = 'info') => {
            setTransfer(null);
            notify(msg, kind);
            void load();
            void loadCategoryOrder();
          }}
        />
      )}

      {paramFor && (
        <PipelineParamModal
          pipelineName={paramFor.name}
          params={paramList}
          onSubmit={(values) => {
            const target = paramFor;
            setParamFor(null);
            void doExecute(target, values);
          }}
          onClose={() => setParamFor(null)}
        />
      )}

      {previewFor && (
        <EntityPreviewModal
          open
          kind="pipeline"
          entityId={previewFor}
          onClose={() => setPreviewFor(null)}
        />
      )}

      <RiskConfirmHost request={risk.request} onClose={risk.close} />
    </div>
  );
}
