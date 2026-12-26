import { useEffect, useState } from 'react';
import type { RuntimeKind, RuntimeSettings, Settings, Tool } from '@workbench/shared';
import { api } from '../../api/client';
import { clearHomePathCache } from '../../hooks/useHomePath';
import { useI18n } from '../../i18n';
import { CollapsibleField, EnvEditor } from '../runtime/fields';

const LANGS: Exclude<RuntimeKind, 'shell'>[] = ['python', 'node', 'java'];

type Detected = NonNullable<RuntimeSettings['detected']>[RuntimeKind];

/**
 * 运行环境设置：解释器永远用本机自动探测结果，这里只展示状态与配置默认环境变量。
 * 工具侧不需要再做任何环境选择。
 */
export function RuntimeSettingsTab() {
  const { t } = useI18n();
  const [env, setEnv] = useState<RuntimeSettings>({});
  const [detected, setDetected] = useState<RuntimeSettings['detected']>({});
  const [lockedTools, setLockedTools] = useState<string[]>([]);
  const [unlockedCount, setUnlockedCount] = useState(0);
  const [saving, setSaving] = useState(false);
  const [detecting, setDetecting] = useState<RuntimeKind | null>(null);
  const [msg, setMsg] = useState('');
  // 本机 Home 目录（必填）：检测带出或手动编辑
  const [homePath, setHomePath] = useState('');
  const [homeSource, setHomeSource] = useState<'detected' | 'custom'>('detected');
  const [homeCheckedAt, setHomeCheckedAt] = useState<number | undefined>();
  const [detectingHome, setDetectingHome] = useState(false);

  const detect = async (kind: RuntimeKind): Promise<void> => {
    setDetecting(kind);
    try {
      const res = await api.post<{ detected?: Detected }>('/api/runtime/detect', { kind });
      setDetected((d) => ({
        ...(d ?? {}),
        [kind]: res.detected
          ? { ...res.detected, checkedAt: res.detected.checkedAt ?? Date.now() }
          : undefined,
      }));
    } catch {
      setDetected((d) => ({ ...(d ?? {}), [kind]: undefined }));
    } finally {
      setDetecting(null);
    }
  };

  const detectAll = async () => {
    setMsg('');
    await Promise.all(LANGS.map((k) => detect(k)));
  };

  /** 检测本机 Home：由后端平台适配器实现，三平台统一入口 */
  const detectHome = async () => {
    setDetectingHome(true);
    setMsg('');
    try {
      const res = await api.post<{ path: string }>('/api/runtime/home');
      const path = res?.path?.trim() ?? '';
      if (!path) {
        setMsg(t('settings.runtime.homeDetectFailed'));
        return;
      }
      setHomePath(path);
      setHomeSource('detected');
      setHomeCheckedAt(Date.now());
    } catch {
      setMsg(t('settings.runtime.homeDetectFailed'));
    } finally {
      setDetectingHome(false);
    }
  };

  useEffect(() => {
    void (async () => {
      try {
        const [s, tools] = await Promise.all([
          api.get<Settings>('/api/settings'),
          api.get<Tool[]>('/api/tools'),
        ]);
        setEnv({ env: s.runtime?.env ?? {}, commonEnv: s.runtime?.commonEnv ?? {} });
        setDetected(s.runtime?.detected ?? {});
        setHomePath(s.runtime?.home?.path ?? '');
        setHomeSource(s.runtime?.home?.source ?? 'detected');
        setHomeCheckedAt(s.runtime?.home?.checkedAt);
        setLockedTools(tools.filter((x) => x.runtimeOverride?.locked).map((x) => x.name));
        setUnlockedCount(tools.filter((x) => !x.runtimeOverride?.locked).length);
        // 打开页面即自动探测一次，保证展示的是当前本机真实环境
        void detectAll();
      } catch {
        /* 忽略 */
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async () => {
    // 必填校验：Home 为空不允许保存
    if (!homePath.trim()) {
      setMsg(t('settings.runtime.homeRequired'));
      return;
    }
    setSaving(true);
    setMsg('');
    try {
      await api.put('/api/settings', {
        runtime: {
          env: env.env ?? {},
          commonEnv: env.commonEnv ?? {},
          home: { path: homePath.trim(), source: homeSource, checkedAt: homeCheckedAt },
        },
      });
      clearHomePathCache();
      setMsg(t('settings.runtime.saved'));
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const setLangEnv = (kind: RuntimeKind, value: Record<string, string>) =>
    setEnv((d) => ({ ...d, env: { ...(d.env ?? {}), [kind]: value } }));

  return (
    <>
      <div className="settings-section">
        <div className="settings-head-row">
          <div>
            <span className="settings-label">{t('settings.runtime.homeSection')}</span>
            <div className="field-hint">{t('settings.runtime.homeHint')}</div>
          </div>
          <button type="button" className="btn secondary small" onClick={() => void detectHome()} disabled={detectingHome}>
            {detectingHome ? t('settings.runtime.detecting') : t('settings.runtime.homeDetect')}
          </button>
        </div>
        <div className={`home-field ${homePath.trim() ? 'ok' : 'missing'}`}>
          <i className="runtime-dot" />
          <input
            className="home-path-input"
            value={homePath}
            onChange={(e) => {
              setHomePath(e.target.value);
              setHomeSource('custom');
            }}
            placeholder={t('settings.runtime.homePlaceholder')}
            aria-label={t('settings.runtime.homeSection')}
          />
          <span className="home-source">
            {homeSource === 'detected' ? t('settings.runtime.homeDetected') : t('settings.runtime.homeCustom')}
          </span>
        </div>
        {!homePath.trim() && <div className="field-hint danger-hint">{t('settings.runtime.homeRequiredHint')}</div>}
      </div>

      <div className="settings-section">
        <div className="settings-head-row">
          <div>
            <span className="settings-label">{t('settings.runtime.autoTitle')}</span>
            <div className="field-hint">{t('settings.runtime.autoHint')}</div>
          </div>
          <button type="button" className="btn secondary small" onClick={() => void detectAll()}>
            {t('settings.runtime.redetectAll')}
          </button>
        </div>

        <div className="runtime-card-grid">
          {LANGS.map((kind) => {
            const info = detected?.[kind];
            const busy = detecting === kind;
            return (
              <div className={`runtime-card ${info ? 'ok' : 'missing'}`} key={kind}>
                <div className="runtime-card-top">
                  <span className="runtime-card-name">{kind.toUpperCase()}</span>
                  <span className="runtime-card-state">
                    <i className="runtime-dot" />
                    {busy
                      ? t('settings.runtime.detecting')
                      : info
                        ? t('settings.runtime.ready')
                        : t('settings.runtime.notFound')}
                  </span>
                </div>
                <div className="runtime-card-path" title={info?.path ?? ''}>
                  {info?.path ?? t('settings.runtime.notDetected')}
                </div>
                <div className="runtime-card-foot">
                  <span className="runtime-card-version">{info?.version ?? '—'}</span>
                  <button type="button" className="link-btn" onClick={() => void detect(kind)} disabled={busy}>
                    {t('settings.runtime.detect')}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-head-row">
          <div>
            <span className="settings-label">{t('settings.runtime.envSection')}</span>
            <div className="field-hint">{t('settings.runtime.envHint')}</div>
          </div>
          <div className="callout info compact">
            {t('settings.runtime.impact', { unlocked: unlockedCount, locked: lockedTools.length })}
          </div>
        </div>

        <CollapsibleField
          label={t('settings.runtime.commonEnv')}
          preview={String(Object.keys(env.commonEnv ?? {}).length)}
        >
          <EnvEditor value={env.commonEnv ?? {}} onChange={(commonEnv) => setEnv((d) => ({ ...d, commonEnv }))} />
        </CollapsibleField>

        {(['shell', ...LANGS] as RuntimeKind[]).map((kind) => (
          <CollapsibleField
            key={kind}
            label={kind === 'shell' ? 'SHELL' : kind.toUpperCase()}
            preview={String(Object.keys(env.env?.[kind] ?? {}).length)}
          >
            <EnvEditor value={env.env?.[kind] ?? {}} onChange={(v) => setLangEnv(kind, v)} />
          </CollapsibleField>
        ))}
      </div>

      {lockedTools.length > 0 && (
        <div className="callout info">
          {t('settings.runtime.lockedNote')}：{lockedTools.join('、')}
        </div>
      )}

      <div className="settings-actions">
        {msg && <span className="field-hint">{msg}</span>}
        <button type="button" className="btn" onClick={() => void save()} disabled={saving}>
          {saving ? t('common.saving') : t('common.save')}
        </button>
      </div>
    </>
  );
}
