import type { DependencyConflict, DependencyResolution } from '@workbench/shared';
import { useI18n } from '../../i18n';

const STRATEGIES = ['skip', 'overwrite', 'copy'] as const;

export interface DependencyConflictPanelProps {
  conflicts: DependencyConflict[];
  resolutions: DependencyResolution[];
  onChange: (next: DependencyResolution[]) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

function conflictKey(c: { kind: string; sourceId: string }): string {
  return `${c.kind}:${c.sourceId}`;
}

/** 依赖冲突勾选面板：每项默认 skip，可改 overwrite / copy；取消不落地 */
export function DependencyConflictPanel({
  conflicts,
  resolutions,
  onChange,
  onConfirm,
  onCancel,
}: DependencyConflictPanelProps) {
  const { t } = useI18n();

  const strategyOf = (c: DependencyConflict): DependencyResolution['strategy'] =>
    resolutions.find((r) => r.kind === c.kind && r.sourceId === c.sourceId)?.strategy ?? 'skip';

  const setStrategy = (c: DependencyConflict, strategy: DependencyResolution['strategy']) => {
    const rest = resolutions.filter((r) => !(r.kind === c.kind && r.sourceId === c.sourceId));
    onChange([...rest, { kind: c.kind, sourceId: c.sourceId, strategy }]);
  };

  return (
    <div className="transfer-import-group dependency-conflict-panel">
      <div className="transfer-import-title">{t('notes.conflict.title')}</div>
      <div className="field-hint">{t('notes.conflict.hint')}</div>
      <div className="transfer-list">
        {conflicts.map((c) => {
          const current = strategyOf(c);
          const matched =
            c.matchedBy === 'both'
              ? t('notes.conflict.matchedBoth')
              : c.matchedBy === 'id'
                ? t('notes.conflict.matchedId')
                : t('notes.conflict.matchedName');
          return (
            <div className="transfer-group" key={conflictKey(c)}>
              <div className="transfer-group-head">
                <span>
                  {c.kind === 'tool' ? t('notes.conflict.kindTool') : t('notes.conflict.kindPipeline')}
                </span>
                <span>{c.name}</span>
                <span className="field-hint">{matched}</span>
                <span className="field-hint">{t('notes.conflict.local', { name: c.localName })}</span>
              </div>
              <div className="transfer-group-items">
                {STRATEGIES.map((s) => (
                  <label className="transfer-item" key={s}>
                    <input
                      type="radio"
                      name={`conflict-${conflictKey(c)}`}
                      checked={current === s}
                      onChange={() => setStrategy(c, s)}
                    />
                    <span>{t(`notes.conflict.strategy.${s}`)}</span>
                  </label>
                ))}
              </div>
              {current === 'overwrite' && (
                <div className="form-error">{t('notes.conflict.overwriteWarn')}</div>
              )}
            </div>
          );
        })}
      </div>
      <div className="modal-actions">
        <button className="btn secondary" type="button" onClick={onCancel}>
          {t('notes.conflict.cancel')}
        </button>
        <button className="btn primary" type="button" onClick={onConfirm}>
          {t('notes.conflict.confirm')}
        </button>
      </div>
    </div>
  );
}
