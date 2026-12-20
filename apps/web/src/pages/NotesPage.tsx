import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  NOTE_COLOR_KEYS,
  type Note,
  type NoteColorKey,
  type NoteSearchHit,
  type NoteSummary,
  type Notebook,
} from '@workbench/shared';
import { useI18n } from '../i18n';
import { notesApi } from '../api/notes';
import { loadCollapsed, saveCollapsed, type CollapsedMap } from '../components/collapseState';
import { loadViewMode, saveViewMode, type ViewMode } from '../components/viewMode';
import { FavToggleButton, FavoriteGroup, useFavoriteToggle } from '../components/FavoriteSection';
import { FocusBanner } from '../components/FocusBanner';
import { useFocusFilter } from '../hooks/useFocusFilter';
import { CollapseAllButton } from '../components/CollapseAllButton';
import { flattenOrder, sortByPinned } from '../components/grouping';
import { useDragReorder } from '../components/useDragReorder';
import { NoteCard } from '../components/notes/NoteCard';
import { NoteRow } from '../components/notes/NoteRow';
import { NoteEditorView } from '../components/notes/NoteEditorView';
import { ExternalNotesView } from '../components/notes/ExternalNotesView';
import { NotePreviewModal } from '../components/notes/NotePreviewModal';
import { NotebookManagerModal } from '../components/notes/NotebookManagerModal';
import { NoteTransferModal } from '../components/notes/NoteTransferModal';
import { RiskConfirmHost, useRiskConfirm } from '../components/RiskConfirmHost';
import { groupNotesByNotebook, notebookOrderOf } from '../components/notes/noteGrouping';
import { NoteColorDot } from '../components/notes/NoteColorDot';
import { notify } from '../components/NoticeHost';
import type { NoteDraft } from '../components/notes/mdImport';
import {
  getDraft,
  listDrafts,
  removeDraft,
  NEW_DRAFT_KEY,
  type NoteDraftRecord,
} from '../components/notes/noteDrafts';
import {
  IconCardView,
  IconChevronDown,
  IconCircleSlash,
  IconClose,
  IconDownload,
  IconFolder,
  IconInbox,
  IconListView,
  IconMore,
  IconNotes,
  IconPalette,
  IconPlus,
  IconSearch,
  IconSort,
  IconTag,
  IconTrash,
  IconUpload,
} from '../components/Icons';

type Mode = 'normal' | 'deleteSingle' | 'deleteBatch' | 'categorize' | 'sort';

/** 笔记列表页：分组、收藏区、视图切换、检索、批量操作、导入导出 */
export function NotesPage() {
  const { t } = useI18n();
  const risk = useRiskConfirm();

  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [notebooks, setNotebooks] = useState<Notebook[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);

  const [view, setView] = useState<ViewMode>(() => loadViewMode('notes'));
  const [collapsed, setCollapsed] = useState<CollapsedMap>(() => loadCollapsed('notes'));
  const [favOpen, setFavOpen] = useFavoriteToggle('note');

  const [keyword, setKeyword] = useState('');
  const [colorFilter, setColorFilter] = useState<NoteColorKey | undefined>(undefined);
  const [searchHits, setSearchHits] = useState<NoteSearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  // 检索框：与工具 / 流水线页一致，默认收起为图标，点击展开
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const [mode, setMode] = useState<Mode>('normal');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [categorizeTarget, setCategorizeTarget] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  // 颜色筛选：折叠在检索按钮后，点击纵向展开
  const [colorMenuOpen, setColorMenuOpen] = useState(false);

  const [editorFor, setEditorFor] = useState<{
    note?: Note;
    notebookId?: string;
    initialDraft?: NoteDraftRecord;
  } | null>(null);
  // 外部 md 工作区：全页替换（复用 editorFor 的全页模式）
  const [externalOpen, setExternalOpen] = useState(false);
  // 本地临时草稿（意外退出后可恢复）：进入列表时读取
  const [storedDrafts, setStoredDrafts] = useState<NoteDraftRecord[]>(() => listDrafts());
  // 外部 Markdown 导入草稿队列：全页编辑器逐篇确认
  const [drafts, setDrafts] = useState<NoteDraft[]>([]);
  const [draftIndex, setDraftIndex] = useState(0);
  const [previewNote, setPreviewNote] = useState<Note | null>(null);
  const [previewAutoRun, setPreviewAutoRun] = useState(false);
  const [executingNoteId, setExecutingNoteId] = useState<string | undefined>(undefined);
  const [showNotebooks, setShowNotebooks] = useState(false);
  const [showTransfer, setShowTransfer] = useState(false);
  const [transferTab, setTransferTab] = useState<'export' | 'import'>('export');
  const openTransfer = (tab: 'export' | 'import') => {
    setTransferTab(tab);
    setShowTransfer(true);
  };

  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const [nb, list] = await Promise.all([notesApi.listNotebooks(), notesApi.listNotes()]);
      setNotebooks(nb);
      setNotes(list);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 检索：关键词 250ms 防抖；无关键词时仅本地颜色筛选
  useEffect(() => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    const trimmed = keyword.trim();
    if (!trimmed) {
      setSearchHits(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    searchTimer.current = setTimeout(async () => {
      try {
        const hits = await notesApi.searchNotes(trimmed, colorFilter);
        setSearchHits(hits);
      } catch (e) {
        setError((e as Error).message);
        setSearchHits([]);
      } finally {
        setSearching(false);
      }
    }, 250);
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
  }, [keyword, colorFilter]);

  const hitMap = useMemo(() => {
    const map = new Map<string, NoteSearchHit>();
    for (const hit of searchHits ?? []) map.set(hit.note.id, hit);
    return map;
  }, [searchHits]);

  /** 当前列表数据源：检索结果或全量（颜色单独筛选时走本地过滤） */
  const visibleNotes = useMemo(() => {
    if (searchHits) return searchHits.map((h) => h.note);
    if (colorFilter) return notes.filter((n) => n.color === colorFilter);
    return notes;
  }, [notes, searchHits, colorFilter]);

  const favorites = useMemo(() => sortByPinned(visibleNotes.filter((n) => n.favorite)), [visibleNotes]);
  // 查找页 ?focus=<id>：只展示单条，跳过收藏/笔记本分组/拖拽
  const focus = useFocusFilter(notes, { loading });
  const noteCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const nb of notebooks) counts[nb.id] = 0;
    for (const n of notes) if (n.notebookId) counts[n.notebookId] = (counts[n.notebookId] ?? 0) + 1;
    return counts;
  }, [notes, notebooks]);

  const baseGroups = useMemo(
    () => groupNotesByNotebook(visibleNotes, notebooks, notebooks.map((nb) => nb.id)),
    [visibleNotes, notebooks],
  );

  const postReorder = useCallback(
    async (next: typeof baseGroups) => {
      await notesApi.reorderNotes({ order: flattenOrder(next), notebookOrder: notebookOrderOf(next) });
      await load();
    },
    [load],
  );

  const { groups, itemProps, groupProps } = useDragReorder<NoteSummary>({
    baseGroups,
    sortMode: mode === 'sort',
    submit: postReorder,
    onError: setError,
  });

  const batchMode = mode === 'deleteSingle' || mode === 'deleteBatch' || mode === 'categorize';

  const enterMode = (next: Mode) => {
    setMode(next);
    setSelected(new Set());
    setCategorizeTarget('');
    setMenuOpen(false);
  };

  const exitMode = () => {
    setMode('normal');
    setSelected(new Set());
  };

  const toggleSelected = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleView = (next: ViewMode) => {
    setView(next);
    saveViewMode('notes', next);
  };

  const toggleCollapse = (key: string) => {
    setCollapsed((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      saveCollapsed('notes', next);
      return next;
    });
  };

  const allCollapsed = groups.length > 0 && groups.every((g) => collapsed[g.key]);
  const toggleAll = () => {
    const next: CollapsedMap = {};
    if (!allCollapsed) for (const g of groups) next[g.key] = true;
    setCollapsed(next);
    saveCollapsed('notes', next);
  };

  const togglePin = async (note: NoteSummary) => {
    try {
      await notesApi.updateNote(note.id, { pinned: !note.pinned });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const toggleFav = async (note: NoteSummary) => {
    try {
      await notesApi.updateNote(note.id, { favorite: !note.favorite });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const openPreview = async (note: NoteSummary) => {
    try {
      setPreviewAutoRun(false);
      setPreviewNote(await notesApi.getNote(note.id));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  /** 可执行笔记：打开预览并自动整篇执行 */
  const executeNoteNow = async (note: NoteSummary) => {
    try {
      setPreviewAutoRun(true);
      setPreviewNote(await notesApi.getNote(note.id));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  /** 执行前风险确认（§6.1 全局规范） */
  const openExec = (note: NoteSummary) => {
    risk.ask({
      name: note.name,
      detail: t('search.entity.note'),
      onConfirm: () => executeNoteNow(note),
    });
  };

  const closePreview = () => {
    setPreviewNote(null);
    setPreviewAutoRun(false);
    setExecutingNoteId(undefined);
  };

  /** 编辑：先取完整正文再打开编辑器；若存在本地临时草稿则一并恢复 */
  const openEdit = async (note: NoteSummary) => {
    try {
      const full = await notesApi.getNote(note.id);
      setEditorFor({ note: full, initialDraft: getDraft(full.id) });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  /** 新建：若存在未保存的新建草稿，则恢复它 */
  const openNew = (notebookId?: string) => {
    setEditorFor({ notebookId, initialDraft: getDraft(NEW_DRAFT_KEY) });
  };

  const refreshDrafts = () => setStoredDrafts(listDrafts());

  /** 打开本地临时草稿：已有笔记取最新正文，新建草稿直接进入编辑器 */
  const openStoredDraft = async (draft: NoteDraftRecord) => {
    if (!draft.noteId) {
      setEditorFor({ initialDraft: draft });
      return;
    }
    try {
      const full = await notesApi.getNote(draft.noteId);
      setEditorFor({ note: full, initialDraft: draft });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const discardStoredDraft = (draft: NoteDraftRecord) => {
    removeDraft(draft.key);
    refreshDrafts();
  };

  const openSearch = () => {
    setSearchOpen(true);
    setTimeout(() => searchRef.current?.focus(), 0);
  };

  const closeSearch = () => {
    setSearchOpen(false);
    setKeyword('');
  };

  /** 草稿队列：保存/放弃后前进到下一篇，全部处理完刷新列表 */
  const advanceDraft = async () => {
    if (draftIndex + 1 < drafts.length) {
      setDraftIndex(draftIndex + 1);
      return;
    }
    setDrafts([]);
    setDraftIndex(0);
    await load();
  };

  const closeEditor = () => {
    if (drafts.length > 0) void advanceDraft();
    else {
      setEditorFor(null);
      refreshDrafts();
    }
  };

  const handleEditorSaved = () => {
    if (drafts.length > 0) {
      void advanceDraft();
      return;
    }
    setEditorFor(null);
    refreshDrafts();
    void load();
  };

  const removeOne = async (note: NoteSummary) => {
    if (!window.confirm(t('common.confirmDeleteNote', { name: note.name }))) return false;
    try {
      await notesApi.deleteNote(note.id);
      await load();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };

  const confirmBatch = async () => {
    const ids = [...selected];
    if (ids.length === 0) return;
    try {
      if (mode === 'deleteBatch') {
        if (!window.confirm(t('notes.confirmBatchDelete', { count: String(ids.length) }))) return;
        await notesApi.batchDeleteNotes(ids);
        notify(t('notes.batchDeleted', { count: String(ids.length) }), 'success');
        exitMode();
        await load();
      } else if (mode === 'deleteSingle') {
        // 逐篇确认，可随时停止
        for (const id of ids) {
          const note = notes.find((n) => n.id === id);
          if (!note) continue;
          const ok = await removeOne(note);
          if (!ok) break;
        }
        exitMode();
      } else if (mode === 'categorize') {
        await notesApi.batchSetNotebook(ids, categorizeTarget || null);
        notify(t('notes.batchCategorized', { count: String(ids.length) }), 'success');
        exitMode();
        await load();
      }
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const renderItem = (note: NoteSummary, groupKey: string) => {
    const dp = itemProps(note.id, groupKey);
    const props = {
      note,
      hit: hitMap.get(note.id),
      keyword: keyword.trim() || undefined,
      selected: batchMode ? selected.has(note.id) : undefined,
      onSelect: batchMode ? () => toggleSelected(note.id) : undefined,
      onTogglePin: () => void togglePin(note),
      onToggleFav: () => void toggleFav(note),
      onEdit: () => void openEdit(note),
      onPreview: () => void openPreview(note),
      onDelete: () => void removeOne(note),
      onExec: note.executable ? () => void openExec(note) : undefined,
      executing: executingNoteId === note.id,
    };
    const wrap = (node: ReactNode) => (
      <div
        key={note.id}
        className={dp.over ? 'drag-over' : undefined}
        draggable={dp.draggable}
        onDragStart={dp.onDragStart}
        onDragOver={dp.onDragOver}
        onDrop={dp.onDrop}
        onDragEnd={dp.onDragEnd}
      >
        {node}
      </div>
    );
    if (view === 'card') return wrap(<NoteCard {...props} />);
    return wrap(<NoteRow {...props} />);
  };

  // 全页编辑器：新建 / 编辑 / Markdown 导入草稿队列均铺满内容区，不再使用弹窗
  const editingDraft = drafts[draftIndex];
  // 外部 md 工作区：全页替换，转为超级笔记后进入导入草稿队列
  if (externalOpen) {
    return (
      <ExternalNotesView
        onClose={() => setExternalOpen(false)}
        onConvertToNote={(draft) => {
          setExternalOpen(false);
          setDrafts([
            {
              draftId: `external-${Date.now()}`,
              name: draft.name,
              body: draft.body,
              sourceFiles: draft.sourceFiles,
              unresolvedRefs: [],
              executable: draft.executable,
            },
          ]);
          setDraftIndex(0);
        }}
      />
    );
  }
  if (editorFor || editingDraft) {
    return (
      <NoteEditorView
        key={editorFor?.note?.id ?? editingDraft?.draftId ?? 'new'}
        note={editorFor?.note}
        notebooks={notebooks}
        defaultNotebookId={editorFor?.notebookId}
        existingNames={notes.map((n) => n.name)}
        initialDraft={editorFor?.initialDraft}
        draft={editingDraft}
        draftLabel={
          editingDraft
            ? t('notes.draftCounter', { index: String(draftIndex + 1), total: String(drafts.length) })
            : undefined
        }
        onSaved={handleEditorSaved}
        onClose={closeEditor}
      />
    );
  }

  return (
    <div className={batchMode || mode === 'sort' ? 'batch-mode' : undefined}>
      {error && <div className="form-error">{error}</div>}
      {/* 新建 / 导入 / 导出：首要操作直接暴露在工具栏，不再藏进「更多」 */}

      {storedDrafts.length > 0 && !batchMode && mode !== 'sort' && (
        <section className="note-drafts">
          <div className="note-drafts-head">
            <IconNotes size={16} />
            <span className="note-drafts-title">
              {t('notes.unsavedDrafts', { count: String(storedDrafts.length) })}
            </span>
            <span className="field-hint">{t('notes.unsavedDraftsHint')}</span>
          </div>
          <div className="note-draft-list">
            {storedDrafts.map((d) => (
              <div key={d.key} className="note-draft-row">
                <button type="button" className="note-draft-open" onClick={() => void openStoredDraft(d)}>
                  <span className="note-draft-name">{d.name.trim() || t('notes.untitled')}</span>
                  <span className="note-draft-time">{new Date(d.updatedAt).toLocaleString()}</span>
                </button>
                <button
                  className="icon-btn"
                  title={t('common.delete')}
                  onClick={() => discardStoredDraft(d)}
                >
                  <IconTrash size={15} />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="toolbar">
        <button className="btn small toolbar-create" onClick={() => openNew()}>
          <IconPlus size={16} /> {t('notes.createTitle')}
        </button>
        <div className="toolbar-group toolbar-data">
          <button className="btn small secondary" onClick={() => setExternalOpen(true)} title={t('externalNotes.openHint')}>
            <IconFolder size={15} /> <span className="btn-label">{t('externalNotes.openFolder')}</span>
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
                value={keyword}
                placeholder={t('notes.searchPlaceholder')}
                onChange={(e) => setKeyword(e.target.value)}
                onBlur={() => {
                  if (!searchRef.current?.value) closeSearch();
                }}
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
        <div className="menu-anchor">
          <button
            className={`icon-btn color-filter-btn ${
              colorFilter ? `note-color-${colorFilter} active-sort` : ''
            }`}
            onClick={() => {
              setColorMenuOpen((v) => !v);
              setMenuOpen(false);
            }}
            title={t('notes.colorFilter')}
            aria-expanded={colorMenuOpen}
          >
            <IconPalette size={18} />
          </button>
          {colorMenuOpen && (
            <>
              <div className="menu-backdrop" onClick={() => setColorMenuOpen(false)} />
              <div className="dropdown-menu note-color-menu">
                <button
                  className={colorFilter === undefined ? 'active' : ''}
                  title={t('notes.colorAll')}
                  aria-label={t('notes.colorAll')}
                  onClick={() => {
                    setColorFilter(undefined);
                    setColorMenuOpen(false);
                  }}
                >
                  <IconCircleSlash size={12} />
                </button>
                {NOTE_COLOR_KEYS.map((key) => (
                  <button
                    key={key}
                    className={colorFilter === key ? 'active' : ''}
                    title={t(`notes.color.${key}`)}
                    aria-label={t(`notes.color.${key}`)}
                    onClick={() => {
                      setColorFilter(key);
                      setColorMenuOpen(false);
                    }}
                  >
                    <span className={`note-color-dot note-color-${key}`} />
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
        <FavToggleButton count={favorites.length} open={favOpen} onToggle={() => setFavOpen((v) => !v)} />
        <CollapseAllButton allCollapsed={allCollapsed} disabled={groups.length === 0 || mode === 'sort'} onToggle={toggleAll} />
        <div className="view-toggle" title={t('common.toggleView')}>
          <button className={view === 'card' ? 'active' : ''} onClick={() => toggleView('card')} title={t('common.cardView')}>
            <IconCardView size={17} />
          </button>
          <button className={view === 'list' ? 'active' : ''} onClick={() => toggleView('list')} title={t('common.listView')}>
            <IconListView size={17} />
          </button>
        </div>
        <button className="icon-btn" onClick={() => setShowNotebooks(true)} title={t('notes.notebookTitle')}>
          <IconTag size={18} />
        </button>
        <div className="menu-anchor">
          <button
            className={`icon-btn ${menuOpen ? 'active-sort' : ''}`}
            onClick={() => {
              setMenuOpen((v) => !v);
              setColorMenuOpen(false);
            }}
            title={t('common.more')}
            aria-expanded={menuOpen}
          >
            <IconMore size={18} />
          </button>
          {menuOpen && (
            <>
              <div className="menu-backdrop" onClick={() => setMenuOpen(false)} />
              <div className="dropdown-menu">
                <button onClick={() => { setMenuOpen(false); openTransfer('import'); }}>
                  <IconUpload size={16} /> {t('common.import')}
                </button>
                <button onClick={() => { setMenuOpen(false); openTransfer('export'); }} disabled={notes.length === 0}>
                  <IconDownload size={16} /> {t('common.export')}
                </button>
                <div className="dropdown-sep" />
                <button onClick={() => enterMode('deleteSingle')} disabled={notes.length === 0}>
                  <IconTrash size={16} /> {t('notes.menuDelete')}
                </button>
                <button onClick={() => enterMode('sort')} disabled={visibleNotes.length < 2 || Boolean(searchHits) || focus.active}>
                  <IconSort size={16} /> {t('notes.menuSort')}
                </button>
                <div className="dropdown-sep" />
                <button onClick={() => enterMode('categorize')} disabled={notes.length === 0}>
                  <IconTag size={16} /> {t('notes.menuCategorize')}
                </button>
                <button className="danger" onClick={() => enterMode('deleteBatch')} disabled={notes.length === 0}>
                  <IconTrash size={16} /> {t('notes.menuBatchDelete')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {mode === 'sort' && (
        <div className="sort-hint">
          {t('notes.sortHint')}
          <button className="btn small secondary" onClick={exitMode}>{t('common.finishSort')}</button>
        </div>
      )}

      {batchMode && (
        <div className="batch-bar" onClick={(e) => e.stopPropagation()}>
          <span className="batch-count">{t('notes.selectedCount', { count: String(selected.size) })}</span>
          {mode === 'categorize' && (
            <select value={categorizeTarget} onChange={(e) => setCategorizeTarget(e.target.value)}>
              <option value="">{t('notes.unassigned')}</option>
              {notebooks.map((nb) => (
                <option key={nb.id} value={nb.id}>{nb.name}</option>
              ))}
            </select>
          )}
          <button className="btn primary small" onClick={() => void confirmBatch()} disabled={selected.size === 0}>
            {mode === 'deleteBatch' ? t('notes.menuBatchDelete') : mode === 'deleteSingle' ? t('common.delete') : t('notes.applyCategorize')}
          </button>
          <button className="btn secondary small" onClick={exitMode}>{t('common.cancel')}</button>
        </div>
      )}

      {focus.focusId && (
        <FocusBanner name={focus.focused?.name} missing={focus.missing} onClear={focus.clear} />
      )}

      {focus.active ? (
        <div className={view === 'card' ? 'grid' : 'list-view'}>
          {focus.items.map((n) => renderItem(n, '__focus__'))}
        </div>
      ) : loading ? (
        <div className="empty">
          <div className="empty-icon"><IconNotes size={28} /></div>
          <div className="empty-title">{t('common.loading')}</div>
        </div>
      ) : visibleNotes.length === 0 && notes.length === 0 ? (
        <div className="empty">
          <div className="empty-icon"><IconInbox size={28} /></div>
          <div className="empty-title">{t('notes.emptyTitle')}</div>
          <div className="empty-desc">{t('notes.emptyDesc')}</div>
          <button type="button" className="note-create-tile" onClick={() => openNew()}>
            <span className="note-create-cover" aria-hidden="true">
              <span className="note-create-spine" />
              <IconPlus size={18} />
            </span>
            <span className="note-create-label">{t('notes.createTitle')}</span>
          </button>
        </div>
      ) : (
        <>
          {favOpen && favorites.length > 0 && (
            <FavoriteGroup
              items={favorites}
              view={view}
              renderItem={(n) => renderItem(n, '__favorites__')}
            />
          )}

          {visibleNotes.length === 0 && (
            <div className="empty">
              <div className="empty-title">{searching ? t('common.loading') : t('notes.emptySearchTitle')}</div>
            </div>
          )}

          {groups.map((g) => {
            const isCollapsed = collapsed[g.key];
            const gp = groupProps(g.key);
            const notebook = notebooks.find((nb) => `nb:${nb.id}` === g.key);
            const groupIds = g.items.map((n) => n.id);
            const selectedCount = groupIds.filter((id) => selected.has(id)).length;
            const allSelected = groupIds.length > 0 && selectedCount === groupIds.length;
            return (
              <section className={`group ${gp.over ? 'group-drag-over' : ''}`} key={g.key}>
                <div className="group-head-row">
                  {batchMode && g.items.length > 0 && (
                    <input
                      type="checkbox"
                      className="batch-check group-check"
                      checked={allSelected}
                      ref={(el) => {
                        if (el) el.indeterminate = selectedCount > 0 && !allSelected;
                      }}
                      onChange={() => {
                        setSelected((prev) => {
                          const next = new Set(prev);
                          if (allSelected) for (const id of groupIds) next.delete(id);
                          else for (const id of groupIds) next.add(id);
                          return next;
                        });
                      }}
                      aria-label={g.label}
                    />
                  )}
                  <button
                    className="group-head"
                    onClick={() => (mode === 'sort' ? undefined : toggleCollapse(g.key))}
                    aria-expanded={!isCollapsed}
                    draggable={gp.draggable}
                    onDragStart={gp.onDragStart}
                    onDragOver={gp.onDragOver}
                    onDrop={gp.onDrop}
                    onDragEnd={gp.onDragEnd}
                  >
                    <IconChevronDown size={16} className={`group-chevron ${isCollapsed ? 'collapsed' : ''}`} />
                    <NoteColorDot color={notebook?.color} size={8} />
                    <span className="group-title">{g.uncategorized ? t('notes.unassigned') : g.label}</span>
                    <span className="group-count">{g.items.length}</span>
                  </button>
                  <button
                    className="icon-btn"
                    onClick={() => openNew(notebook?.id)}
                    title={t('notes.createTitle')}
                  >
                    <IconPlus size={15} />
                  </button>
                </div>
                {!isCollapsed && (
                  g.items.length === 0 ? (
                    <div className="note-empty-group">{t('notes.emptyGroup')}</div>
                  ) : (
                    <div className={view === 'card' ? 'grid' : 'list-view'}>
                      {g.items.map((n) => renderItem(n, g.key))}
                    </div>
                  )
                )}
              </section>
            );
          })}
        </>
      )}

      {previewNote && (
        <NotePreviewModal
          note={previewNote}
          onClose={closePreview}
          autoRun={previewAutoRun}
          onEdit={() => { void openEdit(previewNote); }}
          onExecState={(running) =>
            setExecutingNoteId(running ? previewNote.id : undefined)
          }
        />
      )}
      {showNotebooks && (
        <NotebookManagerModal
          notebooks={notebooks}
          noteCounts={noteCounts}
          onChanged={load}
          onClose={() => setShowNotebooks(false)}
        />
      )}
      {showTransfer && (
        <NoteTransferModal
          notes={visibleNotes}
          notebooks={notebooks}
          initialTab={transferTab}
          onImported={load}
          onClose={() => setShowTransfer(false)}
          onDrafts={(next, skipped) => {
            setShowTransfer(false);
            if (next.length === 0) return;
            if (skipped > 0) notify(t('notes.importSkipped', { count: String(skipped) }), 'warning');
            setDrafts(next);
            setDraftIndex(0);
          }}
        />
      )}

      <RiskConfirmHost request={risk.request} onClose={risk.close} />
    </div>
  );
}
