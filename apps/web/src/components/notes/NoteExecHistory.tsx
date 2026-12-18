import { useEffect, useState } from 'react';
import type { NoteExecRunDetail, NoteExecRunSummary } from '@workbench/shared';
import { notesApi } from '../../api/notes';
import { translateSys, useI18n } from '../../i18n';
import { IconChevron, IconClose } from '../Icons';

export interface NoteExecHistoryProps {
  noteId: string;
  onClose: () => void;
}

/** 执行历史：会话列表 + 只读详情（单元日志、退出码、截断标记） */
export function NoteExecHistory({ noteId, onClose }: NoteExecHistoryProps) {
  const { t } = useI18n();
  const [runs, setRuns] = useState<NoteExecRunSummary[] | null>(null);
  const [detail, setDetail] = useState<NoteExecRunDetail | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let alive = true;
    void notesApi
      .listExecRuns(noteId)
      .then((list) => {
        if (alive) setRuns(list);
      })
      .catch((e) => {
        if (alive) {
          setRuns([]);
          setError((e as Error).message);
        }
      });
    return () => {
      alive = false;
    };
  }, [noteId]);

  const openRun = async (runId: string) => {
    setLoading(true);
    setError(undefined);
    try {
      setDetail(await notesApi.getExecRun(noteId, runId));
    } catch {
      setDetail(null);
      setError(t('notes.exec.historyExpired'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal exec-history-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{t('notes.exec.historyTitle')}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <IconClose size={18} />
          </button>
        </div>

        {error && <div className="form-error">{error}</div>}

        {detail ? (
          <div className="exec-history-detail">
            <button type="button" className="btn secondary small" onClick={() => setDetail(null)}>
              <IconChevron size={14} /> {t('notes.exec.historyBack')}
            </button>
            <div className="exec-history-meta">
              <span>{new Date(detail.startedAt).toLocaleString()}</span>
              <span className={`exec-status exec-status-${detail.status}`}>
                {t(`notes.exec.sessionStatus.${detail.status}`)}
              </span>
              <span>{t(`notes.exec.mode.${detail.mode}`)}</span>
              <span>{t(`notes.exec.platform.${detail.platform}`)}</span>
              <span>{t('notes.exec.unitCount', { count: String(detail.unitCount) })}</span>
              {detail.failedCount > 0 && (
                <span className="exec-error">
                  {t('notes.exec.failedCount', { count: String(detail.failedCount) })}
                </span>
              )}
            </div>
            {detail.error && <div className="exec-error">{translateSys(detail.error)}</div>}
            {detail.units.map((unit) => (
              <div key={unit.unitId} className="exec-history-unit">
                <div className="exec-history-unit-head">
                  <span className={`exec-dot exec-dot-${unit.status}`} aria-hidden="true" />
                  <span className="exec-unit-row-label">{unit.label}</span>
                  <span className="exec-unit-row-status">{t(`notes.exec.status.${unit.status}`)}</span>
                  {unit.exitCode !== null && unit.exitCode !== undefined && (
                    <span className="exec-meta">
                      {t('notes.exec.exitCode', { code: String(unit.exitCode) })}
                    </span>
                  )}
                </div>
                {unit.error && <div className="exec-error">{translateSys(unit.error)}</div>}
                {unit.truncated && <div className="exec-truncated">{t('notes.exec.truncated')}</div>}
                {unit.output ? (
                  <pre className="exec-output">{unit.output}</pre>
                ) : (
                  <div className="field-hint">{t('notes.exec.noOutput')}</div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="exec-history-list">
            {runs === null || loading ? (
              <div className="field-hint">{t('common.loading')}</div>
            ) : runs.length === 0 ? (
              <div className="field-hint">{t('notes.exec.historyEmpty')}</div>
            ) : (
              runs.map((run) => (
                <button key={run.id} type="button" className="exec-history-row" onClick={() => void openRun(run.id)}>
                  <span className="exec-history-time">{new Date(run.startedAt).toLocaleString()}</span>
                  <span>{t(`notes.exec.mode.${run.mode}`)}</span>
                  <span className={`exec-status exec-status-${run.status}`}>
                    {t(`notes.exec.sessionStatus.${run.status}`)}
                  </span>
                  <span>{t(`notes.exec.platform.${run.platform}`)}</span>
                  <span>{t('notes.exec.unitCount', { count: String(run.unitCount) })}</span>
                  {run.failedCount > 0 && (
                    <span className="exec-error">
                      {t('notes.exec.failedCount', { count: String(run.failedCount) })}
                    </span>
                  )}
                </button>
              ))
            )}
          </div>
        )}

        <div className="modal-actions">
          <button className="btn secondary" type="button" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
  );
}
