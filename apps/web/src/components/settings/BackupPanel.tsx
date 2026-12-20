import { useCallback, useEffect, useState } from 'react';
import type { BackupKind, BackupSummary } from '@workbench/shared';
import { backupsApi } from '../../api/backups';
import { useI18n } from '../../i18n';
import { IconRefresh } from '../Icons';

const KIND_LABEL_KEY: Record<BackupKind, string> = {
  tool: 'settings.backup.kindTool',
  pipeline: 'settings.backup.kindPipeline',
  note: 'settings.backup.kindNote',
  notebook: 'settings.backup.kindNotebook',
  module: 'settings.backup.kindModule',
};

/**
 * 最近删除面板：读取服务端持久化备份（data/backups），支持一键恢复。
 * 删除操作统一由服务端先写备份再删除（UI / API / 技能删除均覆盖）。
 */
export function BackupPanel() {
  const { t } = useI18n();
  const [items, setItems] = useState<BackupSummary[]>([]);
  const [dir, setDir] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await backupsApi.list();
      setItems(res.items);
      setDir(res.displayDir ?? res.dir);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const restore = async (item: BackupSummary) => {
    const label = item.name || item.entityId;
    if (!window.confirm(t('settings.backup.restoreConfirm', { name: label }))) return;
    setBusy(item.file);
    setError('');
    setNotice('');
    try {
      await backupsApi.restore(item.file);
      setNotice(t('settings.backup.restored', { name: label }));
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="settings-section">
      <div className="agent-settings-head">
        <div>
          <span className="settings-label" style={{ marginBottom: 6 }}>
            {t('settings.backup.title')}
          </span>
          <div className="settings-hint">{t('settings.backup.hint')}</div>
        </div>
        <button className="btn secondary compact" onClick={() => void load()} disabled={loading}>
          <IconRefresh size={14} /> {t('settings.backup.refresh')}
        </button>
      </div>

      {dir && <div className="settings-hint">{t('settings.backup.dir', { dir })}</div>}
      {error && <div className="agent-notice danger">{error}</div>}
      {notice && <div className="agent-notice">{notice}</div>}

      {loading ? (
        <div className="settings-hint">{t('settings.backup.loading')}</div>
      ) : items.length === 0 ? (
        <div className="settings-hint">{t('settings.backup.empty')}</div>
      ) : (
        <div className="run-history-list" style={{ marginTop: 12 }}>
          {items.map((item) => (
            <div className="run-history-item" key={item.file}>
              <div className="run-history-row">
                <span className="run-history-time">{item.name || item.entityId}</span>
                <span className="run-history-meta">
                  {t(KIND_LABEL_KEY[item.kind])} · {new Date(item.deletedAt).toLocaleString()}
                </span>
                <button
                  className="btn secondary compact"
                  style={{ marginLeft: 'auto' }}
                  onClick={() => void restore(item)}
                  disabled={busy !== null}
                >
                  {busy === item.file ? t('settings.backup.restoring') : t('settings.backup.restore')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
