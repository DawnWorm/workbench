import { useState } from 'react';
import type { Tool, ToolParam } from '@workbench/shared';
import { useI18n } from '../../i18n';
import { IconClose } from '../Icons';

/** 取工具需要用户填写的参数（mode=user）；fixed 参数不出现在界面 */
export function userParamsOf(tool: Tool): ToolParam[] {
  return (tool.command?.params ?? []).filter((p) => p.mode === 'user');
}

/**
 * 批量执行前的参数收集弹窗。
 * 参数按名称共享：同名参数在多个工具间自动带出同一值（编辑任一处即同步）。
 */
export function BatchExecuteModal({
  tools,
  totalCount,
  initial,
  onSubmit,
  onClose,
}: {
  /** 需要填写参数的工具（已过滤掉无 user 参数的工具） */
  tools: Tool[];
  /** 本次批量执行涉及的工具总数（用于按钮文案） */
  totalCount: number;
  /** 同名参数的初始值（来自各工具上次记住的输入） */
  initial: Record<string, string>;
  onSubmit: (values: Record<string, string>, remember: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [values, setValues] = useState<Record<string, string>>(() => {
    const seed: Record<string, string> = { ...initial };
    for (const tool of tools) {
      for (const p of userParamsOf(tool)) {
        if (seed[p.name] === undefined) seed[p.name] = p.default ?? '';
      }
    }
    return seed;
  });
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState('');
  const set = (name: string, v: string) => setValues((prev) => ({ ...prev, [name]: v }));

  const submit = () => {
    for (const tool of tools) {
      const missing = userParamsOf(tool).find(
        (p) => p.required && !String(values[p.name] ?? '').trim(),
      );
      if (missing) {
        setError(
          t('tools.paramRequiredError', { name: `${tool.name} · ${missing.label || missing.name}` }),
        );
        return;
      }
    }
    onSubmit(values, remember);
  };

  return (
    <div className="modal-overlay">
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{t('tools.batchExecuteTitle')}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <IconClose size={18} />
          </button>
        </div>
        <div className="form">
          <div className="field-hint">{t('tools.batchExecuteDesc')}</div>
          {tools.map((tool) => (
            <div className="batch-exec-tool" key={tool.id}>
              <div className="batch-exec-tool-name">{tool.name}</div>
              {userParamsOf(tool).map((p) => (
                <div className="form-row" key={`${tool.id}:${p.name}`}>
                  <label>
                    {p.label || p.name}
                    {p.required && <span className="required-star"> *</span>}
                  </label>
                  {p.description && <div className="field-hint">{p.description}</div>}
                  {p.type === 'boolean' ? (
                    <input
                      type="checkbox"
                      checked={values[p.name] === 'true'}
                      onChange={(e) => set(p.name, e.target.checked ? 'true' : 'false')}
                    />
                  ) : p.type === 'enum' ? (
                    <select value={values[p.name] ?? ''} onChange={(e) => set(p.name, e.target.value)}>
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
                      value={values[p.name] ?? ''}
                      onChange={(e) => set(p.name, e.target.value)}
                    />
                  )}
                </div>
              ))}
            </div>
          ))}
          <label className="remember-row">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            {t('tools.remember')}
          </label>
          {error && <div className="form-error">{error}</div>}
        </div>
        <div className="modal-footer">
          <button className="btn secondary" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn" onClick={submit}>
            {t('tools.batchExecuteAction', { count: totalCount })}
          </button>
        </div>
      </div>
    </div>
  );
}
