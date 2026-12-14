import { useEffect, useState } from 'react';
import type { Tool } from '@workbench/shared';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';
import { IconClose } from '../Icons';

interface DiffItem {
  key: string;
  current: string;
  system: string;
}

/** 已锁定工具：查看与当前系统默认的差异，逐项选择同步 */
export function RuntimeSyncModal({
  tool,
  onClose,
  onSynced,
}: {
  tool: Tool;
  onClose: () => void;
  onSynced: () => void;
}) {
  const { t } = useI18n();
  const [items, setItems] = useState<DiffItem[]>([]);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    void (async () => {
      try {
        const res = await api.post<{ items: DiffItem[] }>(`/api/tools/${tool.id}/runtime/diff`);
        const list = res.items ?? [];
        setItems(list);
        setPicked(Object.fromEntries(list.map((x) => [x.key, true])));
      } catch (e) {
        setMsg((e as Error).message);
      } finally {
        setLoading(false);
      }
    })();
  }, [tool.id]);

  const apply = async () => {
    const selections: {
      interpreter?: boolean;
      vmArgs?: boolean;
      classpath?: boolean;
      modulePath?: boolean;
      entry?: boolean;
      env?: Record<string, boolean>;
    } = { env: {} };
    for (const item of items) {
      if (!picked[item.key]) continue;
      if (item.key.startsWith('env.')) selections.env![item.key.slice(4)] = true;
      else selections[item.key as 'interpreter' | 'vmArgs' | 'classpath' | 'modulePath' | 'entry'] = true;
    }
    setSaving(true);
    setMsg('');
    try {
      await api.post(`/api/tools/${tool.id}/runtime/sync`, { selections });
      onSynced();
      onClose();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{t('tools.syncTitle')} · {tool.name}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}><IconClose size={18} /></button>
        </div>
        <div className="form">
          <div className="field-hint">{t('tools.syncHint')}</div>
          {loading ? (
            <div>{t('common.loading')}</div>
          ) : items.length === 0 ? (
            <div className="callout info">{t('tools.syncNoDiff')}</div>
          ) : (
            <div className="diff-table">
              <div className="diff-head">
                <span />
                <span>{t('tools.syncField')}</span>
                <span>{t('tools.syncCurrent')}</span>
                <span>{t('tools.syncSystem')}</span>
              </div>
              {items.map((item) => (
                <div className="diff-row" key={item.key}>
                  <input
                    type="checkbox"
                    checked={Boolean(picked[item.key])}
                    onChange={(e) => setPicked({ ...picked, [item.key]: e.target.checked })}
                  />
                  <span className="diff-key">{item.key}</span>
                  <span className="diff-value">{item.current || '—'}</span>
                  <span className="diff-value">{item.system || '—'}</span>
                </div>
              ))}
            </div>
          )}
          {msg && <div className="form-error">{msg}</div>}
        </div>
        <div className="modal-footer">
          <button className="btn secondary" onClick={onClose}>{t('common.close')}</button>
          <button className="btn" onClick={() => void apply()} disabled={saving || items.length === 0}>
            {saving ? t('common.saving') : t('tools.syncApply')}
          </button>
        </div>
      </div>
    </div>
  );
}
