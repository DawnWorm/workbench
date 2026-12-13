import { useI18n } from '../../i18n';
import { IconPlus, IconTrash } from '../Icons';

/** key-value 环境变量编辑器 */
export function EnvEditor({
  value,
  onChange,
}: {
  value: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
}) {
  const { t } = useI18n();
  const entries = Object.entries(value ?? {});
  return (
    <div className="env-editor">
      {entries.map(([k, v], i) => (
        <div className="env-row" key={`${k}-${i}`}>
          <input
            value={k}
            placeholder={t('settings.runtime.key')}
            onChange={(e) => {
              const next = [...entries];
              next[i] = [e.target.value, v];
              onChange(Object.fromEntries(next));
            }}
          />
          <input
            value={v}
            placeholder={t('settings.runtime.value')}
            onChange={(e) => {
              const next = [...entries];
              next[i] = [k, e.target.value];
              onChange(Object.fromEntries(next));
            }}
          />
          <button
            type="button"
            className="row-remove"
            title={t('common.remove')}
            onClick={() => onChange(Object.fromEntries(entries.filter((_, j) => j !== i)))}
          >
            <IconTrash size={14} />
          </button>
        </div>
      ))}
      <button type="button" className="btn secondary small" onClick={() => onChange({ ...value, '': '' })}>
        <IconPlus size={14} /> {t('settings.runtime.addEnv')}
      </button>
    </div>
  );
}

/** 单个折叠项：标题常显，展开后才出现内容 */
export function CollapsibleField({
  label,
  preview,
  children,
}: {
  label: string;
  preview?: string;
  children: React.ReactNode;
}) {
  return (
    <details className="runtime-field">
      <summary>
        <span className="runtime-field-label">{label}</span>
        {preview ? <span className="runtime-field-value">{preview}</span> : null}
      </summary>
      <div className="runtime-field-body">{children}</div>
    </details>
  );
}
