import { useState } from 'react';
import type { NoteSummary, NoteTransferAsset, NoteTransferPackage } from '@workbench/shared';
import { useI18n } from '../../i18n';
import { notesApi } from '../../api/notes';
import { IconClose } from '../Icons';

type ExportFormat = 'json' | 'markdown' | 'word' | 'pdf';

/** 单批导入的正文累计上限（8MB，按字符近似） */
const BATCH_CHARS = 8 * 1024 * 1024;

interface FailedAsset {
  noteId: string;
  asset: NoteTransferAsset;
}

function download(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function exportFileName(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `notes-export-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
}

/** 导出 / 导入面板：勾选导出、两阶段导入（元数据分批 + 资源逐个） */
export function NoteTransferModal({
  notes,
  onImported,
  onClose,
  onOpenMdImport,
}: {
  notes: NoteSummary[];
  onImported: () => Promise<void> | void;
  onClose: () => void;
  onOpenMdImport?: () => void;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'export' | 'import'>('export');
  const [format, setFormat] = useState<ExportFormat>('json');
  const [selected, setSelected] = useState<Set<string>>(() => new Set(notes.map((n) => n.id)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<{ imported: number; failed: FailedAsset[] } | null>(null);
  const [lastPackage, setLastPackage] = useState<{ payload: NoteTransferPackage; noteIdMap: Record<string, string> } | null>(null);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const doExport = async () => {
    setBusy(true);
    setError(undefined);
    try {
      if (format === 'json') {
        const res = await notesApi.exportNotes([...selected]);
        download(exportFileName(), JSON.stringify(res.payload, null, 2));
        setNotice(
          res.missingAssets.length > 0
            ? t('notes.exportMissing', { count: String(res.missingAssets.length) })
            : t('notes.exportDone'),
        );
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
        });
      } catch {
        failed.push(job);
      }
      done += 1;
      setProgress({ done, total: jobs.length });
    }
    return { imported: Object.keys(noteIdMap).length, failed };
  };

  const doImport = async (file: File) => {
    setBusy(true);
    setError(undefined);
    setResult(null);
    try {
      const payload = JSON.parse(await file.text()) as NoteTransferPackage;
      if (payload?.version !== 1 || !Array.isArray(payload.notes) || !Array.isArray(payload.notebooks)) {
        throw new Error(t('notes.importInvalid'));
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
        const res = await notesApi.importNotes(batch);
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
          failed: String(upload.failed.length),
        }),
      );
      await onImported();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setProgress(null);
    }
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
          <h3>{t('notes.transferTitle')}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <IconClose size={18} />
          </button>
        </div>

        <div className="mode-switch note-transfer-tabs" role="tablist">
          <button className={`mode-btn ${tab === 'export' ? 'active' : ''}`} onClick={() => setTab('export')}>
            {t('notes.tabExport')}
          </button>
          <button className={`mode-btn ${tab === 'import' ? 'active' : ''}`} onClick={() => setTab('import')}>
            {t('notes.tabImport')}
          </button>
        </div>

        {error && <div className="form-error">{error}</div>}
        {notice && <div className="notice">{notice}</div>}

        {tab === 'export' ? (
          <>
            <div className="exec-cond-tabs" role="tablist">
              {(['json', 'markdown', 'word', 'pdf'] as const).map((f) => (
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
              {notes.map((n) => (
                <label className="transfer-row" key={n.id}>
                  <input type="checkbox" checked={selected.has(n.id)} onChange={() => toggle(n.id)} />
                  <span>{n.name}</span>
                </label>
              ))}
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
        ) : (
          <>
            <div className="transfer-import">
              <label className="btn secondary small">
                {t('notes.importPackage')}
                <input
                  type="file"
                  accept="application/json,.json"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.currentTarget.value = '';
                    if (file) void doImport(file);
                  }}
                />
              </label>
              {onOpenMdImport && (
                <button className="btn secondary small" type="button" onClick={onOpenMdImport}>
                  {t('notes.importMarkdown')}
                </button>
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
