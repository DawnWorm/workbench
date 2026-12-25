import { useEffect, useState } from 'react';
import type { NoteExecSession, NoteExecStartInput, NoteExecUnit } from '@workbench/shared';
import { translateSys, useI18n } from '../../i18n';
import { IconHistory, IconPlay, IconShield, IconStop } from '../Icons';

export interface NoteExecPanelProps {
  noteId: string;
  session?: NoteExecSession | null;
  /** 当前平台可执行单元清单（手动执行前供勾选）；未加载时按全量执行 */
  units?: NoteExecUnit[];
  onStart: (input?: NoteExecStartInput) => void | Promise<void>;
  onCancel: () => void | Promise<void>;
  onOpenHistory?: () => void;
}

/** 整篇执行面板：执行/取消、失败策略（图标菜单）、单元勾选、会话状态与单元汇总、历史入口 */
export function NoteExecPanel({ noteId, session, units, onStart, onCancel, onOpenHistory }: NoteExecPanelProps) {
  const { t } = useI18n();
  const [onFail, setOnFail] = useState<'abort' | 'continue'>('abort');
  const [policyOpen, setPolicyOpen] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set((units ?? []).map((u) => u.id)),
  );

  useEffect(() => {
    if (session?.onFail) setOnFail(session.onFail);
  }, [session?.onFail]);

  // 单元清单到达/变化时默认全选
  useEffect(() => {
    setSelectedIds(new Set((units ?? []).map((u) => u.id)));
  }, [units]);

  const selectedUnits = (units ?? []).filter((u) => selectedIds.has(u.id));
  const selectionEmpty = units !== undefined && selectedUnits.length === 0;

  const toggleUnit = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const unitKindLabel = (unit: NoteExecUnit): string => {
    if (unit.kind === 'tool') return t('notes.conflict.kindTool');
    if (unit.kind === 'pipeline') return t('notes.conflict.kindPipeline');
    return unit.language ?? unit.kind;
  };

  const run = async () => {
    setError(undefined);
    try {
      if (units !== undefined) {
        if (selectedUnits.length === 0) return;
        await onStart({ unitIds: selectedUnits.map((u) => u.id), onFail });
        return;
      }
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
  const policyLabel = `${t('notes.exec.onFailLabel')}：${
    onFail === 'abort' ? t('notes.exec.onFailAbort') : t('notes.exec.onFailContinue')
  }`;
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
        <div className="menu-anchor">
          <button
            type="button"
            className={`btn secondary small icon exec-policy-btn ${policyOpen ? 'active' : ''}`}
            title={policyLabel}
            aria-label={policyLabel}
            aria-haspopup="menu"
            aria-expanded={policyOpen}
            disabled={running}
            onClick={() => setPolicyOpen((v) => !v)}
          >
            <IconShield size={15} />
          </button>
          {policyOpen && (
            <>
              <div className="menu-backdrop" onClick={() => setPolicyOpen(false)} />
              <div className="dropdown-menu exec-policy-menu" role="menu">
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={onFail === 'abort'}
                  className={onFail === 'abort' ? 'active' : ''}
                  onClick={() => {
                    setOnFail('abort');
                    setPolicyOpen(false);
                  }}
                >
                  {t('notes.exec.onFailAbort')}
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={onFail === 'continue'}
                  className={onFail === 'continue' ? 'active' : ''}
                  onClick={() => {
                    setOnFail('continue');
                    setPolicyOpen(false);
                  }}
                >
                  {t('notes.exec.onFailContinue')}
                </button>
              </div>
            </>
          )}
        </div>
        {onOpenHistory && (
          <button
            type="button"
            className="btn secondary small icon"
            onClick={onOpenHistory}
            title={t('notes.exec.history')}
            aria-label={t('notes.exec.history')}
          >
            <IconHistory size={15} />
          </button>
        )}
        {running ? (
          <button
            type="button"
            className="btn secondary small icon"
            onClick={() => void stop()}
            title={t('notes.exec.cancel')}
            aria-label={t('notes.exec.cancel')}
          >
            <IconStop size={15} />
          </button>
        ) : (
          <button
            type="button"
            className="btn primary small icon"
            onClick={() => void run()}
            title={t('notes.exec.runAll')}
            aria-label={t('notes.exec.runAll')}
            disabled={selectionEmpty}
          >
            <IconPlay size={15} />
          </button>
        )}
      </div>

      {units !== undefined && units.length > 0 && (
        <div className="exec-unit-list">
          <div className="field-hint">{t('notes.exec.selectUnitsHint')}</div>
          {units.map((unit) => (
            <label className="exec-unit-row" key={unit.id}>
              <input
                type="checkbox"
                checked={selectedIds.has(unit.id)}
                disabled={running}
                onChange={() => toggleUnit(unit.id)}
              />
              <span className="exec-unit-row-label">{unit.label ?? unit.entityName ?? unit.id}</span>
              <span className="exec-unit-row-status">{unitKindLabel(unit)}</span>
            </label>
          ))}
          {selectionEmpty && <div className="field-hint">{t('notes.exec.selectEmptyHint')}</div>}
        </div>
      )}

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
