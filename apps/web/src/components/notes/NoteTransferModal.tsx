import { useMemo, useState } from 'react';
import type {
  DependencyConflict,
  DependencyResolution,
  EntityMap,
  Notebook,
  NoteSummary,
  NoteTransferAsset,
  NoteTransferDependencies,
  NoteTransferPackage,
} from '@workbench/shared';
import { useI18n } from '../../i18n';
import { notesApi } from '../../api/notes';
import { IconClose } from '../Icons';
import { DependencyConflictPanel } from './DependencyConflictPanel';
import { groupNotesByNotebook } from './noteGrouping';
import {
  countExecBlocks,
  convertCodeFencesToExec,
  deriveNoteName,
  type NoteDraft,
} from './mdImport';

function relPath(file: File): string {
  const withPath = file as File & { webkitRelativePath?: string };
  return withPath.webkitRelativePath || file.name;
}

type ExportFormat = 'json' | 'zip' | 'markdown' | 'word' | 'pdf';

/** 单批导入的正文累计上限（8MB，按字符近似） */
const BATCH_CHARS = 8 * 1024 * 1024;

interface FailedAsset {
  noteId: string;
  asset: NoteTransferAsset;
}

function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function download(filename: string, text: string): void {
  downloadBlob(filename, new Blob([text], { type: 'application/json' }));
}

function exportFileName(ext: string): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `notes-export-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.${ext}`;
}

/** 导出 / 导入面板：勾选导出、两阶段导入（元数据分批 + 资源逐个） */
export function NoteTransferModal({
  notes,
  notebooks = [],
  onImported,
  onClose,
  onDrafts,
  initialTab = 'export',
}: {
  notes: NoteSummary[];
  /** 笔记本（导出时按分类分组展示，可按组勾选） */
  notebooks?: Notebook[];
  onImported: () => Promise<void> | void;
  onClose: () => void;
  /** Markdown 文件/文件夹导入：生成草稿队列交给全页编辑器逐篇确认 */
  onDrafts?: (drafts: NoteDraft[], skipped: number) => void;
  initialTab?: 'export' | 'import';
}) {
  const { t } = useI18n();
  // 弹窗为单一功能：导出 / 导入由打开入口决定，不再内部切 tab
  const mode = initialTab;
  const [format, setFormat] = useState<ExportFormat>('json');
  const [selected, setSelected] = useState<Set<string>>(() => new Set(notes.map((n) => n.id)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<{ imported: number; failed: FailedAsset[] } | null>(null);
  const [lastPackage, setLastPackage] = useState<{ payload: NoteTransferPackage; noteIdMap: Record<string, string> } | null>(null);
  // 依赖冲突勾选：存在冲突时先展示面板，确认前不创建任何实体
  const [conflicts, setConflicts] = useState<DependencyConflict[] | null>(null);
  const [resolutions, setResolutions] = useState<DependencyResolution[]>([]);
  const [pendingPackage, setPendingPackage] = useState<NoteTransferPackage | null>(null);
  // Markdown 导入（与导出包同在一级页面，无需二次弹窗）
  const [mdPending, setMdPending] = useState<{
    drafts: NoteDraft[];
    skipped: number;
    execCount: number;
    converted: number;
  } | null>(null);
  const [mdNotice, setMdNotice] = useState<string | undefined>(undefined);
  const [mdError, setMdError] = useState<string | undefined>(undefined);
  const [markExecutable, setMarkExecutable] = useState(false);

  const collectMd = async (files: File[]) => {
    setMdError(undefined);
    setMdNotice(undefined);
    setMdPending(null);
    setMarkExecutable(false);
    const mdFiles = files.filter((f) => /\.md$/i.test(f.name));
    const skipped = files.length - mdFiles.length;
    if (mdFiles.length === 0) {
      setMdNotice(t('notes.importNoMd'));
      return;
    }
    const allFiles = new Map<string, File>();
    for (const file of files) allFiles.set(relPath(file), file);
    try {
      const next: NoteDraft[] = [];
      let converted = 0;
      for (const file of mdFiles) {
        const raw = await file.text();
        // 代码围栏按语言自动转成可执行块（不支持的语言保持原样）
        const conv = convertCodeFencesToExec(raw);
        converted += conv.converted;
        next.push({
          draftId: `${Date.now()}-${next.length}`,
          name: deriveNoteName(conv.body, relPath(file), t('notes.untitled')),
          body: conv.body,
          sourceFiles: allFiles,
          unresolvedRefs: [],
        });
      }
      const execCount = next.reduce((sum, draft) => sum + countExecBlocks(draft.body), 0);
      if (execCount > 0) {
        // 自动识别到可执行代码块时默认勾选「标记为可执行」，用户仍可取消
        setMarkExecutable(converted > 0);
        setMdPending({ drafts: next, skipped, execCount, converted });
        return;
      }
      onDrafts?.(next, skipped);
    } catch (e) {
      setMdError((e as Error).message);
    }
  };

  const confirmMdImport = () => {
    if (!mdPending) return;
    onDrafts?.(
      mdPending.drafts.map((draft) => ({ ...draft, executable: markExecutable })),
      mdPending.skipped,
    );
    setMdPending(null);
  };

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleGroup = (items: NoteSummary[], checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const n of items) {
        if (checked) next.add(n.id);
        else next.delete(n.id);
      }
      return next;
    });
  };

  const exportGroups = useMemo(
    () =>
      groupNotesByNotebook(
        notes,
        notebooks,
        notebooks.map((nb) => nb.id),
      ).filter((g) => g.items.length > 0),
    [notes, notebooks],
  );

  const doExport = async () => {
    setBusy(true);
    setError(undefined);
    try {
      if (format === 'json') {
        const res = await notesApi.exportNotes([...selected]);
        download(exportFileName('json'), JSON.stringify(res.payload, null, 2));
        setNotice(
          res.missingAssets.length > 0
            ? t('notes.exportMissing', { count: String(res.missingAssets.length) })
            : t('notes.exportDone'),
        );
        return;
      }
      if (format === 'zip') {
        const blob = await notesApi.exportNotesZip([...selected]);
        downloadBlob(exportFileName('zip'), blob);
        setNotice(t('notes.exportDone'));
        return;
      }
      // 可执行 Markdown / Word / PDF：逐篇取完整正文后生成文件
      // 动态加载导出模块：docx / pdf-lib 体积较大且仅在导出时使用
      const exporter = await import('./noteExport');
      for (const id of selected) {
        const note = await notesApi.getNote(id);
        if (format === 'markdown') exporter.exportNoteMarkdown(note);
        else if (format === 'word') await exporter.exportNoteWord(note);
        else await exporter.exportNotePdf(note);
      }
      setNotice(t('notes.exportDone'));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const uploadAssets = async (
    payload: NoteTransferPackage,
    noteIdMap: Record<string, string>,
  ): Promise<{ imported: number; failed: FailedAsset[] }> => {
    const byFilename = new Map(payload.assets.map((a) => [a.filename, a]));
    const jobs: FailedAsset[] = [];
    for (const note of payload.notes) {
      const noteId = noteIdMap[note.id];
      if (!noteId) continue;
      for (const match of note.body.matchAll(/assets\/([A-Za-z0-9._-]+)/g)) {
        const asset = byFilename.get(match[1]);
        if (asset) jobs.push({ noteId, asset });
      }
    }
    const failed: FailedAsset[] = [];
    let done = 0;
    setProgress({ done, total: jobs.length });
    for (const job of jobs) {
      try {
        await notesApi.uploadAsset(job.noteId, {
          filename: job.asset.filename,
          mime: job.asset.mime,
          dataBase64: job.asset.dataBase64,
          preserveName: true,
          originalName: job.asset.originalName ?? job.asset.filename,
          kind: job.asset.kind ?? 'image',
        });
      } catch {
        failed.push(job);
      }
      done += 1;
      setProgress({ done, total: jobs.length });
    }
    return { imported: Object.keys(noteIdMap).length, failed };
  };

  /** 依赖是否非空（有工具或流水线需要落地） */
  const hasDependencies = (deps?: NoteTransferDependencies): boolean =>
    Boolean(deps && ((deps.tools?.length ?? 0) > 0 || (deps.pipelines?.length ?? 0) > 0));

  /** 依赖落地 → 分批导入元数据（带 entityMap 改写引用）→ 逐资源上传 */
  const runImport = async (payload: NoteTransferPackage, chosen: DependencyResolution[]) => {
    let entityMap: EntityMap | undefined;
    let depCount = 0;
    if (hasDependencies(payload.dependencies)) {
      const applied = await notesApi.applyDependencies(
        payload.dependencies as NoteTransferDependencies,
        chosen,
      );
      entityMap = applied.entityMap;
      depCount = applied.created + applied.updated + applied.reused + applied.copied;
    }

    // 阶段一：按正文累计体积分批导入元数据
    const batches: NoteTransferPackage[] = [];
    let current: NoteTransferPackage = { ...payload, notes: [], assets: [] };
    let chars = 0;
    for (const note of payload.notes) {
      const size = (note.body ?? '').length;
      if (current.notes.length > 0 && chars + size > BATCH_CHARS) {
        batches.push(current);
        current = { ...payload, notes: [], assets: [] };
        chars = 0;
      }
      current.notes.push(note);
      chars += size;
    }
    if (current.notes.length > 0) batches.push(current);

    const noteIdMap: Record<string, string> = {};
    let imported = 0;
    for (const batch of batches) {
      const res = await notesApi.importNotes(batch, entityMap);
      imported += res.importedNotes;
      Object.assign(noteIdMap, res.noteIdMap);
    }

    // 阶段二：逐个还原图片
    const upload = await uploadAssets(payload, noteIdMap);
    setLastPackage({ payload, noteIdMap });
    setResult(upload);
    setNotice(
      t('notes.importResult', {
        notes: String(imported),
        deps: String(depCount),
        failed: String(upload.failed.length),
      }),
    );
    await onImported();
  };

  const doImport = async (file: File) => {
    setBusy(true);
    setError(undefined);
    setResult(null);
    try {
      const isZip =
        /\.zip$/i.test(file.name) ||
        file.type === 'application/zip' ||
        file.type === 'application/x-zip-compressed';
      const payload = isZip
        ? await notesApi.unpackImport(file)
        : (JSON.parse(await file.text()) as NoteTransferPackage);
      if (payload?.version !== 1 || !Array.isArray(payload.notes) || !Array.isArray(payload.notebooks)) {
        throw new Error(t('notes.importInvalid'));
      }

      if (hasDependencies(payload.dependencies)) {
        const { conflicts: found } = await notesApi.detectConflicts(
          payload.dependencies as NoteTransferDependencies,
        );
        if (found.length > 0) {
          // 默认每项 skip；等待用户确认或取消（取消不创建任何实体）
          setResolutions(
            found.map((c) => ({ kind: c.kind, sourceId: c.sourceId, strategy: 'skip' as const })),
          );
          setConflicts(found);
          setPendingPackage(payload);
          return;
        }
      }

      await runImport(payload, []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const confirmConflicts = async () => {
    if (!pendingPackage) return;
    const pkg = pendingPackage;
    const chosen = resolutions;
    setConflicts(null);
    setPendingPackage(null);
    setBusy(true);
    setError(undefined);
    try {
      await runImport(pkg, chosen);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const cancelConflicts = () => {
    setConflicts(null);
    setPendingPackage(null);
    setResolutions([]);
  };

  const retryFailed = async () => {
    if (!lastPackage || !result) return;
    setBusy(true);
    setError(undefined);
    try {
      const failed: FailedAsset[] = [];
      for (const job of result.failed) {
        try {
          await notesApi.uploadAsset(job.noteId, {
            filename: job.asset.filename,
            mime: job.asset.mime,
            dataBase64: job.asset.dataBase64,
            preserveName: true,
          });
        } catch {
          failed.push(job);
        }
      }
      setResult({ imported: result.imported, failed });
      setNotice(t('notes.retryResult', { failed: String(failed.length) }));
      await onImported();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal note-transfer-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{mode === 'export' ? t('notes.menuExport') : t('notes.menuImport')}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <IconClose size={18} />
          </button>
        </div>

        {error && <div className="form-error">{error}</div>}
        {notice && <div className="notice">{notice}</div>}

        {mode === 'export' ? (
          <>
            <div className="exec-cond-tabs" role="tablist">
              {(['json', 'zip', 'markdown', 'word', 'pdf'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`exec-cond-tab ${format === f ? 'active' : ''}`}
                  onClick={() => setFormat(f)}
                >
                  {t(`notes.exportFormat.${f}`)}
                </button>
              ))}
            </div>
            <div className="transfer-list">
              {exportGroups.map((g) => {
                const count = g.items.filter((n) => selected.has(n.id)).length;
                const all = count > 0 && count === g.items.length;
                return (
                  <div className="transfer-group" key={g.key}>
                    <label className="transfer-group-head">
                      <input
                        type="checkbox"
                        checked={all}
                        ref={(el) => {
                          if (el) el.indeterminate = count > 0 && !all;
                        }}
                        onChange={(e) => toggleGroup(g.items, e.target.checked)}
                      />
                      <span>{g.uncategorized ? t('notes.unassigned') : g.label}</span>
                      <span className="field-hint">{count}/{g.items.length}</span>
                    </label>
                    <div className="transfer-group-items">
                      {g.items.map((n) => (
                        <label className="transfer-item" key={n.id}>
                          <input type="checkbox" checked={selected.has(n.id)} onChange={() => toggle(n.id)} />
                          <span>{n.name}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="modal-actions">
              <button className="btn secondary" type="button" onClick={() => setSelected(new Set(notes.map((n) => n.id)))}>
                {t('notes.selectAll')}
              </button>
              <button className="btn primary" type="button" onClick={() => void doExport()} disabled={busy || selected.size === 0}>
                {t('notes.exportAction')}
              </button>
            </div>
          </>
        ) : conflicts && pendingPackage ? (
          <DependencyConflictPanel
            conflicts={conflicts}
            resolutions={resolutions}
            onChange={setResolutions}
            onConfirm={() => void confirmConflicts()}
            onCancel={cancelConflicts}
          />
        ) : (
          <>
            <div className="transfer-import-group">
              <div className="transfer-import-title">{t('notes.importPackage')}</div>
              <div className="field-hint">{t('notes.importPackageHint')}</div>
              <div className="transfer-import">
                <label className="btn secondary small">
                  {t('common.selectFile')}
                  <input
                    type="file"
                    accept="application/json,.json,.zip,application/zip"
                    hidden
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.currentTarget.value = '';
                      if (!file) return;
                      setMdPending(null);
                      setMdNotice(undefined);
                      setMdError(undefined);
                      void doImport(file);
                    }}
                  />
                </label>
              </div>
            </div>

            <div className="transfer-import-group">
              <div className="transfer-import-title">{t('notes.importMarkdown')}</div>
              <div className="field-hint">{t('notes.importMdHint')}</div>
              <div className="transfer-import">
                <label className="btn secondary small">
                  {t('common.selectFile')}
                  <input
                    type="file"
                    accept=".md,text/markdown"
                    multiple
                    hidden
                    onChange={(e) => {
                      const files = [...(e.target.files ?? [])];
                      e.currentTarget.value = '';
                      if (files.length) void collectMd(files);
                    }}
                  />
                </label>
                <label className="btn secondary small">
                  {t('notes.selectFolder')}
                  <input
                    type="file"
                    hidden
                    multiple
                    ref={(el) => {
                      if (el) el.setAttribute('webkitdirectory', '');
                    }}
                    onChange={(e) => {
                      const files = [...(e.target.files ?? [])];
                      e.currentTarget.value = '';
                      if (files.length) void collectMd(files);
                    }}
                  />
                </label>
              </div>
              {mdNotice && <div className="notice">{mdNotice}</div>}
              {mdError && <div className="form-error">{mdError}</div>}
              {mdPending && (
                <div className="notice exec-import-notice">
                  <div>{t('notes.importExecFound', { count: String(mdPending.execCount) })}</div>
                  {mdPending.converted > 0 && (
                    <div className="field-hint">
                      {t('notes.importConverted', { count: String(mdPending.converted) })}
                    </div>
                  )}
                  <label className="exec-import-toggle">
                    <input
                      type="checkbox"
                      checked={markExecutable}
                      onChange={(e) => setMarkExecutable(e.target.checked)}
                    />
                    {t('notes.importExecEnable')}
                  </label>
                  <div className="field-hint">{t('notes.importExecHint')}</div>
                  <div>
                    <button className="btn primary small" type="button" onClick={confirmMdImport}>
                      {t('notes.importExecConfirm')}
                    </button>
                  </div>
                </div>
              )}
            </div>
            {progress && (
              <div className="field-hint">
                {t('notes.importProgress', { done: String(progress.done), total: String(progress.total) })}
              </div>
            )}
            {result && result.failed.length > 0 && (
              <button className="btn secondary small" type="button" onClick={() => void retryFailed()} disabled={busy}>
                {t('notes.retryFailedAssets', { count: String(result.failed.length) })}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
