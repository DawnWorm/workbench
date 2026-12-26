import { useEffect, useMemo, useState } from 'react';
import { EXEC_LANGUAGES, type ExecLanguage, type NoteExecUnit } from '@workbench/shared';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';
import { IconClose, IconEdit, IconTrash } from '../Icons';
import { ExecConditionTabs } from './ExecConditionTabs';
import type { ExecConditionKey, ExecVariants } from './noteExecEditor';

export interface ExecUnitEditorProps {
  unit: NoteExecUnit;
  variants: ExecVariants;
  /** 新建时隐藏删除入口 */
  isNew?: boolean;
  onSave: (payload: { language?: ExecLanguage; variants: ExecVariants }) => void;
  onRemove?: () => void;
  /** 实体单元：在笔记中调整（转为本地副本并打开结构化草稿编辑器） */
  onAdjust?: () => void;
  onClose: () => void;
}

const ORDER: ExecConditionKey[] = ['any', 'win', 'mac', 'linux'];

function firstFilled(variants: ExecVariants): ExecConditionKey {
  return ORDER.find((key) => variants[key] !== undefined) ?? 'any';
}

/**
 * 执行块结构化编辑：平台标签页 + 各平台内容 + 语言选择；
 * 实体单元额外提示「实体已改名，正文可能过期」（不自动改写正文）。
 */
export function ExecUnitEditor({ unit, variants, isNew, onSave, onRemove, onAdjust, onClose }: ExecUnitEditorProps) {
  const { t } = useI18n();
  const [drafts, setDrafts] = useState<ExecVariants>({ ...variants });
  const [active, setActive] = useState<ExecConditionKey>(() => firstFilled(variants));
  const [language, setLanguage] = useState<ExecLanguage>(unit.language ?? 'python');
  const [entityName, setEntityName] = useState<string | undefined>(unit.entityName);
  const [entityMissing, setEntityMissing] = useState(false);

  const isCode = unit.kind === 'code';
  const forkLocked = Boolean(unit.local);

  // 实体单元：读取当前实体名，用于「可能过期」提示
  useEffect(() => {
    if (isCode || !unit.entityId || forkLocked) return;
    let alive = true;
    const path = unit.kind === 'tool' ? `/api/tools/${unit.entityId}` : `/api/pipelines/${unit.entityId}`;
    void api
      .get<{ name?: string }>(path, { noRetry: true })
      .then((entity) => {
        if (alive) setEntityName(entity.name ?? unit.entityName);
      })
      .catch(() => {
        if (alive) setEntityMissing(true);
      });
    return () => {
      alive = false;
    };
  }, [isCode, unit.entityId, unit.kind, unit.entityName, forkLocked]);

  const stale = !isCode && Boolean(entityName && unit.entityName && entityName !== unit.entityName);

  const value = drafts[active] ?? '';
  const filledCount = useMemo(
    () => ORDER.filter((key) => drafts[key] !== undefined && drafts[key]!.trim() !== '').length,
    [drafts],
  );

  const save = () => {
    const next: ExecVariants = {};
    for (const key of ORDER) {
      const text = drafts[key];
      if (text !== undefined && text.trim() !== '') next[key] = text.replace(/\s+$/, '');
    }
    onSave({ language: isCode ? language : undefined, variants: next });
  };

  return (
    <div className="modal-overlay">
      <div className="modal exec-unit-editor" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>
            {isNew ? t('notes.exec.editorTitleNew') : t('notes.exec.editorTitle')} · {unit.id}
          </h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <IconClose size={18} />
          </button>
        </div>

        <div className="form">
          <div className="exec-editor-meta">
            {isCode ? (
              <label className="step-field">
                <span className="step-label">{t('notes.exec.editorLanguage')}</span>
                <select value={language} onChange={(e) => setLanguage(e.target.value as ExecLanguage)}>
                  {EXEC_LANGUAGES.map((lang) => (
                    <option key={lang} value={lang}>
                      {t(`notes.exec.lang.${lang}`)}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <div className="field-hint">
                {t('notes.exec.editorEntity', {
                  kind: t(`notes.exec.kind.${unit.kind}`),
                  name: entityName ?? unit.entityId ?? '',
                })}
              </div>
            )}
            <span className="field-hint">{t('notes.exec.editorFilled', { count: String(filledCount) })}</span>
          </div>

          {stale && <div className="notice">{t('notes.exec.editorStale')}</div>}
          {entityMissing && <div className="notice">{t('notes.exec.editorMissing')}</div>}

          <ExecConditionTabs
            conditionType="platform"
            variants={drafts}
            active={active}
            onChange={setActive}
          />

          {forkLocked ? (
            <div className="notice">{t('notes.exec.forkReadonly')}</div>
          ) : (
            <>
              <textarea
                className="exec-editor-input"
                value={value}
                placeholder={isCode ? t('notes.exec.editorCodePlaceholder') : t('notes.exec.editorBodyPlaceholder')}
                onChange={(e) => setDrafts({ ...drafts, [active]: e.target.value })}
              />
              <div className="field-hint">
                {isCode ? t('notes.exec.editorCodeHint') : t('notes.exec.editorBodyHint')}
              </div>
            </>
          )}
        </div>

        <div className="modal-footer">
          {!isCode && !forkLocked && onAdjust && (
            <button className="btn secondary" type="button" onClick={onAdjust}>
              <IconEdit size={15} /> {t('notes.exec.adjustAsFork')}
            </button>
          )}
          {!isNew && onRemove && !forkLocked && (
            <button className="btn secondary danger" type="button" onClick={onRemove}>
              <IconTrash size={15} /> {t('notes.exec.removeUnit')}
            </button>
          )}
          <div className="toolbar-spacer" />
          <button className="btn secondary" type="button" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" type="button" onClick={save} disabled={filledCount === 0 || forkLocked}>
            {t('common.save')}
          </button>
        </div>
      </div>
    </div>
  );
}
