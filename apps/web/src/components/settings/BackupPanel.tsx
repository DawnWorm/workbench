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
 * 最近删除面板：读取服务端持久化备份（data/backups），支持一键恢复与勾选后永久删除。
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
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await backupsApi.list();
      setItems(res.items);
      setSelected(new Set());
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

  const allSelected = items.length > 0 && items.every((item) => selected.has(item.file));
  const interactionLocked = deleting || busy !== null;

  const toggle = (file: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(file)) next.delete(file);
      else next.add(file);
      return next;
    });
  };

  const toggleAll = () => {
    setSelected(allSelected ? new Set() : new Set(items.map((item) => item.file)));
  };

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

  const deleteSelected = async () => {
    if (selected.size === 0 || interactionLocked) return;
    const files = [...selected];
    if (!window.confirm(t('settings.backup.deleteConfirm', { count: files.length }))) return;
    setDeleting(true);
    setError('');
    setNotice('');
    try {
      const res = await backupsApi.batchDelete(files);
      setNotice(t('settings.backup.deleted', { count: res.deleted }));
      // 刷新列表成功时 load() 会清空勾选；失败则保留勾选便于重试
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDeleting(false);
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
        <>
          <div className="run-history-item" style={{ marginTop: 12 }}>
            <div className="run-history-row">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleAll}
                  disabled={interactionLocked}
                />
                {t('settings.backup.selectAll')}
              </label>
              <span className="run-history-meta">
                {t('settings.backup.selectedCount', { count: selected.size })}
              </span>
              <button
                className="btn danger compact"
                style={{ marginLeft: 'auto' }}
                onClick={() => void deleteSelected()}
                disabled={selected.size === 0 || interactionLocked}
              >
                {deleting ? t('settings.backup.deleting') : t('settings.backup.deleteSelected')}
              </button>
            </div>
          </div>
          <div className="run-history-list" style={{ marginTop: 12 }}>
            {items.map((item) => (
              <div className="run-history-item" key={item.file}>
                <div className="run-history-row">
                  <input
                    type="checkbox"
                    checked={selected.has(item.file)}
                    onChange={() => toggle(item.file)}
                    disabled={interactionLocked}
                    aria-label={item.name || item.entityId}
                  />
                  <span className="run-history-time">{item.name || item.entityId}</span>
                  <span className="run-history-meta">
                    {t(KIND_LABEL_KEY[item.kind])} · {new Date(item.deletedAt).toLocaleString()}
                  </span>
                  <button
                    className="btn secondary compact"
                    style={{ marginLeft: 'auto' }}
                    onClick={() => void restore(item)}
                    disabled={interactionLocked}
                  >
                    {busy === item.file ? t('settings.backup.restoring') : t('settings.backup.restore')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
