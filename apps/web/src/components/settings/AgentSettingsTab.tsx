import { useCallback, useEffect, useState } from 'react';
import type {
  AgentAvailability,
  AgentId,
  AgentOptionsPayload,
  AgentSettings,
  Settings,
} from '@workbench/shared';
import { agentsApi } from '../../api/agents';
import { useI18n } from '../../i18n';
import { PathPickerInput } from '../PathPickerInput';
import { IconRefresh } from '../Icons';
import { requestApplyAgentSettings } from '../../agent/agentSettingsBus';
import { SkillSyncPanel } from './SkillSyncPanel';

const RISK_KEY: Record<string, string> = {
  safe: 'risk.safe',
  medium: 'risk.medium',
  danger: 'risk.danger',
};

/** 智能体设置：列表 + 状态点 + 默认模型/权限 + 工作目录 */
export function AgentSettingsTab() {
  const { t, locale } = useI18n();
  const [agents, setAgents] = useState<AgentAvailability[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [options, setOptions] = useState<Record<string, AgentOptionsPayload>>({});
  const [expanded, setExpanded] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // setActive 后触发技能同步：token 变化即触发一次，同步失败不影响生效
  const [autoSync, setAutoSync] = useState<{ agentId: AgentId; token: number } | null>(null);
  // 单轮最长时长（全局）：留空 / 0 = 使用服务端默认；保存后下一轮生效
  const [turnTimeoutInput, setTurnTimeoutInput] = useState('');
  const [turnTimeoutSaved, setTurnTimeoutSaved] = useState(false);

  const agentSettings: AgentSettings = settings?.agent ?? { activeId: null, mode: 'chat' };

  const loadOptions = useCallback(async (list: AgentAvailability[], force = false) => {
    const available = list.filter((a) => a.available);
    const entries = await Promise.all(
      available.map(async (a) => {
        try {
          const payload = await agentsApi.options(a.id, force);
          return [a.id, payload] as const;
        } catch {
          return null;
        }
      }),
    );
    const map: Record<string, AgentOptionsPayload> = {};
    for (const entry of entries) {
      if (entry) map[entry[0]] = entry[1];
    }
    setOptions(map);
  }, []);

  const load = useCallback(
    async (force = false) => {
      if (force) setRefreshing(true);
      try {
        const [s, list] = await Promise.all([agentsApi.getSettings(), agentsApi.list(force)]);
        setSettings(s);
        setAgents(list.agents);
        await loadOptions(list.agents, force);
        setError('');
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [loadOptions],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // 服务端值变化（首次加载 / 保存成功）时回填输入框
  useEffect(() => {
    const v = settings?.agent?.turnTimeoutMin;
    setTurnTimeoutInput(v && v > 0 ? String(v) : '');
  }, [settings?.agent?.turnTimeoutMin]);

  const save = async (patch: Partial<AgentSettings>): Promise<boolean> => {
    setSaving(true);
    setSettings((prev) => (prev ? { ...prev, agent: { ...agentSettings, ...patch } } : prev));
    try {
      const next = await agentsApi.saveAgentSettings(patch);
      setSettings(next);
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const savePerAgent = async (id: AgentId, patch: Record<string, unknown>): Promise<boolean> => {
    const current = agentSettings.perAgent?.[id] ?? {};
    return save({ perAgent: { [id]: { ...current, ...patch } } });
  };

  /** 提交单轮最长时长：空 / 0 = 默认；1–240 的整数，非法时本地拦截并回填原值 */
  const commitTurnTimeout = async (): Promise<void> => {
    const raw = turnTimeoutInput.trim();
    const parsed = raw === '' ? 0 : Number(raw);
    const current = settings?.agent?.turnTimeoutMin ?? 0;
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 240) {
      setError(t('settings.agent.turnTimeoutInvalid'));
      setTurnTimeoutInput(current > 0 ? String(current) : '');
      return;
    }
    setTurnTimeoutSaved(false);
    if (parsed === current) return;
    if (await save({ turnTimeoutMin: parsed })) {
      setError('');
      setTurnTimeoutSaved(true);
    }
  };

  /** 保存后询问是否立即生效：立即生效会新增会话，需二次确认 */
  const askApplyNow = (): void => {
    if (!window.confirm(t('settings.agent.applyNowAsk'))) return;
    if (!window.confirm(t('settings.agent.applyNowConfirm'))) return;
    requestApplyAgentSettings();
  };

  /** 设为当前智能体：保存成功后询问是否立即生效 */
  const setActive = async (id: AgentId): Promise<void> => {
    if (agentSettings.activeId === id) return; // 已是显式生效智能体，无需重复处理
    if (await save({ activeId: id })) {
      // 技能同步失败不阻断「设为当前智能体」：仅提示，不影响生效
      if (settings?.skillSync?.autoOnActivate !== false) {
        setAutoSync({ agentId: id, token: Date.now() });
      }
      askApplyNow();
    }
  };

  /** 修改默认模型/权限：仅当该智能体为当前生效智能体时，才询问是否立即生效 */
  const changePerAgent = async (id: AgentId, patch: Record<string, unknown>): Promise<void> => {
    if (!(await savePerAgent(id, patch))) return;
    const effectiveActiveId = agentSettings.activeId ?? agents.find((a) => a.available)?.id;
    if (id === effectiveActiveId) askApplyNow();
  };

  /** 不可用原因按 reasonCode 翻译；探测失败时带出原始错误详情 */
  const reasonText = (a: AgentAvailability): string => {
    if (!a.reasonCode) return a.reason ?? '';
    const detail = a.reason ?? '';
    return t(`agent.reason.${a.reasonCode}`, { detail }, a.reason);
  };

  const permissionText = (id: string | undefined, fallback?: string, kind: 'label' | 'desc' = 'label'): string => {
    if (!id) return t('settings.agent.noPermissionOptions');
    return t(`agent.perm.${id}.${kind}`, undefined, fallback ?? id);
  };

  const firstAvailable = agents.find((a) => a.available);

  return (
    <>
      <div className="settings-section">
        <div className="agent-settings-head">
          <div>
            <span className="settings-label" style={{ marginBottom: 6 }}>
              {t('settings.agent.title')}
            </span>
            <div className="settings-hint">{t('settings.agent.hint')}</div>
          </div>
          <button
            className="btn secondary compact"
            onClick={() => void load(true)}
            disabled={refreshing}
          >
            <IconRefresh size={14} /> {refreshing ? t('settings.agent.refreshing') : t('settings.agent.refresh')}
          </button>
        </div>

        {error && <div className="agent-notice danger">{error}</div>}
        {loading && <div className="settings-hint">{t('settings.agent.detecting')}</div>}

        <div className="agent-field-block" style={{ marginBottom: 16, maxWidth: 320 }}>
          <span>{t('settings.agent.turnTimeoutLabel')}</span>
          <input
            className="agent-input-inline"
            type="number"
            min={0}
            max={240}
            step={1}
            value={turnTimeoutInput}
            placeholder="60"
            onChange={(e) => {
              setTurnTimeoutInput(e.target.value);
              setTurnTimeoutSaved(false);
            }}
            onBlur={() => void commitTurnTimeout()}
            style={{ width: 140 }}
          />
          <span className="settings-hint">{t('settings.agent.turnTimeoutHint')}</span>
          {turnTimeoutSaved && (
            <span className="settings-hint">{t('settings.agent.turnTimeoutSaved')}</span>
          )}
        </div>

        <div className="agent-list">
          {agents.map((a) => {
            const active = agentSettings.activeId === a.id;
            const per = agentSettings.perAgent?.[a.id] ?? {};
            const payload = options[a.id];
            const models = payload?.models.items ?? [{ id: '', label: t('agent.followDefault') }];
            const permissions = payload?.permissions ?? [];
            const isOpen = expanded === a.id;
            const vendor = t(`agent.vendor.${a.vendor}`, undefined, a.vendor);

            return (
              <div key={a.id} className={`agent-row-card ${active ? 'active' : ''}`}>
                <div className="agent-row-main">
                  <span className={`agent-dot ${a.available ? 'on' : ''}`} title={reasonText(a) || t('agent.block.success')} />
                  <div className="agent-row-text">
                    <div className="agent-row-title">
                      {a.displayName}
                      <span className="agent-row-vendor">{vendor}</span>
                      {a.version && <span className="agent-chip">{a.version}</span>}
                      {!agentSettings.activeId && firstAvailable?.id === a.id && (
                        <span className="agent-chip ok">{t('settings.agent.defaultActive')}</span>
                      )}
                    </div>
                    <div className="agent-row-sub">{a.available ? a.path : reasonText(a)}</div>
                  </div>
                  <div className="agent-row-actions">
                    <button
                      className={`btn compact ${active ? '' : 'secondary'}`}
                      onClick={() => void setActive(a.id)}
                      disabled={!active && !a.available}
                    >
                      {active
                        ? t('settings.agent.current')
                        : a.available
                          ? t('settings.agent.setActive')
                          : t('settings.agent.unavailable')}
                    </button>
                    <button className="btn secondary compact" onClick={() => setExpanded(isOpen ? null : a.id)}>
                      {isOpen ? t('settings.agent.collapse') : t('settings.agent.configure')}
                    </button>
                  </div>
                </div>

                {isOpen && (
                  <div className="agent-row-panel">
                    <label className="agent-field-block">
                      <span>{t('settings.agent.defaultModel')}</span>
                      <select
                        className="agent-select"
                        value={per.model ?? ''}
                        onChange={(e) => void changePerAgent(a.id, { model: e.target.value })}
                      >
                        {models.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.id === '' ? t('agent.followDefault') : m.label}
                          </option>
                        ))}
                      </select>
                      {payload && (
                        <span className="settings-hint">
                          {t(`settings.agent.modelSource.${payload.models.source}`)}
                          {payload.models.source === 'dynamic-cli' &&
                            ` · ${t('settings.agent.modelCount', {
                              count: payload.models.items.filter((m) => m.id).length,
                            })}`}
                          {payload.models.source === 'none' && payload.models.allowCustom
                            ? ` · ${t('settings.agent.customModelHint')}`
                            : ''}
                          {locale === 'zh' && payload.models.note ? ` · ${payload.models.note}` : ''}
                        </span>
                      )}
                    </label>

                    <label className="agent-field-block">
                      <span>{t('settings.agent.defaultPermission')}</span>
                      <select
                        className="agent-select"
                        value={per.permissionMode ?? permissions[0]?.id ?? ''}
                        onChange={(e) => void changePerAgent(a.id, { permissionMode: e.target.value })}
                      >
                        {permissions.map((p) => (
                          <option key={p.id} value={p.id} className={`risk-${p.risk}`}>
                            [{t(RISK_KEY[p.risk])}] {t(`agent.perm.${p.id}.label`, undefined, p.label)}
                          </option>
                        ))}
                      </select>
                      <span className="settings-hint">
                        {permissions.length
                          ? permissionText(
                              per.permissionMode ?? permissions[0]?.id,
                              permissions.find((p) => p.id === (per.permissionMode ?? permissions[0]?.id))
                                ?.description,
                              'desc',
                            )
                          : t('settings.agent.noPermissionOptions')}
                      </span>
                    </label>

                    <div className="agent-field-block">
                      <span>{t('settings.agent.defaultCwd')}</span>
                      <PathPickerInput
                        value={per.cwd ?? agentSettings.defaultCwd ?? ''}
                        onChange={(path) => void savePerAgent(a.id, { cwd: path })}
                        kinds={['folder']}
                        placeholder={t('settings.agent.cwdPlaceholder')}
                      />
                    </div>

                    <label className="agent-field-block">
                      <span>{t('settings.agent.extraArgs')}</span>
                      <input
                        className="agent-input-inline wide"
                        placeholder={t('settings.agent.extraArgsPlaceholder')}
                        defaultValue={(per.extraArgs ?? []).join(' ')}
                        onBlur={(e) => {
                          const args = e.target.value.trim() ? e.target.value.trim().split(/\s+/) : [];
                          void savePerAgent(a.id, { extraArgs: args });
                        }}
                      />
                    </label>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {saving && <div className="badge" style={{ marginTop: 16 }}>{t('settings.agent.savingLabel')}</div>}
      </div>

      {settings && (
        <SkillSyncPanel
          settings={settings}
          activeAgentId={agentSettings.activeId}
          fallbackAgentId={firstAvailable?.id}
          onSaved={setSettings}
          autoSync={autoSync}
        />
      )}
    </>
  );
}
