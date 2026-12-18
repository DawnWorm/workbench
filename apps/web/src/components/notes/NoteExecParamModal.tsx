import { useMemo, useState } from 'react';
import type { NoteExecArgs, NoteExecRequiredParam, ToolParam } from '@workbench/shared';
import { useI18n } from '../../i18n';
import { IconClose } from '../Icons';

export interface NoteExecParamModalProps {
  params: NoteExecRequiredParam[];
  onSubmit: (args: NoteExecArgs) => void;
  onClose: () => void;
}

type Mode = 'unified' | 'perUnit';

/** 分表模式内部键分隔符：单元 id 与参数键拼接，避免同名参数冲突 */
const SEP = '\u0000';

function seedUnified(params: NoteExecRequiredParam[]): Record<string, string> {
  const seed: Record<string, string> = {};
  for (const rp of params) {
    if (!(rp.param.name in seed)) seed[rp.param.name] = rp.param.default ?? '';
  }
  return seed;
}

function seedPerUnit(params: NoteExecRequiredParam[]): Record<string, string> {
  const seed: Record<string, string> = {};
  for (const rp of params) seed[rp.unitId + SEP + rp.key] = rp.param.default ?? '';
  return seed;
}

/**
 * 笔记执行参数弹窗：统一参数 / 分表参数两种模式。
 * - 统一：按参数名去重，一次填写应用到所有同名参数（流水线按脚本展开）；
 * - 分表：按单元分别填写，精确覆盖统一参数。
 */
export function NoteExecParamModal({ params, onSubmit, onClose }: NoteExecParamModalProps) {
  const { t } = useI18n();
  const [mode, setMode] = useState<Mode>('unified');
  const [unified, setUnified] = useState<Record<string, string>>(() => seedUnified(params));
  const [perUnit, setPerUnit] = useState<Record<string, string>>(() => seedPerUnit(params));
  const [error, setError] = useState('');

  const unifiedGroups = useMemo(() => {
    const map = new Map<string, { param: ToolParam; units: string[] }>();
    for (const rp of params) {
      const entry = map.get(rp.param.name);
      if (!entry) map.set(rp.param.name, { param: rp.param, units: [rp.unitLabel] });
      else if (!entry.units.includes(rp.unitLabel)) entry.units.push(rp.unitLabel);
    }
    return [...map.entries()];
  }, [params]);

  const unitGroups = useMemo(() => {
    const map = new Map<string, { unitLabel: string; items: NoteExecRequiredParam[] }>();
    for (const rp of params) {
      const entry = map.get(rp.unitId);
      if (!entry) map.set(rp.unitId, { unitLabel: rp.unitLabel, items: [rp] });
      else entry.items.push(rp);
    }
    return [...map.entries()];
  }, [params]);

  const submit = () => {
    if (mode === 'unified') {
      const missing = unifiedGroups.find(([name]) => {
        const needsValue = params.some(
          (rp) => rp.param.name === name && rp.param.required && rp.param.type !== 'boolean',
        );
        return needsValue && !String(unified[name] ?? '').trim();
      });
      if (missing) {
        setError(
          t('notes.exec.paramRequiredError', {
            name: missing[1].param.label || missing[1].param.name,
          }),
        );
        return;
      }
      onSubmit({ unified });
      return;
    }

    const missing = params.find(
      (rp) =>
        rp.param.required &&
        rp.param.type !== 'boolean' &&
        !String(perUnit[rp.unitId + SEP + rp.key] ?? '').trim(),
    );
    if (missing) {
      setError(
        t('notes.exec.paramRequiredError', {
          name: `${missing.unitLabel} · ${missing.param.label || missing.param.name}`,
        }),
      );
      return;
    }
    const grouped: Record<string, Record<string, string>> = {};
    for (const rp of params) {
      const value = perUnit[rp.unitId + SEP + rp.key] ?? '';
      (grouped[rp.unitId] ??= {})[rp.key] = value;
    }
    onSubmit({ perUnit: grouped });
  };

  const renderField = (id: string, param: ToolParam, value: string, onChange: (v: string) => void) => (
    <div className="form-row" key={id}>
      <label>
        {param.label || param.name}
        {param.required && <span className="required-star"> *</span>}
      </label>
      {param.description && <div className="field-hint">{param.description}</div>}
      {param.type === 'boolean' ? (
        <input
          type="checkbox"
          checked={value === 'true'}
          onChange={(e) => onChange(e.target.checked ? 'true' : 'false')}
        />
      ) : param.type === 'enum' ? (
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">—</option>
          {(param.options ?? []).map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      ) : (
        <input
          type={param.type === 'secret' ? 'password' : param.type === 'number' ? 'number' : 'text'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );

  return (
    <div className="modal-overlay">
      <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{t('notes.exec.paramsTitle')}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <IconClose size={18} />
          </button>
        </div>
        <div className="form">
          <div className="field-hint">{t('notes.exec.paramsDesc')}</div>
          <div className="exec-cond-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'unified'}
              className={`exec-cond-tab ${mode === 'unified' ? 'active' : ''}`}
              onClick={() => {
                setMode('unified');
                setError('');
              }}
            >
              {t('notes.exec.paramModeUnified')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'perUnit'}
              className={`exec-cond-tab ${mode === 'perUnit' ? 'active' : ''}`}
              onClick={() => {
                setMode('perUnit');
                setError('');
              }}
            >
              {t('notes.exec.paramModePerUnit')}
            </button>
          </div>
          <div className="field-hint">
            {mode === 'unified'
              ? t('notes.exec.paramModeUnifiedHint')
              : t('notes.exec.paramModePerUnitHint')}
          </div>

          {mode === 'unified'
            ? unifiedGroups.map(([name, group]) =>
                renderField(name, group.param, unified[name] ?? '', (v) =>
                  setUnified((prev) => ({ ...prev, [name]: v })),
                ),
              )
            : unitGroups.map(([unitId, group]) => (
                <div key={unitId} className="param-group">
                  <div className="param-group-head">{group.unitLabel}</div>
                  {group.items.map((rp) =>
                    renderField(
                      unitId + SEP + rp.key,
                      rp.param,
                      perUnit[unitId + SEP + rp.key] ?? '',
                      (v) => setPerUnit((prev) => ({ ...prev, [unitId + SEP + rp.key]: v })),
                    ),
                  )}
                </div>
              ))}

          {error && <div className="form-error">{error}</div>}
        </div>
        <div className="modal-footer">
          <button className="btn secondary" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn" onClick={submit}>
            {t('common.start')}
          </button>
        </div>
      </div>
    </div>
  );
}
