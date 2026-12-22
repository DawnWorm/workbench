import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  AgentAvailability,
  AgentId,
  AgentImageInput,
  AgentOptionsPayload,
  AgentSessionSummary,
  Settings,
} from '@workbench/shared';
import { agentsApi } from '../api/agents';
import { api } from '../api/client';
import { useAgentChat } from '../agent/useAgentChat';
import { onApplyAgentSettings } from '../agent/agentSettingsBus';
import { ChatItemView } from '../components/agent/ChatItemView';
import { AutoGrowTextarea } from '../components/AutoGrowTextarea';
import { useI18n, type Translate } from '../i18n';
import {
  IconAgent,
  IconEdit,
  IconFolder,
  IconHistory,
  IconPlus,
  IconSend,
  IconSettings,
  IconStop,
  IconTrash,
} from '../components/Icons';

const PHASE_KEY: Record<string, string> = {
  idle: 'agent.phase.idle',
  connecting: 'agent.phase.connecting',
  running: 'agent.phase.running',
  ok: 'agent.phase.ok',
  error: 'agent.phase.error',
  cancelled: 'agent.phase.cancelled',
};

function compactNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function basename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

/** 相对时间：刚刚 / N 分钟前 / N 小时前 / 日期 */
function relativeTime(ts: number, t: Translate): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return t('agent.timeJustNow');
  if (diff < 3_600_000) return t('agent.timeMinutes', { n: Math.floor(diff / 60_000) });
  if (diff < 86_400_000) return t('agent.timeHours', { n: Math.floor(diff / 3_600_000) });
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** 问题预览：压成单行并截断（改变传入的文案以实现国际化） */
function previewText(text: string, imageLabel: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  if (!one) return imageLabel;
  return one.length > 60 ? `${one.slice(0, 60)}…` : one;
}

/** 读取粘贴的图片文件为 data URL */
function fileToImageInput(file: File): Promise<AgentImageInput> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve({ name: file.name || 'image', dataUrl: String(reader.result ?? '') });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** 智能体对话窗口（默认落地页）：所有控制集中在输入框上方 */
export function AgentPage() {
  const { t } = useI18n();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [agents, setAgents] = useState<AgentAvailability[]>([]);
  const [options, setOptions] = useState<AgentOptionsPayload | null>(null);
  const [model, setModel] = useState('');
  const [customModel, setCustomModel] = useState(false);
  const [permission, setPermission] = useState('');
  const [cwd, setCwd] = useState<string | undefined>(undefined);
  const [picking, setPicking] = useState(false);
  const [input, setInput] = useState('');
  const [pendingImages, setPendingImages] = useState<AgentImageInput[]>([]);
  const [atBottom, setAtBottom] = useState(true);
  const [bootError, setBootError] = useState('');
  /** 问题导航 hover 浮层：{ 文本, 屏幕坐标 }，脱离滚动容器避免被裁剪 */
  const [qnavTip, setQnavTip] = useState<{ text: string; x: number; y: number } | null>(null);

  // 历史会话面板
  const [historyOpen, setHistoryOpen] = useState(false);
  const [sessions, setSessions] = useState<AgentSessionSummary[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const { items, phase, meta, usage, error, send, cancel, reset, loadSession } = useAgentChat();
  const listRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const runStartRef = useRef<number | null>(null);
  const [elapsed, setElapsed] = useState(0);

  const firstAvailable = agents.find((a) => a.available);
  const selectedId = (settings?.agent?.activeId ?? firstAvailable?.id ?? undefined) as
    | AgentId
    | undefined;
  const displayAgent = agents.find((a) => a.id === meta.agentId) ?? agents.find((a) => a.id === selectedId);
  const running = phase === 'running' || phase === 'connecting';

  // 运行中实时计时（从发起请求到结束），让首字前的等待也有可见进度
  useEffect(() => {
    if (!running) {
      runStartRef.current = null;
      setElapsed(0);
      return;
    }
    if (runStartRef.current == null) runStartRef.current = Date.now();
    const timer = setInterval(() => {
      setElapsed((Date.now() - (runStartRef.current ?? Date.now())) / 1000);
    }, 500);
    return () => clearInterval(timer);
  }, [running]);

  /** 载入设置 + 智能体探测（初始化与「立即生效」共用） */
  const reloadSettings = useCallback(async () => {
    try {
      const [s, list] = await Promise.all([agentsApi.getSettings(), agentsApi.list()]);
      setSettings(s);
      setAgents(list.agents);
      setCwd(s.agent?.defaultCwd || undefined);
    } catch (err) {
      setBootError((err as Error).message);
    }
  }, []);

  // 初始化：设置 + 探测
  useEffect(() => {
    void reloadSettings();
  }, [reloadSettings]);

  // 设置页请求「立即生效」：重载设置并开启新会话（模型/权限/智能体随之更新）
  useEffect(
    () =>
      onApplyAgentSettings(() => {
        reset();
        void reloadSettings();
      }),
    [reset, reloadSettings],
  );

  // 选中智能体变化 → 拉选项，并把默认值带到选择器
  useEffect(() => {
    if (!selectedId) {
      setOptions(null);
      return;
    }
    let alive = true;
    agentsApi
      .options(selectedId)
      .then((payload) => {
        if (!alive) return;
        setOptions(payload);
        const per = settings?.agent?.perAgent?.[selectedId] ?? {};
        setModel(per.model ?? '');
        setCustomModel(false);
        setPermission(per.permissionMode ?? payload.permissions[0]?.id ?? '');
      })
      .catch(() => {
        if (alive) setOptions(null);
      });
    return () => {
      alive = false;
    };
  }, [selectedId, settings]);

  // 滚动跟随：只有用户贴在底部时才自动跟随；向上翻看时暂停，避免被强行拉回底部
  const scrollToBottom = useCallback((smooth = false) => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    isNearBottomRef.current = true;
    setAtBottom(true);
  }, []);

  const handleScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = distance < 80;
    isNearBottomRef.current = near;
    setAtBottom(near);
  }, []);

  useEffect(() => {
    if (isNearBottomRef.current) scrollToBottom();
  }, [items, scrollToBottom]);

  // 打字机渐进渲染会让内容持续增高（items 不变），贴底时才低频跟随；用户上翻时不打扰
  useEffect(() => {
    const timer = setInterval(() => {
      if (!isNearBottomRef.current) return;
      const el = listRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }, 300);
    return () => clearInterval(timer);
  }, []);

  const refreshSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const res = await agentsApi.sessions();
      setSessions(res.sessions);
    } catch {
      /* 列表拉取失败：面板显示空态 */
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  const toggleHistory = useCallback(() => {
    setHistoryOpen((open) => {
      if (!open) void refreshSessions();
      return !open;
    });
  }, [refreshSessions]);

  const openSession = useCallback(
    async (item: AgentSessionSummary) => {
      const ok = await loadSession(item);
      if (ok) setHistoryOpen(false);
    },
    [loadSession],
  );

  const startRename = useCallback((item: AgentSessionSummary) => {
    setRenamingId(item.id);
    setRenameDraft(item.title);
  }, []);

  const saveRename = useCallback(async () => {
    const id = renamingId;
    const title = renameDraft.trim();
    setRenamingId(null);
    if (!id || !title) return;
    try {
      const updated = await agentsApi.renameSession(id, title);
      setSessions((prev) => prev.map((s) => (s.id === id ? (updated ?? { ...s, title }) : s)));
    } catch {
      /* 重命名失败保持原标题 */
    }
  }, [renamingId, renameDraft]);

  const removeSession = useCallback(
    async (item: AgentSessionSummary) => {
      if (!window.confirm(t('agent.confirmDeleteSession', { title: item.title }))) return;
      try {
        await agentsApi.deleteSession(item.id);
        setSessions((prev) => prev.filter((s) => s.id !== item.id));
        // 删除的是当前打开的会话 → 回到新会话
        if (meta.appSessionId === item.id) reset();
      } catch {
        /* 删除失败保持现状 */
      }
    },
    [meta.appSessionId, reset, t],
  );

  const pickFolder = useCallback(async () => {
    setPicking(true);
    try {
      const res = await api.pickPath<{ canceled: boolean; paths: string[] }>('folder');
      if (!res.canceled && res.paths[0]) {
        setCwd(res.paths[0]);
        // 选完即记住：下一轮默认仍在这个目录下启动 CLI
        void agentsApi.saveAgentSettings({ defaultCwd: res.paths[0] }).catch(() => {});
      }
    } catch {
      /* 用户取消或选择器失败：保持现状 */
    } finally {
      setPicking(false);
    }
  }, []);

  const clearFolder = useCallback(() => {
    setCwd(undefined);
    void agentsApi.saveAgentSettings({ defaultCwd: '' }).catch(() => {});
  }, []);

  const onSend = () => {
    const text = input.trim();
    if ((!text && pendingImages.length === 0) || running) return;
    const images = pendingImages;
    setInput('');
    setPendingImages([]);
    isNearBottomRef.current = true;
    void send({
      prompt: text || '请查看我发送的图片',
      agentId: selectedId,
      model: model || undefined,
      permissionMode: permission || undefined,
      cwd,
      images: images.length ? images : undefined,
    });
  };

  // 粘贴图片：读剪贴板里的图片文件，转 data URL 暂存到输入框上方
  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData?.items ?? [])
      .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter((f): f is File => f != null && f.size <= 10 * 1024 * 1024);
    if (!files.length) return;
    e.preventDefault();
    void Promise.all(files.map(fileToImageInput)).then((imgs) => {
      setPendingImages((prev) => [...prev, ...imgs.filter((img) => img.dataUrl)]);
    });
  };

  const removeImage = (index: number) => {
    setPendingImages((prev) => prev.filter((_, i) => i !== index));
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      onSend();
    }
  };

  const modelItems = options?.models.items ?? [{ id: '', label: t('agent.followDefault') }];
  const allowCustom = options?.models.allowCustom ?? false;
  const modelValue = customModel ? '__custom__' : modelItems.some((m) => m.id === model) ? model : '';
  const hasAgent = Boolean(firstAvailable);

  const agentNameOf = (id: string): string =>
    agents.find((a) => a.id === id)?.displayName ?? id;

  const userItems = items.filter(
    (it): it is Extract<typeof it, { kind: 'user' }> => it.kind === 'user',
  );

  const jumpToQuestion = useCallback((id: string) => {
    const target = document.getElementById(`msg-${id}`);
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  return (
    <div className="agent-page">
      {bootError && <div className="agent-notice danger">{t('agent.backendError', { message: bootError })}</div>}

      {agents.length === 0 && !bootError && (
        <div className="agent-notice">{t('agent.detecting')}</div>
      )}

      {agents.length > 0 && !hasAgent && (
        <div className="agent-notice danger">
          <strong>{t('agent.unavailableTitle')}</strong>
          <br />
          {t('agent.unavailableDesc')}{' '}
          <Link to="/settings">{t('agent.goSettings')}</Link>
        </div>
      )}

      <div className="agent-scroll" ref={listRef} onScroll={handleScroll}>
        {items.length === 0 ? (
          <div className="agent-empty">
            <IconAgent size={32} />
            <h2>{t('agent.emptyTitle', { name: displayAgent?.displayName ?? t('nav.agent') })}</h2>
            <p>{hasAgent ? t('agent.emptyDesc') : t('agent.emptyNoAgent')}</p>
            {!hasAgent && (
              <Link className="btn compact" to="/settings">
                <IconSettings size={15} /> {t('agent.goSettings')}
              </Link>
            )}
          </div>
        ) : (
          items.map((item) => <ChatItemView key={item.id} item={item} />)
        )}

        {error && <div className="agent-block agent-error">{error}</div>}
      </div>

      {userItems.length > 1 && (
        <div className="agent-qnav" aria-label={t('agent.questionNav')}>
          {userItems.map((q) => {
            const preview = previewText(q.text, t('agent.imageOnly'));
            return (
              <button
                key={q.id}
                type="button"
                className="agent-qnav-dot"
                onClick={() => jumpToQuestion(q.id)}
                onMouseEnter={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setQnavTip({ text: preview, x: r.left, y: r.top + r.height / 2 });
                }}
                onMouseLeave={() => setQnavTip(null)}
                onFocus={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setQnavTip({ text: preview, x: r.left, y: r.top + r.height / 2 });
                }}
                onBlur={() => setQnavTip(null)}
                aria-label={preview}
              />
            );
          })}
        </div>
      )}

      {/* 问题导航浮层：fixed 定位挂在 body 层，不受滚动容器 overflow 裁剪 */}
      {qnavTip && (
        <div
          className="agent-qnav-tip"
          role="tooltip"
          style={{ left: qnavTip.x, top: qnavTip.y }}
        >
          {qnavTip.text}
        </div>
      )}

      {!atBottom && items.length > 0 && (
        <button
          type="button"
          className="agent-scroll-bottom"
          onClick={() => scrollToBottom(true)}
          title={t('agent.scrollToBottom')}
          aria-label={t('agent.scrollToBottom')}
        >
          ↓
        </button>
      )}

      {usage && (usage.inputTokens !== undefined || usage.outputTokens !== undefined) && (
        <div className="agent-usage-strip" role="status">
          <span className="agent-usage-strip-title">{t('agent.block.usage')}</span>
          {usage.inputTokens !== undefined && (
            <span>{t('agent.block.usageIn', { value: compactNum(usage.inputTokens) })}</span>
          )}
          {usage.outputTokens !== undefined && (
            <span>{t('agent.block.usageOut', { value: compactNum(usage.outputTokens) })}</span>
          )}
          {usage.cacheReadTokens ? (
            <span>{t('agent.block.usageCache', { value: compactNum(usage.cacheReadTokens) })}</span>
          ) : null}
          {usage.durationMs !== undefined && usage.durationMs > 0 && (
            <span>{t('agent.block.usageDuration', { value: `${(usage.durationMs / 1000).toFixed(1)}s` })}</span>
          )}
        </div>
      )}

      <div className="agent-compose">
        <div className="agent-compose-meta">
          <span className="agent-agent-chip" title={displayAgent?.path}>
            <span className={`agent-dot ${displayAgent?.available ? 'on' : ''}`} />
            {displayAgent?.displayName ?? t('nav.agent')}
            {displayAgent?.version ? ` v${displayAgent.version}` : ''}
          </span>

          <button
            type="button"
            className="agent-chip-btn"
            onClick={() => void pickFolder()}
            disabled={picking || !hasAgent}
            title={cwd ?? t('agent.chooseFolder')}
          >
            <IconFolder size={13} />
            <span className="path">
              {picking ? t('agent.choosing') : cwd ? basename(cwd) : t('agent.chooseFolder')}
            </span>
            {cwd && (
              <span
                className="clear"
                role="button"
                aria-label={t('agent.clearFolder')}
                title={t('agent.clearFolder')}
                onClick={(e) => {
                  e.stopPropagation();
                  clearFolder();
                }}
              >
                ×
              </span>
            )}
          </button>

          <label className="agent-compose-field">
            <span>{t('agent.modelLabel')}</span>
            <select
              value={modelValue}
              onChange={(e) => {
                const v = e.target.value;
                if (v === '__custom__') {
                  setCustomModel(true);
                  setModel('');
                } else {
                  setCustomModel(false);
                  setModel(v);
                }
              }}
              disabled={!options || !hasAgent}
            >
              {modelItems.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id === '' ? t('agent.followDefault') : m.label}
                </option>
              ))}
              {allowCustom && <option value="__custom__">{t('agent.customModel')}</option>}
            </select>
          </label>

          {customModel && (
            <input
              className="agent-compose-custom"
              placeholder={t('agent.customModelPlaceholder')}
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
          )}

          <label className="agent-compose-field">
            <span>{t('agent.permissionLabel')}</span>
            <select
              value={permission}
              onChange={(e) => setPermission(e.target.value)}
              disabled={!options || !hasAgent}
            >
              {(options?.permissions ?? []).map((p) => (
                <option key={p.id} value={p.id} className={`risk-${p.risk}`}>
                  {t(`agent.perm.${p.id}.label`, undefined, p.label)}
                </option>
              ))}
            </select>
          </label>

          {/* 操作区与模型/权限同一行，靠右对齐 */}
          <span className="agent-compose-actions">
            {running && (
              <span className="agent-phase running">
                {t(PHASE_KEY[phase])} · {elapsed.toFixed(0)}s
              </span>
            )}
            <button
              type="button"
              className="agent-action-btn"
              onClick={toggleHistory}
              aria-expanded={historyOpen}
              title={t('agent.history')}
            >
              <IconHistory size={15} />
              <span>{t('agent.history')}</span>
            </button>
            <button
              type="button"
              className="agent-action-btn primary"
              onClick={reset}
              disabled={running}
              title={t('agent.newSession')}
            >
              <IconPlus size={15} />
              <span>{t('agent.newSession')}</span>
            </button>
          </span>
        </div>

        {pendingImages.length > 0 && (
          <div className="agent-pending-images">
            {pendingImages.map((img, i) => (
              <div className="agent-pending-image" key={i}>
                <img src={img.dataUrl} alt={img.name} />
                <button
                  type="button"
                  className="agent-pending-remove"
                  onClick={() => removeImage(i)}
                  title={t('agent.removeImage')}
                  aria-label={t('agent.removeImage')}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="agent-compose-input">
          <AutoGrowTextarea
            className="agent-textarea"
            value={input}
            minRows={1}
            maxHeight={200}
            placeholder={hasAgent ? t('agent.composerPlaceholder') : t('agent.composerNoAgent')}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            disabled={!hasAgent}
          />
          {running ? (
            <button
              type="button"
              className="send-btn stop"
              onClick={cancel}
              aria-label={t('common.stop')}
              title={t('common.stop')}
            >
              <IconStop size={16} />
            </button>
          ) : (
            <button
              type="button"
              className="send-btn"
              onClick={onSend}
              disabled={(!input.trim() && pendingImages.length === 0) || !hasAgent}
              aria-label={t('agent.send')}
              title={t('agent.send')}
            >
              <IconSend size={17} />
            </button>
          )}
        </div>

        {/* 历史会话面板：锚在输入卡右上，向上展开 */}
        {historyOpen && (
          <div className="agent-history-pop" role="dialog" aria-label={t('agent.history')}>
            <div className="agent-history-head">
              <span>{t('agent.history')}</span>
              <button
                type="button"
                className="agent-action-btn ghost"
                onClick={() => setHistoryOpen(false)}
                aria-label={t('common.close')}
              >
                ×
              </button>
            </div>
            <div className="agent-history-list">
              {loadingSessions && <div className="agent-history-empty">{t('common.loading')}</div>}
              {!loadingSessions && sessions.length === 0 && (
                <div className="agent-history-empty">{t('agent.historyEmpty')}</div>
              )}
              {sessions.map((item) => (
                <div
                  key={item.id}
                  className={`agent-history-item ${meta.appSessionId === item.id ? 'active' : ''}`}
                >
                  {renamingId === item.id ? (
                    <div className="agent-history-rename">
                      <input
                        value={renameDraft}
                        autoFocus
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            void saveRename();
                          }
                          if (e.key === 'Escape') setRenamingId(null);
                        }}
                        placeholder={t('agent.sessionTitlePlaceholder')}
                      />
                      <button
                        type="button"
                        className="agent-action-btn ghost"
                        onClick={() => void saveRename()}
                        title={t('common.save')}
                      >
                        ✓
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="agent-history-main"
                        onClick={() => void openSession(item)}
                        title={item.title}
                      >
                        <span className="title">{item.title}</span>
                        <span className="meta">
                          {agentNameOf(item.agentId)} · {relativeTime(item.updatedAt, t)} ·{' '}
                          {t('agent.messagesCount', { count: item.messageCount })}
                        </span>
                        {item.preview && <span className="preview">{item.preview}</span>}
                      </button>
                      <span className="agent-history-ops">
                        <button
                          type="button"
                          className="agent-op-btn"
                          onClick={() => startRename(item)}
                          title={t('agent.renameSession')}
                          aria-label={t('agent.renameSession')}
                        >
                          <IconEdit size={14} />
                        </button>
                        <button
                          type="button"
                          className="agent-op-btn danger"
                          onClick={() => void removeSession(item)}
                          title={t('agent.deleteSession')}
                          aria-label={t('agent.deleteSession')}
                        >
                          <IconTrash size={14} />
                        </button>
                      </span>
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
