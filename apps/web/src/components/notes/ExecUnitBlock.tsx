import { useEffect, useState } from 'react';
import type { NoteExecUnit, NoteExecUnitState } from '@workbench/shared';
import { translateSys, useI18n } from '../../i18n';
import { IconChevronDown, IconChevronUp, IconPlay, IconStop } from '../Icons';
import { CodeBlock } from '../markdown/CodeBlock';
import { EmbeddedEntityCard } from '../markdown/EmbeddedEntityCard';

export interface ExecUnitBlockProps {
  unit: NoteExecUnit;
  /** 会话中的单元状态；未执行时为 undefined（按等待展示） */
  state?: NoteExecUnitState;
  noteId: string;
  /** 是否允许发起执行（不可执行笔记 / 平台跳过时为 false） */
  canRun: boolean;
  onRun?: () => void;
  onCancel?: () => void;
}

function idleState(unit: NoteExecUnit): NoteExecUnitState {
  return {
    unitId: unit.id,
    kind: unit.kind,
    label: unit.label ?? unit.entityName ?? unit.language ?? unit.id,
    language: unit.language,
    entityId: unit.entityId,
    status: 'pending',
    output: '',
    exitCode: null,
  };
}

function formatElapsed(startedAt?: number, endedAt?: number): string | undefined {
  if (!startedAt) return undefined;
  const ms = Math.max(0, (endedAt ?? Date.now()) - startedAt);
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/** 执行单元：代码 / 实体 + 状态 + 折叠区（默认收起，运行中自动展开） */
export function ExecUnitBlock({ unit, state, noteId, canRun, onRun, onCancel }: ExecUnitBlockProps) {
  const { t } = useI18n();
  const current = state ?? idleState(unit);
  const running = current.status === 'running';
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (running) setOpen(true);
  }, [running]);

  const elapsed = formatElapsed(current.startedAt, current.endedAt);
  const hasOutput = Boolean(current.output);
  const statusText = t(`notes.exec.status.${current.status}`);
  const skippedReason =
    current.status === 'skipped'
      ? current.error
        ? translateSys(current.error)
        : t('notes.exec.skippedPlatform')
      : undefined;

  return (
    <div className={`exec-unit exec-unit-${current.status} ${open ? 'open' : ''}`} data-unit-id={unit.id} data-note-id={noteId}>
      <div className="exec-unit-head">
        <button
          type="button"
          className="exec-unit-toggle"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          title={open ? t('notes.exec.collapseBlock') : t('notes.exec.expandBlock')}
        >
          {open ? <IconChevronUp size={15} /> : <IconChevronDown size={15} />}
        </button>
        <span className="exec-unit-label">
          {unit.kind === 'code' ? (
            <span className="exec-lang-badge">{unit.language ?? 'shell'}</span>
          ) : (
            <span className="exec-kind-badge">{t(`notes.exec.kind.${unit.kind}`)}</span>
          )}
          {current.label}
        </span>
        <span className={`exec-status exec-status-${current.status}`}>{statusText}</span>
        {elapsed && <span className="exec-meta">{elapsed}</span>}
        {current.exitCode !== null && current.exitCode !== undefined && (
          <span className="exec-meta">{t('notes.exec.exitCode', { code: String(current.exitCode) })}</span>
        )}
        {canRun && !running && onRun && (
          <button type="button" className="icon-btn exec-run-btn" title={t('notes.exec.runUnit')} onClick={onRun}>
            <IconPlay size={14} />
          </button>
        )}
        {running && onCancel && (
          <button type="button" className="icon-btn exec-run-btn" title={t('notes.exec.cancel')} onClick={onCancel}>
            <IconStop size={14} />
          </button>
        )}
      </div>

      {open && (
        <div className="exec-unit-body">
          {unit.kind === 'code' ? (
            <CodeBlock text={unit.code ?? ''} className={`language-${unit.language ?? 'shell'}`} />
          ) : (
            <EmbeddedEntityCard
              spec={{
                kind: unit.kind,
                id: unit.entityId,
                name: unit.entityName,
                executable: false,
                collapsed: false,
                ...(unit.local
                  ? {
                      mode: 'fork' as const,
                      unit: unit.unitKey ?? unit.id,
                      origin: unit.origin,
                      originName: unit.originName,
                      snapshot: unit.local,
                    }
                  : {}),
              }}
              allowExecute={false}
            />
          )}

          {skippedReason && <div className="exec-skip-reason">{skippedReason}</div>}

          {(hasOutput || current.error || running) && (
            <div className="exec-output-wrap">
              {current.truncated && <div className="exec-truncated">{t('notes.exec.truncated')}</div>}
              {current.error && <div className="exec-error">{translateSys(current.error)}</div>}
              {hasOutput ? (
                <pre className="exec-output">{current.output}</pre>
              ) : (
                <div className="field-hint">{t('notes.exec.noOutput')}</div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
