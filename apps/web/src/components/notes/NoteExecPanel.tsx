import { useEffect, useState } from 'react';
import type { NoteExecSession, NoteExecStartInput } from '@workbench/shared';
import { translateSys, useI18n } from '../../i18n';
import { IconHistory, IconPlay, IconStop } from '../Icons';

export interface NoteExecPanelProps {
  noteId: string;
  session?: NoteExecSession | null;
  onStart: (input?: NoteExecStartInput) => void | Promise<void>;
  onCancel: () => void | Promise<void>;
  onOpenHistory?: () => void;
}

/** 整篇执行面板：执行/取消、失败策略、会话状态与单元汇总、历史入口 */
export function NoteExecPanel({ noteId, session, onStart, onCancel, onOpenHistory }: NoteExecPanelProps) {
  const { t } = useI18n();
  const [onFail, setOnFail] = useState<'abort' | 'continue'>('abort');
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (session?.onFail) setOnFail(session.onFail);
  }, [session?.onFail]);

  const run = async () => {
    setError(undefined);
    try {
      await onStart({ onFail });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const stop = async () => {
    setError(undefined);
    try {
      await onCancel();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const running = session?.status === 'running';
  const counts = (session?.units ?? []).reduce<Record<string, number>>((acc, unit) => {
    acc[unit.status] = (acc[unit.status] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <div className="exec-panel" data-note-id={noteId}>
      <div className="exec-panel-head">
        <span className="exec-panel-title">{t('notes.exec.panelTitle')}</span>
        {session && (
          <span className={`exec-status exec-status-${session.status}`}>
            {t(`notes.exec.sessionStatus.${session.status}`)}
          </span>
        )}
        <div className="toolbar-spacer" />
        <label className="exec-fail-select">
          <span className="field-hint">{t('notes.exec.onFailLabel')}</span>
          <select
            value={onFail}
            disabled={running}
            onChange={(e) => setOnFail(e.target.value === 'continue' ? 'continue' : 'abort')}
          >
            <option value="abort">{t('notes.exec.onFailAbort')}</option>
            <option value="continue">{t('notes.exec.onFailContinue')}</option>
          </select>
        </label>
        {onOpenHistory && (
          <button type="button" className="btn secondary small" onClick={onOpenHistory}>
            <IconHistory size={14} /> {t('notes.exec.history')}
          </button>
        )}
        {running ? (
          <button type="button" className="btn secondary small" onClick={() => void stop()}>
            <IconStop size={14} /> {t('notes.exec.cancel')}
          </button>
        ) : (
          <button type="button" className="btn primary small" onClick={() => void run()}>
            <IconPlay size={14} /> {t('notes.exec.runAll')}
          </button>
        )}
      </div>

      {error && <div className="form-error">{translateSys(error)}</div>}

      {session && (
        <div className="exec-panel-body">
          <div className="exec-summary">
            {(['done', 'failed', 'skipped', 'cancelled', 'running', 'pending'] as const)
              .filter((status) => counts[status])
              .map((status) => (
                <span key={status} className={`exec-status exec-status-${status}`}>
                  {t(`notes.exec.status.${status}`)} {counts[status]}
                </span>
              ))}
            {session.error && <span className="exec-error">{translateSys(session.error)}</span>}
          </div>
          <div className="exec-unit-list">
            {session.units.map((unit) => (
              <div key={unit.unitId} className="exec-unit-row">
                <span className={`exec-dot exec-dot-${unit.status}`} aria-hidden="true" />
                <span className="exec-unit-row-label">{unit.label}</span>
                <span className="exec-unit-row-status">{t(`notes.exec.status.${unit.status}`)}</span>
                {unit.error && <span className="exec-unit-row-error">{translateSys(unit.error)}</span>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
