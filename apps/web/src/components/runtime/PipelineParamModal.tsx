import { useState } from 'react';
import type { PipelineRequiredParam } from '@workbench/shared';
import { useI18n } from '../../i18n';
import { IconClose } from '../Icons';

/**
 * 执行前参数弹窗：收集流水线全部未设值的必填参数。
 * 每项 key = `${scriptId}.${paramName}`，按所属步骤/脚本分组展示。
 */
export function PipelineParamModal({
  pipelineName,
  params,
  onSubmit,
  onClose,
}: {
  pipelineName: string;
  params: PipelineRequiredParam[];
  onSubmit: (values: Record<string, string>) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [values, setValues] = useState<Record<string, string>>(() => {
    const seed: Record<string, string> = {};
    for (const rp of params) seed[rp.key] = rp.param.default ?? '';
    return seed;
  });
  const [error, setError] = useState('');

  const submit = () => {
    const missing = params.find((rp) => {
      if (!rp.param.required) return false;
      if (rp.param.type === 'boolean') return false;
      return !String(values[rp.key] ?? '').trim();
    });
    if (missing) {
      setError(t('pipelines.paramRequiredError', { name: missing.param.label || missing.param.name }));
      return;
    }
    onSubmit(values);
  };

  // 按步骤 + 脚本分组
  const groups = new Map<string, PipelineRequiredParam[]>();
  for (const rp of params) {
    const key = `${rp.stepName}||${rp.scriptLabel}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(rp);
  }

  return (
    <div className="modal-overlay">
      <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{t('pipelines.paramTitle')} · {pipelineName}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <IconClose size={18} />
          </button>
        </div>
        <div className="form">
          <div className="field-hint">{t('pipelines.paramDesc')}</div>
          {[...groups.entries()].map(([key, list]) => {
            const [stepName, scriptLabel] = key.split('||');
            return (
              <div key={key} className="param-group">
                <div className="param-group-head">
                  {stepName || '—'} · {scriptLabel || '—'}
                </div>
                {list.map((rp) => {
                  const p = rp.param;
                  return (
                    <div className="form-row" key={rp.key}>
                      <label>
                        {p.label || p.name}
                        {p.required && <span className="required-star"> *</span>}
                      </label>
                      {p.description && <div className="field-hint">{p.description}</div>}
                      {p.type === 'boolean' ? (
                        <input
                          type="checkbox"
                          checked={values[rp.key] === 'true'}
                          onChange={(e) =>
                            setValues({ ...values, [rp.key]: e.target.checked ? 'true' : 'false' })
                          }
                        />
                      ) : p.type === 'enum' ? (
                        <select
                          value={values[rp.key] ?? ''}
                          onChange={(e) => setValues({ ...values, [rp.key]: e.target.value })}
                        >
                          <option value="">—</option>
                          {(p.options ?? []).map((o) => (
                            <option key={o} value={o}>
                              {o}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type={p.type === 'secret' ? 'password' : p.type === 'number' ? 'number' : 'text'}
                          value={values[rp.key] ?? ''}
                          onChange={(e) => setValues({ ...values, [rp.key]: e.target.value })}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
          {error && <div className="form-error">{error}</div>}
        </div>
        <div className="modal-footer">
          <button className="btn secondary" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn" onClick={submit}>{t('common.start')}</button>
        </div>
      </div>
    </div>
  );
}
