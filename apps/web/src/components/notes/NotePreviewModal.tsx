import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  parseNoteExecUnits,
  type Note,
  type NoteExecRequiredParam,
  type NoteExecStartInput,
  type NoteExecUnit,
  type RiskLevel,
} from '@workbench/shared';
import { notesApi } from '../../api/notes';
import { translateSys, useI18n } from '../../i18n';
import { useNoteExec } from '../../hooks/useNoteExec';
import { notify } from '../NoticeHost';
import { EnhancedMarkdown } from '../markdown/EnhancedMarkdown';
import { IconClose, IconDownload, IconEdit, IconPin, IconStar } from '../Icons';
import { NoteColorDot } from './NoteColorDot';
import { NoteExecHistory } from './NoteExecHistory';
import { NoteExecMarkdown } from './NoteExecMarkdown';
import { NoteExecPanel } from './NoteExecPanel';
import { NoteExecParamModal } from './NoteExecParamModal';
import { RiskConfirmHost, useRiskConfirm } from '../RiskConfirmHost';
import { resolveNoteExecRisk } from './noteExecRisk';
import { useHostPlatform } from '../../hooks/useHostPlatform';
import { resolveNoteAssetUrl } from './noteMarkdown';

export interface NotePreviewModalProps {
  note: Note;
  onClose: () => void;
  /** 打开后自动整篇执行（列表执行入口） */
  autoRun?: boolean;
  /** 执行中状态回传（列表状态点） */
  onExecState?: (running: boolean) => void;
  /** 编辑当前笔记（预览 → 编辑 一步可达） */
  onEdit?: () => void;
}

/** 笔记只读预览：不可执行时保持 Markdown 渲染；可执行时走分段执行视图 */
export function NotePreviewModal({ note, onClose, autoRun, onExecState, onEdit }: NotePreviewModalProps) {
  const { t } = useI18n();
  const executable = Boolean(note.executable);
  const { session, running, start, cancel } = useNoteExec(executable ? note.id : undefined);
  const [showHistory, setShowHistory] = useState(false);
  const [execError, setExecError] = useState<string | undefined>(undefined);
  const [paramPrompt, setParamPrompt] = useState<{
    params: NoteExecRequiredParam[];
    input: NoteExecStartInput;
  } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [execUnits, setExecUnits] = useState<NoteExecUnit[] | undefined>(undefined);
  const autoStarted = useRef(false);
  const hostPlatform = useHostPlatform();
  const riskConfirm = useRiskConfirm();
  // 执行前按单元聚合最高风险统一确认一次（引用态 + 派生 + 代码，§10.4）

  // 手动打开执行面板时拉取当前平台可执行单元清单（autoRun 不展示清单，保持既有整篇执行）
  useEffect(() => {
    if (!executable || autoRun) return;
    let alive = true;
    notesApi
      .getExecUnits(note.id)
      .then((res) => {
        if (alive) setExecUnits(res.units);
      })
      .catch(() => {
        if (alive) setExecUnits(undefined);
      });
    return () => {
      alive = false;
    };
  }, [executable, autoRun, note.id]);

  /** 预览页直接导出：引用的工具/流水线会解析为可读内容 */
  const handleExport = async (format: 'markdown' | 'word' | 'pdf') => {
    setExporting(true);
    try {
      const exporter = await import('./noteExport');
      if (format === 'markdown') exporter.exportNoteMarkdown(note);
      else if (format === 'word') await exporter.exportNoteWord(note);
      else await exporter.exportNotePdf(note);
      notify(t('notes.exportDone'), 'success');
    } catch (e) {
      notify(t('common.opFailed', { message: (e as Error).message }), 'error');
    } finally {
      setExporting(false);
    }
  };

  /** 实际开始：先收集参数：有用户参数则弹窗（统一 / 分表），否则直接开始 */
  const doStart = useCallback(
    async (input: NoteExecStartInput = {}) => {
      setExecError(undefined);
      try {
        const all = await notesApi.getExecParams(note.id, input.unitIds);
        const relevant = input.unitId ? all.filter((p) => p.unitId === input.unitId) : all;
        if (relevant.length > 0) {
          setParamPrompt({ params: relevant, input });
          return;
        }
        await start(input);
      } catch (e) {
        setExecError((e as Error).message);
      }
    },
    [note.id, start],
  );

  const requestStart = useCallback(
    async (input: NoteExecStartInput = {}) => {
      let risk: RiskLevel = 'low';
      let count = 1;
      try {
        const parsed = parseNoteExecUnitsForCount(note.body ?? '', hostPlatform, input);
        count = parsed;
        risk = await resolveNoteExecRisk(note.body ?? '', hostPlatform, input);
      } catch {
        risk = 'low';
      }
      riskConfirm.ask({
        name: note.name,
        risk,
        detail: t('notes.exec.riskDetail', { count: String(count) }),
        onConfirm: () => void doStart(input),
      });
    },
    [note.body, hostPlatform, note.name, riskConfirm, doStart, t],
  );

  useEffect(() => {
    if (!executable || !autoRun || autoStarted.current) return;
    autoStarted.current = true;
    // 已有运行中会话时 start 会返回 busy，忽略即可（界面已恢复该会话）
    void requestStart({});
  }, [executable, autoRun, requestStart]);

  const runUnit = (unitId: string) => {
    void requestStart({ unitId });
  };

  useEffect(() => {
    onExecState?.(running);
  }, [running, onExecState]);

  useEffect(
    () => () => {
      onExecState?.(false);
    },
    [onExecState],
  );

  return (
    <div className="modal-overlay">
      <div className="modal note-preview-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3 className="note-preview-head">
            <NoteColorDot color={note.color} size={10} />
            {note.name}
            {note.favorite && <IconStar size={14} className="inline-star" />}
            {note.pinned && <IconPin size={14} className="note-pin-icon" />}
          </h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <IconClose size={18} />
          </button>
        </div>

        <div className="note-preview-body">
          {note.description ? (
            <div className="note-preview-desc">{note.description}</div>
          ) : (
            <div className="note-preview-desc field-hint">{t('notes.previewDescEmpty')}</div>
          )}

          {executable && (
            <NoteExecPanel
              noteId={note.id}
              session={session}
              units={autoRun ? undefined : execUnits}
              onStart={requestStart}
              onCancel={() => void cancel().catch(() => undefined)}
              onOpenHistory={() => setShowHistory(true)}
            />
          )}

          {execError && <div className="form-error">{translateSys(execError)}</div>}

          {note.body.trim() ? (
            executable ? (
              <NoteExecMarkdown
                text={note.body}
                noteId={note.id}
                executable
                session={session}
                onRunUnit={runUnit}
                onCancel={() => void cancel().catch(() => undefined)}
              />
            ) : (
              <EnhancedMarkdown text={note.body} resolveUrl={resolveNoteAssetUrl} />
            )
          ) : (
            <div className="empty">
              <div className="empty-title">{t('notes.previewEmpty')}</div>
            </div>
          )}
        </div>

        <div className="note-preview-foot">
          <span className="field-hint">
            {t('notes.createdAt', { time: new Date(note.createdAt).toLocaleString() })} ·{' '}
            {t('notes.updatedAt', { time: new Date(note.updatedAt).toLocaleString() })}
          </span>
          <div className="note-preview-actions">
            <div className="note-export-menu" title={t('common.export')}>
              <button className="btn small secondary" type="button" disabled={exporting}>
                <IconDownload size={15} /> {exporting ? t('common.loading') : t('common.export')}
              </button>
              <div className="note-export-popover">
                {(['markdown', 'word', 'pdf'] as const).map((format) => (
                  <button key={format} type="button" onClick={() => void handleExport(format)}>
                    {t(`notes.exportFormat.${format}`)}
                  </button>
                ))}
              </div>
            </div>
            {onEdit && (
              <button className="btn small secondary" type="button" onClick={() => { onClose(); onEdit(); }}>
                <IconEdit size={15} /> {t('common.edit')}
              </button>
            )}
            <button className="btn small secondary" type="button" onClick={onClose}>
              {t('common.close')}
            </button>
          </div>
        </div>

        {showHistory && <NoteExecHistory noteId={note.id} onClose={() => setShowHistory(false)} />}
        <RiskConfirmHost request={riskConfirm.request} onClose={riskConfirm.close} />

        {paramPrompt && (
          <NoteExecParamModal
            params={paramPrompt.params}
            onSubmit={(args) => {
              const { input } = paramPrompt;
              setParamPrompt(null);
              void start({ ...input, args }).catch((e) => setExecError((e as Error).message));
            }}
            onClose={() => setParamPrompt(null)}
          />
        )}
      </div>
    </div>
  );
}


/** 目标单元数（风险提示用）：按 unitId / unitIds 过滤；无匹配按 1 */
function parseNoteExecUnitsForCount(body: string, platform: Parameters<typeof parseNoteExecUnits>[1], input: NoteExecStartInput): number {
  const selected = parseNoteExecUnits(body, platform).selected;
  const wanted = input.unitId
    ? [input.unitId]
    : input.unitIds && input.unitIds.length > 0
      ? input.unitIds
      : null;
  const targets = wanted ? selected.filter((unit) => wanted.includes(unit.id)) : selected;
  return targets.length > 0 ? targets.length : 1;
}
