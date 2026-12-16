import { useState } from 'react';
import type { ParamInject, Runtime, ToolParam } from '@workbench/shared';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';
import { IconPlus, IconTrash } from '../Icons';

const TYPES: ToolParam['type'][] = ['string', 'number', 'boolean', 'enum', 'path', 'secret'];
const INJECTS: ParamInject[] = ['env', 'positional', 'flag', 'template'];

const EMPTY_PARAM: ToolParam = {
  name: '',
  type: 'string',
  required: false,
  mode: 'user',
  inject: 'env',
  origin: 'manual',
};

/** 参数定义编辑器：识别只做预填，用户确认后落库 */
export function ParamEditor({
  params,
  onChange,
  scriptPath,
  runtime,
}: {
  params: ToolParam[];
  onChange: (next: ToolParam[]) => void;
  scriptPath?: string;
  runtime?: Runtime;
}) {
  const { t } = useI18n();
  const [inspecting, setInspecting] = useState(false);
  const [msg, setMsg] = useState('');

  // 系统保留变量：脚本参数不得占用（服务端也会再校验一次）
  const RESERVED = new Set(['WB_HOME', 'WB_TOOL_NAME', 'WB_TOOL_CWD', 'WB_MODULE_NAME']);
  const isReserved = (name: string) => RESERVED.has(name) || name.startsWith('WB_ARG_');

  const patch = (p: Partial<ToolParam>, i: number) => {
    if (p.name !== undefined && isReserved(p.name)) {
      setMsg(t('settings.runtime.paramReserved', { name: p.name }));
      return;
    }
    setMsg('');
    onChange(params.map((x, j) => (j === i ? { ...x, ...p } : x)));
  };

  const probeHelp = async () => {
    if (!scriptPath?.trim()) return;
    setInspecting(true);
    setMsg('');
    try {
      let interpreter = runtime?.interpreter;
      if (!interpreter && runtime?.kind && runtime.kind !== 'shell') {
        const found = await api.post<{ detected?: { path: string } }>('/api/runtime/detect', {
          kind: runtime.kind,
          scriptPath,
        });
        interpreter = found.detected?.path;
      }
      if (!interpreter) {
        setMsg(t('settings.runtime.notDetected'));
        return;
      }
      const res = await api.post<{ output: string; params: ToolParam[] }>('/api/runtime/help-probe', {
        kind: runtime?.kind ?? 'shell',
        interpreter,
        entry: scriptPath,
        entryKind: runtime?.entryKind,
      });
      const names = new Set(params.map((p) => p.name));
      const merged = [
        ...params,
        ...(res.params ?? []).filter((p) => !names.has(p.name) && !isReserved(p.name)),
      ];
      onChange(merged);
      setMsg(
        merged.length > params.length
          ? `${merged.length - params.length} param(s) · help`
          : (res.output || '').slice(0, 200),
      );
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setInspecting(false);
    }
  };

  const inspect = async () => {
    if (!scriptPath?.trim()) return;
    setInspecting(true);
    setMsg('');
    try {
      const res = await api.post<{ params?: ToolParam[]; source?: string }>('/api/tools/inspect-params', {
        path: scriptPath,
      });
      const found = res.params ?? [];
      if (found.length) {
        onChange(found);
        setMsg(`${found.length} param(s) · ${res.source}`);
      } else {
        setMsg(t('tools.inspectNone'));
      }
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setInspecting(false);
    }
  };

  return (
    <div className="param-editor">
      <div className="form-section-head">
        <div>
          <span className="form-section-title">{t('tools.paramSection')}</span>
          <span className="form-section-hint">{t('tools.paramHint')}</span>
        </div>
        <div className="param-actions">
          {scriptPath?.trim() && (
            <>
              <button type="button" className="btn secondary small" onClick={() => void inspect()} disabled={inspecting}>
                {inspecting ? t('tools.inspecting') : t('tools.inspect')}
              </button>
              <button type="button" className="btn secondary small" onClick={() => void probeHelp()} disabled={inspecting}>
                {t('tools.probeHelp')}
              </button>
            </>
          )}
          <button type="button" className="btn secondary small" onClick={() => onChange([...params, { ...EMPTY_PARAM }])}>
            <IconPlus size={14} /> {t('tools.addParam')}
          </button>
        </div>
      </div>
      {msg && <div className="field-hint">{msg}</div>}

      {params.map((p, i) => (
        <div className="step-card param-card" key={i}>
          <div className="step-card-head">
            <span className="step-index">#{i + 1}</span>
            <button
              type="button"
              className="row-remove"
              title={t('tools.paramRemove')}
              onClick={() => onChange(params.filter((_, j) => j !== i))}
            >
              <IconTrash size={15} />
            </button>
          </div>
          <div className="form-grid">
            <div className="form-row">
              <label>{t('tools.paramName')}</label>
              <input value={p.name} onChange={(e) => patch({ name: e.target.value }, i)} placeholder="env" />
            </div>
            <div className="form-row">
              <label>{t('tools.paramLabel')}</label>
              <input value={p.label ?? ''} onChange={(e) => patch({ label: e.target.value }, i)} />
            </div>
            <div className="form-row">
              <label>{t('tools.paramType')}</label>
              <select value={p.type} onChange={(e) => patch({ type: e.target.value as ToolParam['type'] }, i)}>
                {TYPES.map((tp) => <option key={tp} value={tp}>{tp}</option>)}
              </select>
            </div>
            <div className="form-row">
              <label>{t('tools.paramMode')}</label>
              <select value={p.mode} onChange={(e) => patch({ mode: e.target.value as ToolParam['mode'] }, i)}>
                <option value="user">{t('tools.paramUser')}</option>
                <option value="fixed">{t('tools.paramFixed')}</option>
              </select>
            </div>
            <div className="form-row">
              <label>{t('tools.paramInject')}</label>
              <select value={p.inject ?? 'env'} onChange={(e) => patch({ inject: e.target.value as ParamInject }, i)}>
                {INJECTS.map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
            </div>
            <div className="form-row param-required-row">
              <label>{t('tools.paramRequired')}</label>
              <input type="checkbox" checked={p.required} onChange={(e) => patch({ required: e.target.checked }, i)} />
            </div>
            <div className="form-row">
              <label>{p.mode === 'fixed' ? t('tools.paramValue') : t('tools.paramDefault')}</label>
              <input
                value={p.mode === 'fixed' ? (p.value ?? '') : (p.default ?? '')}
                onChange={(e) => patch(p.mode === 'fixed' ? { value: e.target.value } : { default: e.target.value }, i)}
              />
            </div>
            {p.type === 'enum' && (
              <div className="form-row">
                <label>{t('tools.paramOptions')}</label>
                <input
                  value={(p.options ?? []).join(',')}
                  onChange={(e) => patch({ options: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) }, i)}
                  placeholder="dev,test,prod"
                />
              </div>
            )}
          </div>
          <div className="form-row">
            <label>Description</label>
            <input value={p.description ?? ''} onChange={(e) => patch({ description: e.target.value }, i)} />
          </div>
        </div>
      ))}
    </div>
  );
}
