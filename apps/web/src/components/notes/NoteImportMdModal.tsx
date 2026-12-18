import { useState } from 'react';
import { useI18n } from '../../i18n';
import { IconClose } from '../Icons';
import { countExecBlocks, convertCodeFencesToExec, deriveNoteName, type NoteDraft } from './mdImport';

function relPath(file: File): string {
  const withPath = file as File & { webkitRelativePath?: string };
  return withPath.webkitRelativePath || file.name;
}

interface PendingImport {
  drafts: NoteDraft[];
  skipped: number;
  execCount: number;
  /** 自动从代码围栏转换出的可执行块数量 */
  converted: number;
}

/** 外部 Markdown 导入：选择文件/文件夹 → 生成草稿队列交给全页编辑器逐篇确认 */
export function NoteImportMdModal({
  onDrafts,
  onClose,
}: {
  onDrafts: (drafts: NoteDraft[], skipped: number) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  // 含执行块：先询问是否标记为可执行（默认否）
  const [pending, setPending] = useState<PendingImport | null>(null);
  const [markExecutable, setMarkExecutable] = useState(false);

  const collect = async (files: File[]) => {
    setError(undefined);
    setPending(null);
    setMarkExecutable(false);
    const mdFiles = files.filter((f) => /\.md$/i.test(f.name));
    const skipped = files.length - mdFiles.length;
    if (mdFiles.length === 0) {
      setNotice(t('notes.importNoMd'));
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
        setPending({ drafts: next, skipped, execCount, converted });
        return;
      }
      onDrafts(next, skipped);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const confirmImport = () => {
    if (!pending) return;
    onDrafts(
      pending.drafts.map((draft) => ({ ...draft, executable: markExecutable })),
      pending.skipped,
    );
    setPending(null);
  };

  return (
    <div className="modal-overlay">
      <div className="modal note-import-md-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{t('notes.importMarkdown')}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <IconClose size={18} />
          </button>
        </div>

        <div className="field-hint">{t('notes.importMdHint')}</div>
        {notice && <div className="notice">{notice}</div>}
        {error && <div className="form-error">{error}</div>}

        {pending && (
          <div className="notice exec-import-notice">
            <div>{t('notes.importExecFound', { count: String(pending.execCount) })}</div>
            {pending.converted > 0 && (
              <div className="field-hint">
                {t('notes.importConverted', { count: String(pending.converted) })}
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
          </div>
        )}

        {!pending && (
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
                  if (files.length) void collect(files);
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
                  if (files.length) void collect(files);
                }}
              />
            </label>
          </div>
        )}

        <div className="modal-actions">
          <button className="btn secondary" type="button" onClick={onClose}>
            {t('common.close')}
          </button>
          {pending && (
            <button className="btn primary" type="button" onClick={confirmImport}>
              {t('notes.importExecConfirm')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
