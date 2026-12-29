import { useEffect, useState } from 'react';
import type { ResolvedRuntime } from '@workbench/shared';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';

/** 工具设置里的「最终生效预览」：标出快照与系统默认的差异来源 */
export function RuntimePreview({ toolId }: { toolId: string }) {
  const { t } = useI18n();
  const [data, setData] = useState<{
    locked: boolean;
    current: ResolvedRuntime;
    system: ResolvedRuntime;
  } | null>(null);
  const [msg, setMsg] = useState('');

  const load = () => {
    void (async () => {
      try {
        setData(await api.post(`/api/tools/${toolId}/runtime/preview`));
      } catch (e) {
        setMsg((e as Error).message);
      }
    })();
  };

  useEffect(load, [toolId]);

  if (!data) return <div className="field-hint">{msg || t('common.loading')}</div>;

  const rows: [string, string][] = [
    ['kind', data.current.kind],
    ['interpreter', data.current.interpreter],
    ['entry', data.current.entry],
    ['vmArgs', data.current.vmArgs.join(' ') || '—'],
    ['classpath', data.current.classpath.join(' ') || '—'],
    ['modulePath', data.current.modulePath.join(' ') || '—'],
    ['env', Object.entries(data.current.env).map(([k, v]) => `${k}=${v}`).join(' ') || '—'],
  ];

  return (
    <div className="runtime-preview">
      <div className="runtime-preview-head">
        <span className="form-section-title">{t('tools.previewTitle')}</span>
        <span className="flag flag-lock">{data.locked ? t('tools.lockBadge') : t('tools.paramUser')}</span>
        <button type="button" className="btn secondary small" onClick={load}>{t('common.retry')}</button>
      </div>
      <div className="preview-table">
        {rows.map(([k, v]) => (
          <div className="preview-row" key={k}>
            <span className="preview-key">{k}</span>
            <span className="preview-value">{v}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
