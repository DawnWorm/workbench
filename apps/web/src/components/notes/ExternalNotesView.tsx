import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ExternalFileRead, ExternalNoteRef, ExternalRecentFolder } from '@workbench/shared';
import { useI18n } from '../../i18n';
import { api } from '../../api/client';
import { externalNotesApi } from '../../api/notes';
import { MarkdownBodyEditor, type MarkdownBodyEditorHandle } from './MarkdownBodyEditor';
import { EnhancedMarkdown } from '../markdown/EnhancedMarkdown';
import { scanLocalImageRefs } from './mdImport';
import type { NoteDraftSource } from './NoteEditorView';
import { IconChevron, IconChevronDown, IconFile, IconFolder, IconRefresh, IconSearch } from '../Icons';

export interface ExternalNotesViewProps {
  /** 返回笔记列表 */
  onClose: () => void;
  /** 转为超级笔记：把当前 md 打包为 draft，交给笔记页的导入入库链路 */
  onConvertToNote: (draft: NoteDraftSource) => void;
}

/** 相对目录（'' 表示根目录） */
function dirOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx < 0 ? '' : relPath.slice(0, idx);
}

/** 规范化相对路径：折叠 . / ..；越出根目录返回 null */
function normalizeRelPath(input: string): string | null {
  const parts: string[] = [];
  for (const seg of input.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join('/');
}

/** 远程 / 绝对 / data / 锚点引用不解析为工作区资源 */
function isExternalRef(ref: string): boolean {
  return (
    /^[a-z][a-z0-9+.-]*:/i.test(ref) ||
    ref.startsWith('//') ||
    ref.startsWith('/') ||
    ref.startsWith('#')
  );
}

interface FileGroup {
  dir: string;
  files: ExternalNoteRef[];
}

/**
 * 外部 md 工作区：左侧按目录折叠分组的文件列表，右侧公共正文编辑器（三种模式）。
 * 就地读写磁盘原文件、永不写入工作台数据库；隐藏一切写库字段；
 * 手动保存（⌘/Ctrl+S）+ 脏标记 + mtime 冲突三选一；可「转为超级笔记」复制入库。
 */
export function ExternalNotesView({ onClose, onConvertToNote }: ExternalNotesViewProps) {
  const { t } = useI18n();

  const [session, setSession] = useState<{ sid: string; root: string } | null>(null);
  const [files, setFiles] = useState<ExternalNoteRef[]>([]);
  const [activeRel, setActiveRel] = useState<string | null>(null);
  const [read, setRead] = useState<ExternalFileRead | null>(null);
  const [effectiveBody, setEffectiveBody] = useState('');
  const [editorKey, setEditorKey] = useState(0);
  /** 预览 / 编辑：点文件先预览，点「编辑」才进入三模式编辑器 */
  const [editing, setEditing] = useState(false);
  /** 左侧目录列表折叠：折叠后正文/预览占满宽度 */
  const [listCollapsed, setListCollapsed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  /** 系统目录选择框进行中（按钮文案「选择中…」） */
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState<string | undefined>(undefined);
  const [recent, setRecent] = useState<ExternalRecentFolder[]>([]);
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [conflict, setConflict] = useState<{ myBody: string; fresh: ExternalFileRead } | null>(null);
  const editorRef = useRef<MarkdownBodyEditorHandle | null>(null);

  const dirty = read != null && effectiveBody !== read.body;

  const loadRecent = useCallback(async () => {
    try {
      const res = await externalNotesApi.recent();
      setRecent(res.folders);
    } catch {
      /* 最近文件夹为辅助能力，失败忽略 */
    }
  }, []);

  useEffect(() => {
    void loadRecent();
  }, [loadRecent]);

  const refresh = useCallback(async () => {
    if (!session) return;
    try {
      const res = await externalNotesApi.listFiles(session.sid);
      setFiles(res.files);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [session]);

  const openPath = useCallback(
    async (path: string) => {
      setError(undefined);
      try {
        const opened = await externalNotesApi.open(path);
        setSession({ sid: opened.sessionId, root: opened.root });
        setFiles(opened.files);
        setActiveRel(null);
        setRead(null);
        setEffectiveBody('');
        setEditing(false);
        setConflict(null);
        setFilter('');
        setCollapsed(new Set());
        void loadRecent();
      } catch (e) {
        setError((e as Error).message || t('externalNotes.openFailed'));
      }
    },
    [loadRecent, t],
  );

  const openFolder = useCallback(async () => {
    setPicking(true);
    try {
      const res = await api.pickPath<{ canceled: boolean; paths: string[] }>('folder');
      if (res.canceled || res.paths.length === 0) return;
      await openPath(res.paths[0]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPicking(false);
    }
  }, [openPath]);

  /** 已打开工作区后切换文件夹：有未保存修改先确认，关闭旧会话后直接打开新目录（open 会记入最近） */
  const switchFolder = useCallback(async () => {
    if (dirty && !window.confirm(t('externalNotes.dirtyConfirm'))) return;
    setPicking(true);
    try {
      const res = await api.pickPath<{ canceled: boolean; paths: string[] }>('folder');
      if (res.canceled || res.paths.length === 0) return;
      if (session) void externalNotesApi.close(session.sid).catch(() => {});
      await openPath(res.paths[0]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPicking(false);
    }
  }, [dirty, session, openPath, t]);

  const loadFile = useCallback(
    async (relPath: string) => {
      if (!session) return;
      setLoading(true);
      setError(undefined);
      try {
        const res = await externalNotesApi.readFile(session.sid, relPath);
        setActiveRel(relPath);
        setRead(res);
        setEffectiveBody(res.body);
        setEditorKey((k) => k + 1);
        setEditing(false);
        setConflict(null);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [session],
  );

  const selectFile = useCallback(
    async (relPath: string) => {
      if (relPath === activeRel) return;
      if (dirty && !window.confirm(t('externalNotes.dirtyConfirm'))) return;
      await loadFile(relPath);
    },
    [activeRel, dirty, loadFile, t],
  );

  /** 进入编辑：重挂载编辑器，用当前正文作为初始内容 */
  const enterEdit = useCallback(() => {
    setEditorKey((k) => k + 1);
    setEditing(true);
  }, []);

  /** 退出编辑回到预览：先把在编辑中的块合并回正文，预览展示最新内容 */
  const exitEdit = useCallback(() => {
    const merged = editorRef.current?.mergeBody() ?? effectiveBody;
    setEffectiveBody(merged);
    setEditing(false);
  }, [effectiveBody]);

  const save = useCallback(async () => {
    if (!session || !activeRel || !read) return;
    setSaving(true);
    setError(undefined);
    const body = editorRef.current?.mergeBody() ?? effectiveBody;
    try {
      const res = await externalNotesApi.writeFile(session.sid, {
        path: activeRel,
        body,
        expectedMtimeMs: read.mtimeMs,
      });
      editorRef.current?.applyBody(body);
      setRead({ ...read, body, mtimeMs: res.mtimeMs });
      setEffectiveBody(body);
      setStatus(t('externalNotes.saved'));
      window.setTimeout(() => setStatus(undefined), 2000);
      void refresh();
    } catch (e) {
      if ((e as { status?: number }).status === 409) {
        try {
          const fresh = await externalNotesApi.readFile(session.sid, activeRel);
          setConflict({ myBody: body, fresh });
        } catch (e2) {
          setError((e2 as Error).message);
        }
      } else {
        setError((e as Error).message);
      }
    } finally {
      setSaving(false);
    }
  }, [session, activeRel, read, effectiveBody, refresh, t]);

  const resolveConflict = useCallback(
    async (mode: 'reload' | 'overwrite') => {
      if (!conflict || !session || !activeRel) return;
      if (mode === 'reload') {
        setRead(conflict.fresh);
        setEffectiveBody(conflict.fresh.body);
        setEditorKey((k) => k + 1);
        setConflict(null);
        return;
      }
      setSaving(true);
      try {
        const res = await externalNotesApi.writeFile(session.sid, {
          path: activeRel,
          body: conflict.myBody,
          expectedMtimeMs: conflict.fresh.mtimeMs,
        });
        editorRef.current?.applyBody(conflict.myBody);
        setRead({ ...conflict.fresh, body: conflict.myBody, mtimeMs: res.mtimeMs });
        setEffectiveBody(conflict.myBody);
        setConflict(null);
        setStatus(t('externalNotes.saved'));
        window.setTimeout(() => setStatus(undefined), 2000);
        void refresh();
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setSaving(false);
      }
    },
    [conflict, session, activeRel, refresh, t],
  );

  const close = useCallback(() => {
    if (dirty && !window.confirm(t('externalNotes.closeConfirm'))) return;
    if (session) void externalNotesApi.close(session.sid).catch(() => {});
    onClose();
  }, [dirty, session, onClose, t]);

  const convert = useCallback(async () => {
    if (!session || !activeRel || !read) return;
    const body = editorRef.current?.mergeBody() ?? effectiveBody;
    const dir = dirOf(activeRel);
    const name = (activeRel.split('/').pop() ?? 'note').replace(/\.md$/i, '');
    const sourceFiles = new Map<string, File>();
    await Promise.all(
      scanLocalImageRefs(body).map(async (ref) => {
        const resolved = normalizeRelPath(dir ? `${dir}/${ref}` : ref);
        if (!resolved) return;
        try {
          const resp = await fetch(externalNotesApi.resourceUrl(session.sid, resolved));
          if (!resp.ok) return;
          const blob = await resp.blob();
          const fname = ref.split('/').pop() || 'asset';
          sourceFiles.set(ref, new File([blob], fname, { type: blob.type || 'application/octet-stream' }));
        } catch {
          /* 单个资源失败不影响整体转换 */
        }
      }),
    );
    // 转换后离开工作区，顺手释放服务端会话（资源已打包进 sourceFiles）
    void externalNotesApi.close(session.sid).catch(() => {});
    onConvertToNote({ name, body, sourceFiles, executable: false });
  }, [session, activeRel, read, effectiveBody, onConvertToNote]);

  // 目录分组 + 文件名筛选（顶层在前）
  const groups = useMemo<FileGroup[]>(() => {
    const q = filter.trim().toLowerCase();
    const map = new Map<string, ExternalNoteRef[]>();
    for (const f of files) {
      if (q && !f.name.toLowerCase().includes(q)) continue;
      const dir = dirOf(f.relPath);
      const arr = map.get(dir) ?? [];
      arr.push(f);
      map.set(dir, arr);
    }
    return [...map.entries()]
      .sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b, 'zh')))
      .map(([dir, list]) => ({
        dir,
        files: list.slice().sort((x, y) => x.name.localeCompare(y.name, 'zh')),
      }));
  }, [files, filter]);

  // 上下篇切换：按分组顺序展开所有可见文件
  const ordered = useMemo(() => groups.flatMap((g) => g.files), [groups]);
  const goSibling = useCallback(
    async (delta: number) => {
      if (!activeRel) return;
      const idx = ordered.findIndex((f) => f.relPath === activeRel);
      const next = ordered[idx + delta];
      if (next) await selectFile(next.relPath);
    },
    [activeRel, ordered, selectFile],
  );

  // 快捷键：⌘/Ctrl+S 保存；Alt+↑/↓ 切换文件
  const saveRef = useRef(save);
  saveRef.current = save;
  const siblingRef = useRef(goSibling);
  siblingRef.current = goSibling;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveRef.current();
        return;
      }
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        void siblingRef.current(e.key === 'ArrowUp' ? -1 : 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 预览相对引用：以当前 md 所在目录为基准解析到只读资源端点
  const activeDir = activeRel ? dirOf(activeRel) : '';
  const resolveUrl = useCallback(
    (ref: string) => {
      if (!session || isExternalRef(ref)) return ref;
      const resolved = normalizeRelPath(activeDir ? `${activeDir}/${ref}` : ref);
      if (!resolved) return ref;
      return externalNotesApi.resourceUrl(session.sid, resolved);
    },
    [session, activeDir],
  );

  const toggleCollapse = (dir: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else next.add(dir);
      return next;
    });
  };

  return (
    <div className="page external-notes-page">
      <div className="toolbar">
        <button className="btn secondary" type="button" onClick={close}>
          {t('notes.backToList')}
        </button>
        {session ? (
          <span className="external-root" title={session.root}>
            <IconFolder size={15} /> {session.root}
          </span>
        ) : null}
        {session && (
          <button
            className="btn secondary small"
            type="button"
            onClick={() => void switchFolder()}
            disabled={picking}
            title={t('externalNotes.switchFolderHint')}
          >
            {picking ? t('externalNotes.choosing') : t('externalNotes.switchFolder')}
          </button>
        )}
        <div className="toolbar-spacer" />
        {status && <span className="external-status-ok">{status}</span>}
        {session && activeRel && editing && (
          <span className="external-status-hint">{t('externalNotes.editingOriginal')}</span>
        )}
        {session && (
          <button className="btn secondary small" type="button" onClick={() => void refresh()} title={t('externalNotes.refresh')}>
            <IconRefresh size={15} />
          </button>
        )}
        {session && activeRel && (
          <button
            className="btn secondary small"
            type="button"
            onClick={editing ? exitEdit : enterEdit}
          >
            {editing ? t('externalNotes.preview') : t('externalNotes.edit')}
          </button>
        )}
        {session && activeRel && (
          <button
            className="btn secondary small"
            type="button"
            onClick={() => void convert()}
            title={t('externalNotes.convertHint')}
          >
            {t('externalNotes.convertToNote')}
          </button>
        )}
        {session && activeRel && (editing || dirty) && (
          <button
            className="btn primary"
            type="button"
            onClick={() => void save()}
            disabled={saving || !dirty}
          >
            {saving ? t('externalNotes.saving') : t('externalNotes.save')}
          </button>
        )}
      </div>

      {error && <div className="form-error">{error}</div>}

      {!session ? (
        <div className="external-notes-start">
          <div className="external-start-hero">
            <div className="external-start-icon" aria-hidden="true">
              <IconFolder size={28} />
            </div>
            <h2>{t('externalNotes.openFolder')}</h2>
            <p className="external-start-desc">{t('externalNotes.openHint')}</p>
            <button
              className="btn primary external-start-cta"
              type="button"
              onClick={() => void openFolder()}
              disabled={picking}
            >
              <IconFolder size={16} /> {picking ? t('externalNotes.choosing') : t('externalNotes.chooseFolder')}
            </button>
          </div>
          <div className="external-recent">
            <div className="external-recent-head">
              <span className="external-recent-title">{t('externalNotes.reopenRecent')}</span>
            </div>
            {recent.length === 0 ? (
              <div className="external-recent-empty">{t('externalNotes.noRecent')}</div>
            ) : (
              <div className="external-recent-list">
                {recent.map((r) => (
                  <button
                    key={r.path}
                    type="button"
                    className="external-recent-item"
                    onClick={() => void openPath(r.path)}
                    title={r.path}
                  >
                    <span className="external-recent-icon" aria-hidden="true">
                      <IconFolder size={16} />
                    </span>
                    <span className="external-recent-path">{r.path}</span>
                    <IconChevron size={16} className="external-recent-chevron" />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className={`external-workspace ${listCollapsed ? 'list-collapsed' : ''}`}>
          {listCollapsed ? (
            <div className="external-file-rail">
              <button
                className="external-panel-toggle"
                type="button"
                onClick={() => setListCollapsed(false)}
                title={t('externalNotes.expandList')}
                aria-label={t('externalNotes.expandList')}
              >
                <IconChevron size={16} style={{ transform: 'rotate(180deg)' }} />
              </button>
            </div>
          ) : (
          <aside className="external-file-panel">
            <div className="external-panel-head">
              <span className="external-panel-title">{t('externalNotes.filesTitle')}</span>
              <button
                className="external-panel-toggle"
                type="button"
                onClick={() => setListCollapsed(true)}
                title={t('externalNotes.collapseList')}
                aria-label={t('externalNotes.collapseList')}
              >
                <IconChevron size={16} />
              </button>
            </div>
            <div className="external-file-filter">
              <IconSearch size={15} />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t('externalNotes.filterPlaceholder')}
              />
            </div>
            <div className="external-file-list">
              {groups.length === 0 ? (
                <div className="field-hint external-file-empty">{t('externalNotes.noFiles')}</div>
              ) : (
                groups.map((g) => (
                  <div key={g.dir || '__root__'} className="external-group">
                    {g.dir && (
                      <button
                        type="button"
                        className="external-group-head"
                        onClick={() => toggleCollapse(g.dir)}
                      >
                        <IconChevronDown
                          size={14}
                          style={{ transform: collapsed.has(g.dir) ? 'rotate(-90deg)' : undefined }}
                        />
                        <span className="external-group-name">{g.dir}</span>
                        <span className="external-group-count">{g.files.length}</span>
                      </button>
                    )}
                    {!collapsed.has(g.dir) &&
                      g.files.map((f) => (
                        <button
                          key={f.relPath}
                          type="button"
                          className={`external-file-item ${activeRel === f.relPath ? 'active' : ''}`}
                          onClick={() => void selectFile(f.relPath)}
                          title={f.relPath}
                        >
                          <IconFile size={14} />
                          <span className="external-file-name">{f.name}</span>
                          {activeRel === f.relPath && dirty && <span className="external-dirty-dot" />}
                        </button>
                      ))}
                  </div>
                ))
              )}
            </div>
            <div className="external-shortcut-hint">{t('externalNotes.shortcutHint')}</div>
          </aside>
          )}

          <section className="external-editor-panel">
            {!activeRel ? (
              <div className="field-hint external-editor-empty">{t('externalNotes.selectFile')}</div>
            ) : loading ? (
              <div className="field-hint external-editor-empty">{t('common.loading')}</div>
            ) : read ? (
              editing ? (
                <MarkdownBodyEditor
                  key={editorKey}
                  ref={editorRef}
                  initialBody={effectiveBody}
                  onBodyChange={setEffectiveBody}
                  resolveUrl={resolveUrl}
                  editableEmbeds={false}
                />
              ) : (
                <div className="external-preview">
                  {effectiveBody.trim() ? (
                    <EnhancedMarkdown text={effectiveBody} resolveUrl={resolveUrl} />
                  ) : (
                    <div className="field-hint">{t('notes.previewEmpty')}</div>
                  )}
                </div>
              )
            ) : null}
          </section>
        </div>
      )}

      {conflict && (
        <div className="modal-overlay">
          <div className="modal external-conflict-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{t('externalNotes.saveConflict')}</h3>
            </div>
            <p className="field-hint">{t('externalNotes.conflictHint')}</p>
            <div className="modal-actions">
              <button className="btn primary" type="button" onClick={() => void resolveConflict('reload')}>
                {t('externalNotes.reload')}
              </button>
              <button className="btn secondary" type="button" onClick={() => void resolveConflict('overwrite')} disabled={saving}>
                {t('externalNotes.overwrite')}
              </button>
              <button className="btn secondary" type="button" onClick={() => setConflict(null)}>
                {t('externalNotes.cancel')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
