import { useEffect, useState } from 'react';
import type { SearchCapabilities, SearchSettings, SearchTypeGroup, Settings } from '@workbench/shared';
import { tombstoneRatio } from '@workbench/shared';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';
import { useIndexStatus } from '../../hooks/useIndexStatus';
import { PathPickerInput } from '../PathPickerInput';

const TYPE_GROUPS: SearchTypeGroup[] = ['text', 'code', 'pdf', 'office', 'image'];
const MB = 1024 * 1024;

interface PrescanInfo {
  totalFiles: number;
  totalBytes: number;
  byKind: Record<string, number>;
  truncated: boolean;
  estimatedBytes: { min: number; max: number };
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < MB) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * MB) return `${(bytes / MB).toFixed(1)} MB`;
  return `${(bytes / (1024 * MB)).toFixed(2)} GB`;
}

function formatTime(ms?: number): string {
  return ms ? new Date(ms).toLocaleString() : '—';
}

/** 设置页「查找与索引」：默认目录 / 内容检索开关 / 类型组 / 上限 / 索引状态与操作（S6） */
export function SearchSettingsTab() {
  const { t } = useI18n();
  const [search, setSearch] = useState<SearchSettings | null>(null);
  const { status, refresh: loadStatus } = useIndexStatus();
  const [dirDraft, setDirDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');
  const [prescanInfo, setPrescanInfo] = useState<PrescanInfo | null>(null);
  const [capabilities, setCapabilities] = useState<SearchCapabilities | null>(null);

  const loadCapabilities = async (force = false) => {
    try {
      const info = await api.get<SearchCapabilities>(`/api/search/capabilities${force ? '?force=1' : ''}`);
      setCapabilities(info);
    } catch {
      /* 能力检测失败不影响设置页其他功能 */
    }
  };

  useEffect(() => {
    (async () => {
      try {
        const settings = await api.get<Settings>('/api/settings');
        if (settings.search) setSearch(settings.search);
      } catch (e) {
        setMsg((e as Error).message);
      }
    })();
    void loadCapabilities();
  }, []);

  if (!search) return <div className="field-hint">{t('common.loading')}</div>;

  const patch = (next: Partial<SearchSettings>) => setSearch((cur) => (cur ? { ...cur, ...next } : cur));
  const patchIndex = (next: Partial<SearchSettings['index']>) =>
    setSearch((cur) => (cur ? { ...cur, index: { ...cur.index, ...next } } : cur));

  const addDir = () => {
    const dir = dirDraft.trim();
    if (!dir) return;
    if (search.defaultDirs.includes(dir)) {
      setMsg(t('settings.search.dirDuplicate'));
      return;
    }
    patch({ defaultDirs: [...search.defaultDirs, dir] });
    setDirDraft('');
    setMsg('');
  };

  const removeDir = (dir: string) => patch({ defaultDirs: search.defaultDirs.filter((d) => d !== dir) });

  const toggleType = (group: SearchTypeGroup) => {
    if (group === 'image' && !search.index.ocr) return;
    const has = search.index.typeGroups.includes(group);
    if (has && search.index.typeGroups.length === 1) {
      setMsg(t('settings.search.typeRequired'));
      return;
    }
    patchIndex({
      typeGroups: has
        ? search.index.typeGroups.filter((g) => g !== group)
        : TYPE_GROUPS.filter((g) => g === group || search.index.typeGroups.includes(g)),
    });
    setMsg('');
  };

  const toggleOcr = () => {
    const next = !search.index.ocr;
    patchIndex({
      ocr: next,
      // 与 image 类型组联动：关 OCR 时同步移除 image
      typeGroups: next ? search.index.typeGroups : search.index.typeGroups.filter((g) => g !== 'image'),
    });
  };

  const save = async () => {
    setSaving(true);
    setMsg('');
    try {
      await api.put('/api/settings', { search });
      await loadStatus();
      setMsg(t('settings.search.saved'));
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const stateLabel = status ? t(`settings.search.state.${status.state}`) : '—';

  const runIndexAction = async (action: string) => {
    setBusy(action);
    setMsg('');
    try {
      await api.post(`/api/search/index/${action}`);
      await loadStatus();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const startPrescan = async () => {
    setBusy('prescan');
    setMsg('');
    try {
      const info = await api.post<PrescanInfo>('/api/search/index/prescan');
      if (info.totalFiles === 0) setMsg(t('settings.search.prescanEmpty'));
      else setPrescanInfo(info);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const confirmBuild = async () => {
    setPrescanInfo(null);
    await runIndexAction('build');
  };

  const clearIndex = async () => {
    if (!confirm(t('settings.search.clearConfirm'))) return;
    await runIndexAction('clear');
  };

  /** Windows：保存手动关联的 Everything 路径并强制重新检测 */
  const checkEverything = async () => {
    setBusy('everything');
    setMsg('');
    try {
      await api.put('/api/settings', { search });
      await loadCapabilities(true);
      setMsg(t('settings.search.saved'));
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const state = status?.state ?? 'not_built';
  const building = state === 'building' || state === 'rebuilding';
  const hasIndex = Boolean(status && (status.filesIndexed > 0 || status.sizeBytes > 0));
  const canRebuild = state === 'ready' || state === 'stale' || (state === 'failed' && hasIndex);
  const ratio = status ? tombstoneRatio(status) : null;
  const progress = status?.progress;
  const percent = progress && progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;
  // OCR 进度（D19）：done / (done + pending)，运行中随状态推送刷新
  const ocr = status?.ocr;
  const ocrTotal = ocr ? ocr.done + ocr.pending : 0;
  const ocrPercent = ocr && ocrTotal > 0 ? Math.min(100, Math.round((ocr.done / ocrTotal) * 100)) : 0;

  return (
    <div className="search-settings">
      <div className="settings-section">
        <div className="settings-head-row">
          <div>
            <span className="settings-label">{t('settings.search.dirsTitle')}</span>
            <div className="field-hint">{t('settings.search.dirsHint')}</div>
          </div>
        </div>
        <div className="search-dir-add">
          <PathPickerInput
            value={dirDraft}
            onChange={setDirDraft}
            kinds={['folder']}
            placeholder={t('settings.search.dirPlaceholder')}
          />
          <button type="button" className="btn secondary small" onClick={addDir} disabled={!dirDraft.trim()}>
            {t('common.add')}
          </button>
        </div>
        {search.defaultDirs.length === 0 ? (
          <div className="field-hint">{t('settings.search.dirsEmpty')}</div>
        ) : (
          <ul className="search-dir-list">
            {search.defaultDirs.map((dir) => (
              <li key={dir}>
                <span className="search-dir-path" title={dir}>
                  {dir}
                </span>
                <button type="button" className="link-btn" onClick={() => removeDir(dir)}>
                  {t('common.remove')}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="field-hint danger-hint">{t('settings.search.privacyHint')}</div>
      </div>

      <div className="settings-section">
        <div className="settings-block-head">
          <span className="settings-label">{t('settings.search.switchesTitle')}</span>
          <div className="field-hint">{t('settings.search.switchesHint')}</div>
        </div>
        <div className="switch-row">
          <div className="switch-row-text">
            <div className="switch-row-title">{t('settings.search.contentTitle')}</div>
            <div className="switch-row-desc">{t('settings.search.contentDesc')}</div>
          </div>
          <button
            type="button"
            className={`switch ${search.contentEnabled ? 'on' : ''}`}
            role="switch"
            aria-checked={search.contentEnabled}
            aria-label={t('settings.search.contentTitle')}
            onClick={() => patch({ contentEnabled: !search.contentEnabled })}
          >
            <span className="switch-dot" />
          </button>
        </div>
        <div className="switch-row">
          <div className="switch-row-text">
            <div className="switch-row-title">{t('settings.search.autoRefreshTitle')}</div>
            <div className="switch-row-desc">{t('settings.search.autoRefreshDesc')}</div>
          </div>
          <button
            type="button"
            className={`switch ${search.autoRefresh ? 'on' : ''}`}
            role="switch"
            aria-checked={search.autoRefresh}
            aria-label={t('settings.search.autoRefreshTitle')}
            onClick={() => patch({ autoRefresh: !search.autoRefresh })}
          >
            <span className="switch-dot" />
          </button>
        </div>
      </div>

      <div className="settings-section">
        <span className="settings-label">{t('settings.search.typesTitle')}</span>
        <div className="field-hint">{t('settings.search.typesHint')}</div>
        <div className="search-type-grid">
          {TYPE_GROUPS.map((group) => {
            const locked = group === 'image' && !search.index.ocr;
            const checked = search.index.typeGroups.includes(group);
            return (
              <label key={group} className={`search-type-item ${checked ? 'checked' : ''} ${locked ? 'locked' : ''}`}>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={locked}
                  onChange={() => toggleType(group)}
                />
                <span>{t(`settings.search.type.${group}`)}</span>
              </label>
            );
          })}
        </div>
        <div className="switch-row search-ocr-row">
          <div className="switch-row-text">
            <div className="switch-row-title">{t('settings.search.ocrTitle')}</div>
            <div className="switch-row-desc">{t('settings.search.ocrDesc')}</div>
          </div>
          <button
            type="button"
            className={`switch ${search.index.ocr ? 'on' : ''}`}
            role="switch"
            aria-checked={search.index.ocr}
            aria-label={t('settings.search.ocrTitle')}
            onClick={toggleOcr}
          >
            <span className="switch-dot" />
          </button>
        </div>
        <div className="field-hint">{t('settings.search.ocrPending')}</div>
      </div>

      <div className="settings-section">
        <span className="settings-label">{t('settings.search.limitsTitle')}</span>
        <div className="field-hint">{t('settings.search.limitsHint')}</div>
        <div className="search-limit-grid">
          <label>
            <span>{t('settings.search.maxTextLabel')}</span>
            <input
              type="number"
              min={1}
              max={20}
              value={Math.round(search.index.maxTextBytes / MB)}
              onChange={(e) => patchIndex({ maxTextBytes: Math.max(1, Number(e.target.value) || 1) * MB })}
            />
          </label>
          <label>
            <span>{t('settings.search.maxDocLabel')}</span>
            <input
              type="number"
              min={1}
              max={500}
              value={Math.round(search.index.maxDocBytes / MB)}
              onChange={(e) => patchIndex({ maxDocBytes: Math.max(1, Number(e.target.value) || 1) * MB })}
            />
          </label>
          <label>
            <span>{t('settings.search.ocrPagesLabel')}</span>
            <input
              type="number"
              min={1}
              max={200}
              value={search.index.ocrMaxPages}
              onChange={(e) => patchIndex({ ocrMaxPages: Math.max(1, Number(e.target.value) || 1) })}
            />
          </label>
          <label>
            <span>{t('settings.search.maxFilesLabel')}</span>
            <input
              type="number"
              min={1000}
              max={1000000}
              step={1000}
              value={search.index.maxFiles}
              onChange={(e) => patchIndex({ maxFiles: Math.max(1000, Number(e.target.value) || 1000) })}
            />
          </label>
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-head-row">
          <div>
            <span className="settings-label">{t('settings.search.capabilityTitle')}</span>
            <div className="field-hint">{t('settings.search.capabilityHint')}</div>
          </div>
          <button type="button" className="btn secondary small" onClick={() => void loadCapabilities(true)}>
            {t('settings.search.recheck')}
          </button>
        </div>
        {capabilities && (
          <>
            <div className="search-capability-grid">
              <div className={`search-capability-card ${capabilities.pdf.available ? 'ok' : 'warn'}`}>
                <div className="search-capability-card-head">
                  <span className="search-capability-dot" />
                  <span>{t('settings.search.capabilityPdf')}</span>
                </div>
                <strong>{capabilities.pdf.available ? t('settings.search.available') : t('settings.search.unavailable')}</strong>
                {!capabilities.pdf.available && capabilities.pdf.reason && (
                  <span className="field-hint">{capabilities.pdf.reason}</span>
                )}
              </div>
              <div className={`search-capability-card ${capabilities.nativeName.available ? 'ok' : 'warn'}`}>
                <div className="search-capability-card-head">
                  <span className="search-capability-dot" />
                  <span>{t('settings.search.capabilityNative')}</span>
                </div>
                <strong>
                  {capabilities.nativeName.available
                    ? capabilities.nativeName.backend ?? t('settings.search.available')
                    : t('settings.search.unavailable')}
                </strong>
                {!capabilities.nativeName.available && capabilities.nativeName.reason && (
                  <span className="field-hint">{capabilities.nativeName.reason}</span>
                )}
                {!capabilities.nativeName.available && capabilities.nativeName.guideNoteId && (
                  <a href={`/notes?focus=${capabilities.nativeName.guideNoteId}`}>{t('settings.search.viewGuide')}</a>
                )}
              </div>
              <div className={`search-capability-card ${capabilities.ocr.available ? 'ok' : 'warn'}`}>
                <div className="search-capability-card-head">
                  <span className="search-capability-dot" />
                  <span>{t('settings.search.capabilityOcr')}</span>
                </div>
                <strong>
                  {capabilities.ocr.available ? t('settings.search.available') : t('settings.search.unavailable')}
                </strong>
                {capabilities.ocr.reason && <span className="field-hint">{capabilities.ocr.reason}</span>}
              </div>
            </div>
            {capabilities.ocr.checks.length > 0 && (
              <div className="search-capability-checks">
                {capabilities.ocr.checks.map((check) => (
                  <div key={check.key} className="search-capability-check">
                    <span className={check.ok ? 'ok' : 'warn'}>{check.ok ? '✓' : '✕'}</span>
                    <span>{check.detail ?? check.key}</span>
                    {!check.ok && check.guideNoteId && (
                      <a href={`/notes?focus=${check.guideNoteId}`}>{t('settings.search.viewGuide')}</a>
                    )}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
        {capabilities?.platform === 'win' && (
          <div className="search-everything">
            <div className="settings-label">{t('settings.search.everythingTitle')}</div>
            <div className="field-hint">{t('settings.search.everythingHint')}</div>
            <PathPickerInput
              value={search.everythingPath ?? ''}
              onChange={(v) => patch({ everythingPath: v })}
              kinds={['file']}
              placeholder={t('settings.search.everythingPathPlaceholder')}
            />
            <div className="search-index-actions">
              <button
                type="button"
                className="btn secondary small"
                onClick={() => void checkEverything()}
                disabled={busy === 'everything'}
              >
                {t('settings.search.everythingCheck')}
              </button>
              <span className={`field-hint ${capabilities.nativeName.available ? 'ok' : ''}`}>
                {capabilities.nativeName.available
                  ? capabilities.nativeName.backend ?? t('settings.search.available')
                  : t('settings.search.unavailable')}
              </span>
              {!capabilities.nativeName.available && capabilities.nativeName.guideNoteId && (
                <a href={`/notes?focus=${capabilities.nativeName.guideNoteId}`}>{t('settings.search.viewGuide')}</a>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="settings-section">
        <div className="settings-head-row">
          <div>
            <span className="settings-label">{t('settings.search.statusTitle')}</span>
            <div className="field-hint">{t('settings.search.statusHint')}</div>
          </div>
          <button type="button" className="btn secondary small" onClick={() => void loadStatus()}>
            {t('common.retry')}
          </button>
        </div>
        <div className="search-status-hero">
          <span className={`search-status-pill state-${state}`}>{stateLabel}</span>
        </div>
        <div className="search-status-grid">
          <div>
            <span>{t('settings.search.statusFiles')}</span>
            <strong>{status?.filesIndexed ?? 0}</strong>
          </div>
          <div>
            <span>{t('settings.search.statusSize')}</span>
            <strong>{formatBytes(status?.sizeBytes ?? 0)}</strong>
          </div>
          <div>
            <span>{t('settings.search.statusFingerprint')}</span>
            <strong title={status?.manifestFingerprint ?? ''}>
              {status?.manifestFingerprint ? status.manifestFingerprint.slice(0, 12) : t('settings.search.statusNone')}
            </strong>
          </div>
          <div>
            <span>{t('settings.search.statusBuiltAt')}</span>
            <strong>{formatTime(status?.builtAt)}</strong>
          </div>
          <div>
            <span>{t('settings.search.statusScanAt')}</span>
            <strong>{formatTime(status?.lastScanAt)}</strong>
          </div>
        </div>

        {(building || state === 'paused') && progress && (
          <div className="search-progress">
            <div className="search-progress-bar">
              <span style={{ width: `${percent}%` }} />
            </div>
            <div className="field-hint">
              {t(`settings.search.phase.${progress.phase}`)} {progress.done}/{progress.total}
            </div>
          </div>
        )}

        {status?.error && <div className="callout danger">{status.error}</div>}
        {status && (status.ocr.pending > 0 || status.ocr.done > 0 || status.ocr.reason) && (
          <div className="search-progress">
            <div className="search-progress-bar">
              <span style={{ width: `${ocrPercent}%` }} />
            </div>
            <div className="field-hint">
              {t('settings.search.ocrStatus', { done: status.ocr.done, pending: status.ocr.pending })}
              {status.ocr.reason ? ` · ${status.ocr.reason}` : ''}
            </div>
          </div>
        )}
        {ratio !== null && ratio > 1.5 && (
          <div className="callout warning">
            {t('settings.search.sizeWarning', { ratio: ratio.toFixed(2) })}
          </div>
        )}

        <div className="search-index-actions">
          {building ? (
            <>
              <button
                type="button"
                className="btn secondary"
                onClick={() => void runIndexAction('pause')}
                disabled={busy !== ''}
              >
                {t('settings.search.pause')}
              </button>
              <button
                type="button"
                className="btn secondary"
                onClick={() => void runIndexAction('cancel')}
                disabled={busy !== ''}
              >
                {t('settings.search.cancelBuild')}
              </button>
            </>
          ) : state === 'paused' ? (
            <>
              <button
                type="button"
                className="btn"
                onClick={() => void runIndexAction('resume')}
                disabled={busy !== ''}
              >
                {t('settings.search.resume')}
              </button>
              <button
                type="button"
                className="btn secondary"
                onClick={() => void runIndexAction('cancel')}
                disabled={busy !== ''}
              >
                {t('settings.search.cancelBuild')}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn"
              onClick={() => void startPrescan()}
              disabled={busy !== '' || !search.contentEnabled}
            >
              {canRebuild ? t('settings.search.rebuild') : t('settings.search.build')}
            </button>
          )}
          {state === 'ready' && (
            <button
              type="button"
              className="btn secondary"
              onClick={() => void runIndexAction('refresh')}
              disabled={busy !== ''}
            >
              {t('settings.search.refresh')}
            </button>
          )}
          {hasIndex && search.index.ocr && status?.ocr.available && (
            <button
              type="button"
              className="btn secondary"
              onClick={() => void runIndexAction('ocr')}
              disabled={busy !== '' || Boolean(status?.ocr.running)}
            >
              {status?.ocr.running ? t('settings.search.ocrRunning') : t('settings.search.ocrStart')}
            </button>
          )}
          {status?.ocr.running && (
            <button
              type="button"
              className="btn secondary"
              onClick={() => void runIndexAction('ocr/cancel')}
              disabled={busy !== ''}
            >
              {t('settings.search.ocrStop')}
            </button>
          )}
          {hasIndex && !building && (
            <button
              type="button"
              className="btn danger"
              onClick={() => void clearIndex()}
              disabled={busy !== ''}
            >
              {t('settings.search.clear')}
            </button>
          )}
        </div>
      </div>

      {prescanInfo && (
        <div className="modal-overlay" onClick={() => setPrescanInfo(null)}>
          <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{t('settings.search.prescanTitle')}</h3>
            </div>
            <div className="form">
              <div>
                {t('settings.search.prescanSummary', {
                  files: prescanInfo.totalFiles,
                  min: formatBytes(prescanInfo.estimatedBytes.min),
                  max: formatBytes(prescanInfo.estimatedBytes.max),
                })}
              </div>
              {prescanInfo.truncated && (
                <div className="callout warning">{t('settings.search.prescanTruncated')}</div>
              )}
              <div className="field-hint">
                {Object.entries(prescanInfo.byKind)
                  .map(([kind, count]) => `${t(`settings.search.type.${kind}`)} ${count}`)
                  .join(' · ')}
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn secondary" onClick={() => setPrescanInfo(null)}>
                {t('common.cancel')}
              </button>
              <button className="btn" onClick={() => void confirmBuild()} disabled={busy === 'build'}>
                {t('settings.search.build')}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="settings-actions settings-actions-footer">
        {msg && <span className="field-hint">{msg}</span>}
        <button type="button" className="btn" onClick={() => void save()} disabled={saving}>
          {saving ? t('common.saving') : t('common.save')}
        </button>
      </div>
    </div>
  );
}
