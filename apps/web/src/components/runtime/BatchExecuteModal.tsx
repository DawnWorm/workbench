import { useState } from 'react';
import type { Tool, ToolParam } from '@workbench/shared';
import { useI18n } from '../../i18n';
import { IconClose } from '../Icons';

/** 取工具需要用户填写的参数（mode=user）；fixed 参数不出现在界面 */
export function userParamsOf(tool: Tool): ToolParam[] {
  return (tool.command?.params ?? []).filter((p) => p.mode === 'user');
}

/** 参数填写模式：统一（同名共用一份）/ 分别（每个工具各填各的） */
type ParamMode = 'shared' | 'perTool';

/** 同名参数聚合项（统一模式使用） */
interface SharedField {
  name: string;
  param: ToolParam;
  /** 使用该参数的工具有哪些（仅用于提示） */
  toolNames: string[];
  required: boolean;
}

/**
 * 批量执行前的参数收集弹窗。
 *
 * 两种模式：
 * - 统一参数：同名参数只填一遍，所有使用该参数的工具共用同一值。
 * - 分别参数：每个工具单独填写自己的参数，互不影响。
 * 两种模式都只用内存状态，不落库、不写 localStorage。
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
  /** 各工具上次填写过的参数值（仅用于预填，不持久化本次输入） */
  initial: Record<string, Record<string, string>>;
  onSubmit: (argsByTool: Record<string, Record<string, string>>, remember: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [mode, setMode] = useState<ParamMode>('shared');
  const [error, setError] = useState('');
  const [remember, setRemember] = useState(true);

  // 统一模式：参数名 → 值
  const [shared, setShared] = useState<Record<string, string>>(() => {
    const seed: Record<string, string> = {};
    for (const tool of tools) {
      for (const p of userParamsOf(tool)) {
        if (seed[p.name] === undefined) {
          seed[p.name] = initial[tool.id]?.[p.name] ?? p.default ?? '';
        }
      }
    }
    return seed;
  });

  // 分别模式：工具 id → 参数名 → 值
  const [perTool, setPerTool] = useState<Record<string, Record<string, string>>>(() => {
    const seed: Record<string, Record<string, string>> = {};
    for (const tool of tools) {
      const row: Record<string, string> = {};
      for (const p of userParamsOf(tool)) {
        row[p.name] = initial[tool.id]?.[p.name] ?? p.default ?? '';
      }
      seed[tool.id] = row;
    }
    return seed;
  });

  /** 同名参数聚合（保持首次出现顺序） */
  const sharedFields: SharedField[] = (() => {
    const map = new Map<string, SharedField>();
    for (const tool of tools) {
      for (const p of userParamsOf(tool)) {
        const exist = map.get(p.name);
        if (exist) {
          exist.toolNames.push(tool.name);
          exist.required = exist.required || p.required;
        } else {
          map.set(p.name, { name: p.name, param: p, toolNames: [tool.name], required: p.required });
        }
      }
    }
    return [...map.values()];
  })();

  /** 切换模式时尽量保留已填内容 */
  const switchMode = (next: ParamMode) => {
    if (next === mode) return;
    setError('');
    if (next === 'perTool') {
      // 统一 → 分别：把统一值灌到每个工具
      const nextPer: Record<string, Record<string, string>> = {};
      for (const tool of tools) {
        const row: Record<string, string> = {};
        for (const p of userParamsOf(tool)) row[p.name] = shared[p.name] ?? '';
        nextPer[tool.id] = row;
      }
      setPerTool(nextPer);
    } else {
      // 分别 → 统一：每个参数名取第一个非空值
      const nextShared = { ...shared };
      for (const tool of tools) {
        for (const p of userParamsOf(tool)) {
          if (!nextShared[p.name]) {
            const v = perTool[tool.id]?.[p.name];
            if (v) nextShared[p.name] = v;
          }
        }
      }
      setShared(nextShared);
    }
    setMode(next);
  };

  const setSharedValue = (name: string, v: string) =>
    setShared((prev) => ({ ...prev, [name]: v }));

  const setPerToolValue = (toolId: string, name: string, v: string) =>
    setPerTool((prev) => ({ ...prev, [toolId]: { ...prev[toolId], [name]: v } }));

  /** 单个参数输入控件 */
  const renderInput = (p: ToolParam, value: string, onChange: (v: string) => void) => {
    if (p.type === 'boolean') {
      return (
        <input
          type="checkbox"
          checked={value === 'true'}
          onChange={(e) => onChange(e.target.checked ? 'true' : 'false')}
        />
      );
    }
    if (p.type === 'enum') {
      return (
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">—</option>
          {(p.options ?? []).map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      );
    }
    return (
      <input
        type={p.type === 'secret' ? 'password' : p.type === 'number' ? 'number' : 'text'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  };

  const submit = () => {
    const argsByTool: Record<string, Record<string, string>> = {};
    for (const tool of tools) {
      const args: Record<string, string> = {};
      for (const p of userParamsOf(tool)) {
        const v = mode === 'shared' ? shared[p.name] ?? '' : perTool[tool.id]?.[p.name] ?? '';
        if (p.required && !v.trim()) {
          setError(
            t('tools.paramRequiredError', { name: `${tool.name} · ${p.label || p.name}` }),
          );
          return;
        }
        args[p.name] = v;
      }
      argsByTool[tool.id] = args;
    }
    onSubmit(argsByTool, remember);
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
          <div className="import-tabs">
            <button
              className={mode === 'shared' ? 'active' : ''}
              onClick={() => switchMode('shared')}
            >
              {t('tools.batchParamModeShared')}
            </button>
            <button
              className={mode === 'perTool' ? 'active' : ''}
              onClick={() => switchMode('perTool')}
            >
              {t('tools.batchParamModePerTool')}
            </button>
          </div>
          <div className="field-hint">
            {mode === 'shared' ? t('tools.batchParamSharedHint') : t('tools.batchParamPerToolHint')}
          </div>

          {mode === 'shared'
            ? sharedFields.map((f) => (
                <div className="form-row" key={f.name}>
                  <label>
                    {f.param.label || f.name}
                    {f.required && <span className="required-star"> *</span>}
                  </label>
                  {f.param.description && <div className="field-hint">{f.param.description}</div>}
                  {renderInput(f.param, shared[f.name] ?? '', (v) => setSharedValue(f.name, v))}
                  {f.toolNames.length > 1 && (
                    <div className="field-hint">
                      {t('tools.batchParamSharedFor', { list: f.toolNames.join('、') })}
                    </div>
                  )}
                </div>
              ))
            : tools.map((tool) => (
                <div className="batch-exec-tool" key={tool.id}>
                  <div className="batch-exec-tool-name">{tool.name}</div>
                  {userParamsOf(tool).map((p) => (
                    <div className="form-row" key={`${tool.id}:${p.name}`}>
                      <label>
                        {p.label || p.name}
                        {p.required && <span className="required-star"> *</span>}
                      </label>
                      {p.description && <div className="field-hint">{p.description}</div>}
                      {renderInput(p, perTool[tool.id]?.[p.name] ?? '', (v) =>
                        setPerToolValue(tool.id, p.name, v),
                      )}
                    </div>
                  ))}
                </div>
              ))}

          {error && <div className="form-error">{error}</div>}
          <label className="remember-row">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            {t('tools.remember')}
          </label>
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
