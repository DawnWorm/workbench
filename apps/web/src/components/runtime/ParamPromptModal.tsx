import { useState } from 'react';
import type { ToolParam } from '@workbench/shared';
import { useI18n } from '../../i18n';
import { IconClose } from '../Icons';

/** 启动前弹窗：只收集 mode=user 的参数，fixed 参数不出现在界面上 */
export function ParamPromptModal({
  toolName,
  params,
  initial,
  onSubmit,
  onClose,
}: {
  toolName: string;
  params: ToolParam[];
  initial: Record<string, string>;
  onSubmit: (values: Record<string, string>, remember: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [values, setValues] = useState<Record<string, string>>(() => {
    const seed: Record<string, string> = {};
    for (const p of params) seed[p.name] = initial[p.name] ?? p.default ?? '';
    return seed;
  });
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState('');

  const submit = () => {
    const missing = params.find((p) => p.required && !String(values[p.name] ?? '').trim());
    if (missing) {
      setError(t('tools.paramRequiredError', { name: missing.label || missing.name }));
      return;
    }
    onSubmit(values, remember);
  };

  return (
    <div className="modal-overlay">
      <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{t('tools.promptTitle')} · {toolName}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}><IconClose size={18} /></button>
        </div>
        <div className="form">
          <div className="field-hint">{t('tools.promptDesc')}</div>
          {params.map((p) => (
            <div className="form-row" key={p.name}>
              <label>
                {p.label || p.name}
                {p.required && <span className="required-star"> *</span>}
              </label>
              {p.description && <div className="field-hint">{p.description}</div>}
              {p.type === 'boolean' ? (
                <input
                  type="checkbox"
                  checked={values[p.name] === 'true'}
                  onChange={(e) => setValues({ ...values, [p.name]: e.target.checked ? 'true' : 'false' })}
                />
              ) : p.type === 'enum' ? (
                <select value={values[p.name]} onChange={(e) => setValues({ ...values, [p.name]: e.target.value })}>
                  <option value="">—</option>
                  {(p.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              ) : (
                <input
                  type={p.type === 'secret' ? 'password' : p.type === 'number' ? 'number' : 'text'}
                  value={values[p.name]}
                  onChange={(e) => setValues({ ...values, [p.name]: e.target.value })}
                />
              )}
            </div>
          ))}
          <label className="remember-row">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            {t('tools.remember')}
          </label>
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
