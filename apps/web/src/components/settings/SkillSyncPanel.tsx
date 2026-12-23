import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentId, Settings, SkillSyncResult, SkillSyncSettings } from '@workbench/shared';
import { skillsApi } from '../../api/skills';
import { useI18n } from '../../i18n';
import { IconClose } from '../Icons';

/**
 * 技能同步面板：层级选择 + 自动同步开关 + 立即同步 + 结果 / 冲突处理。
 * 同步失败只提示，不影响「设为当前智能体」。
 */
export function SkillSyncPanel({
  settings,
  activeAgentId,
  fallbackAgentId,
  onSaved,
  autoSync,
}: {
  settings: Settings;
  /** 显式生效的智能体 */
  activeAgentId?: AgentId | null;
  /** 未显式选择时的回退（第一个可用智能体） */
  fallbackAgentId?: AgentId;
  onSaved: (next: Settings) => void;
  /** setActive 后自动触发同步：token 变化即触发一次 */
  autoSync?: { agentId: AgentId; token: number } | null;
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<SkillSyncResult | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState('');
  const [conflictOpen, setConflictOpen] = useState(false);
  const handledToken = useRef<number | null>(null);

  const skillSync: SkillSyncSettings = settings.skillSync ?? { scope: 'project', autoOnActivate: true };
  const agentId = activeAgentId ?? fallbackAgentId;

  const save = async (patch: Partial<SkillSyncSettings>): Promise<void> => {
    setError('');
    try {
      const next = await skillsApi.saveSettings({ ...skillSync, ...patch });
      onSaved(next);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const runSync = useCallback(
    async (
      target: AgentId,
      options?: { overwrite?: string[]; saveAs?: Record<string, string> },
    ): Promise<SkillSyncResult | null> => {
      setSyncing(true);
      setError('');
      try {
        const res = await skillsApi.sync({
          agentId: target,
          scope: skillSync.scope,
          overwrite: options?.overwrite,
          saveAs: options?.saveAs,
        });
        setResult(res);
        if (res.conflicts.length > 0) setConflictOpen(true);
        return res;
      } catch (e) {
        setError((e as Error).message);
        return null;
      } finally {
        setSyncing(false);
      }
    },
    [skillSync.scope],
  );

  useEffect(() => {
    if (!autoSync || handledToken.current === autoSync.token) return;
    handledToken.current = autoSync.token;
    void runSync(autoSync.agentId);
  }, [autoSync, runSync]);

  const unsupportedMessage = result?.items.find((i) => i.action === 'unsupported')?.message;

  return (
    <>
      <div className="settings-section">
        <div className="agent-settings-head">
          <div>
            <span className="settings-label" style={{ marginBottom: 6 }}>
              {t('settings.skillSync.title')}
            </span>
            <div className="settings-hint">{t('settings.skillSync.hint')}</div>
          </div>
          <button
            className="btn secondary compact"
            onClick={() => agentId && void runSync(agentId)}
            disabled={syncing || !agentId}
            title={!agentId ? t('settings.skillSync.noAgent') : undefined}
          >
            {syncing ? t('settings.skillSync.syncing') : t('settings.skillSync.syncNow')}
          </button>
        </div>

        {error && <div className="agent-notice danger">{error}</div>}
        {!agentId && <div className="settings-hint">{t('settings.skillSync.noAgent')}</div>}

        <label className="agent-field-block">
          <span>{t('settings.skillSync.scope')}</span>
          <select
            className="agent-select"
            value={skillSync.scope}
            onChange={(e) => void save({ scope: e.target.value as SkillSyncSettings['scope'] })}
          >
            <option value="project">{t('settings.skillSync.scopeProject')}</option>
            <option value="user">{t('settings.skillSync.scopeUser')}</option>
            <option value="both">{t('settings.skillSync.scopeBoth')}</option>
          </select>
          <span className="settings-hint">{t('settings.skillSync.scopeHint')}</span>
        </label>

        <label className="agent-field-block">
          <span>{t('settings.skillSync.autoOnActivate')}</span>
          <input
            type="checkbox"
            checked={skillSync.autoOnActivate}
            onChange={(e) => void save({ autoOnActivate: e.target.checked })}
          />
        </label>

        {result && (
          <div>
            <div className="settings-hint">
              {t('settings.skillSync.resultSynced', { count: result.synced })}
              {result.skipped > 0 ? ` · ${t('settings.skillSync.resultSkipped', { count: result.skipped })}` : ''}
            </div>
            {result.targetDirs.length > 0 && (
              <div className="settings-hint">
                {t('settings.skillSync.syncedTo', { dirs: result.targetDirs.join('、') })}
              </div>
            )}
            {result.shared.length > 0 && (
              <div className="settings-hint">
                {t('settings.skillSync.sharedTitle')}：
                {result.shared
                  .map((s) => {
                    const label =
                      s.action === 'created'
                        ? t('settings.skillSync.sharedCreated')
                        : s.action === 'updated'
                          ? t('settings.skillSync.sharedUpdated')
                          : t('settings.skillSync.sharedSkipped');
                    return s.message ? `${label}（${s.message}）` : label;
                  })
                  .join('；')}
              </div>
            )}
            {unsupportedMessage && <div className="settings-hint">{unsupportedMessage}</div>}
            {result.errors.length > 0 && (
              <div className="agent-notice danger">
                {t('settings.skillSync.errorsTitle')}：
                {result.errors.map((e) => `${e.name}: ${e.message}`).join('；')}
              </div>
            )}
          </div>
        )}
      </div>

      {conflictOpen && result && result.conflicts.length > 0 && (
        <div className="modal-overlay">
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{t('settings.skillSync.conflictTitle')}</h3>
              <button className="icon-btn" onClick={() => setConflictOpen(false)} title={t('common.close')}>
                <IconClose size={18} />
              </button>
            </div>
            <div className="settings-hint">{t('settings.skillSync.conflictHint')}</div>
            <div className="run-history-list">
              {result.conflicts.map((conflict) => (
                <div className="run-history-item" key={conflict.name}>
                  <div className="run-history-row">
                    <span className="run-history-time">{conflict.name}</span>
                    <span className="run-history-meta">
                      {t('settings.skillSync.conflictVersions', {
                        source: conflict.sourceVersion,
                        target: conflict.targetVersion,
                      })}
                    </span>
                  </div>
                  <div className="run-history-detail">
                    <div className="settings-hint">{conflict.targetPath}</div>
                    <div className="entity-preview-actions">
                      <button
                        className="btn secondary compact"
                        disabled={syncing || !agentId}
                        onClick={() => agentId && void runSync(agentId, { overwrite: [conflict.name] })}
                      >
                        {t('settings.skillSync.overwrite')}
                      </button>
                      <button
                        className="btn secondary compact"
                        disabled={syncing || !agentId}
                        onClick={() =>
                          agentId &&
                          void runSync(agentId, {
                            saveAs: { [conflict.name]: `${conflict.name}-${conflict.sourceVersion}` },
                          })
                        }
                      >
                        {t('settings.skillSync.saveAs')}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="modal-footer">
              <button className="btn secondary" onClick={() => setConflictOpen(false)}>
                {t('settings.skillSync.keep')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
