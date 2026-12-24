import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  AgentAvailability,
  AgentId,
  AgentImageInput,
  AgentOptionsPayload,
  AgentSessionSummary,
  AgentSkillSummary,
  AgentSlashAction,
  AgentSlashCommand,
  Settings,
} from '@workbench/shared';
import { agentsApi } from '../api/agents';
import { api } from '../api/client';
import { useAgentChat } from '../agent/useAgentChat';
import { onApplyAgentSettings } from '../agent/agentSettingsBus';
import { ChatItemView } from '../components/agent/ChatItemView';
import { AutoGrowTextarea } from '../components/AutoGrowTextarea';
import { notify } from '../components/NoticeHost';
import { useI18n, type Translate } from '../i18n';
import {
  IconAgent,
  IconEdit,
  IconFolder,
  IconHistory,
  IconPlus,
  IconRefresh,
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

/** 相邻消息超过该间隔才插入时间分隔（微信式：默认不打扰） */
const TIME_SEP_GAP_MS = 5 * 60 * 1000;

/** 微信式消息时间：今天 HH:mm / 昨天 HH:mm / 前天 HH:mm / M月D日 HH:mm / YYYY年M月D日 HH:mm */
function formatChatTime(ts: number, t: Translate): string {
  const d = new Date(ts);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (days <= 0) return hm;
  if (days === 1) return `${t('agent.timeYesterday')} ${hm}`;
  if (days === 2) return `${t('agent.timeDayBefore')} ${hm}`;
  if (d.getFullYear() === now.getFullYear()) {
    return `${t('agent.timeMonthDay', { month: d.getMonth() + 1, day: d.getDate() })} ${hm}`;
  }
  return `${t('agent.timeFullDate', {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
  })} ${hm}`;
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
  /** 待发送图片的大图预览（点击缩略图打开） */
  const [previewImage, setPreviewImage] = useState<AgentImageInput | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [bootError, setBootError] = useState('');
  /** 问题导航 hover 浮层：{ 文本, 屏幕坐标 }，脱离滚动容器避免被裁剪 */
  const [qnavTip, setQnavTip] = useState<{ text: string; x: number; y: number } | null>(null);
  /** 斜杠命令菜单：Escape 关闭后需重新输入才再次弹出 */
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  /** @ 引用文件：当前光标所在的 @ 片段（start 为 @ 的位置） */
  const [fileTrigger, setFileTrigger] = useState<{ start: number; query: string } | null>(null);
  const [fileItems, setFileItems] = useState<string[]>([]);
  const [fileIndex, setFileIndex] = useState(0);
  const [fileLoading, setFileLoading] = useState(false);
  /** /skills：当前智能体已同步的技能列表（二级选择） */
  const [skillOpen, setSkillOpen] = useState(false);
  const [skillItems, setSkillItems] = useState<AgentSkillSummary[]>([]);
  const [skillIndex, setSkillIndex] = useState(0);
  const [skillLoading, setSkillLoading] = useState(false);

  // 历史会话面板
  const [historyOpen, setHistoryOpen] = useState(false);
  const [sessions, setSessions] = useState<AgentSessionSummary[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const { items, phase, meta, usage, error, send, cancel, retryLast, reset, loadSession } = useAgentChat();
  const listRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const runStartRef = useRef<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  /** 输入框 / 三个选择器：斜杠命令需要聚焦并唤出原生选择器 */
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const agentSelectRef = useRef<HTMLSelectElement | null>(null);
  const modelSelectRef = useRef<HTMLSelectElement | null>(null);
  const permissionSelectRef = useRef<HTMLSelectElement | null>(null);
  /** 当前已加载的会话 id：避免异步返回的选项覆盖历史会话回填的模型 */
  const sessionIdRef = useRef<string | undefined>(undefined);

  const firstAvailable = agents.find((a) => a.available);
  const availableAgents = agents.filter((a) => a.available);
  const configuredId = settings?.agent?.activeId ?? undefined;
  const selectedId = (
    configuredId && agents.some((a) => a.id === configuredId && a.available)
      ? configuredId
      : firstAvailable?.id
  ) as AgentId | undefined;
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

  // 切换智能体 → 先清空旧选项（避免短暂显示上一个智能体的模型），再按该智能体拉取
  useEffect(() => {
    if (!selectedId) {
      setOptions(null);
      return;
    }
    let alive = true;
    setOptions(null);
    agentsApi
      .options(selectedId)
      .then((payload) => {
        if (!alive) return;
        setOptions(payload);
        const per = settings?.agent?.perAgent?.[selectedId] ?? {};
        setCustomModel(false);
        // 已加载历史会话时保留会话自身的模型，不被默认值覆盖
        if (!sessionIdRef.current) setModel(per.model ?? '');
        setPermission((prev) => prev || per.permissionMode || payload.permissions[0]?.id || '');
      })
      .catch(() => {
        if (alive) setOptions(null);
      });
    return () => {
      alive = false;
    };
    // 只在切换智能体时重取；系统默认值变化由下面的 effect 回填
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  // 系统默认值变化（设置页保存 / 立即生效）：把模型与权限回填到选择器
  useEffect(() => {
    if (!selectedId) return;
    const per = settings?.agent?.perAgent?.[selectedId] ?? {};
    setModel(per.model ?? '');
    setCustomModel(false);
    setPermission(per.permissionMode ?? options?.permissions[0]?.id ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);

  // 打开 / 新建会话后：把该会话实际使用的模型与权限回填到选择器
  useEffect(() => {
    sessionIdRef.current = meta.appSessionId;
    if (!meta.appSessionId) return;
    setModel(meta.model ?? '');
    setCustomModel(false);
    setPermission(meta.permissionMode ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meta.appSessionId]);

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
  // 仅在运行中启用：空闲时不再每 300ms 触发一次布局，避免长会话页面持续占用内存/CPU
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      if (!isNearBottomRef.current) return;
      const el = listRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }, 300);
    return () => clearInterval(timer);
  }, [running]);

  /**
   * 切换智能体：必须开启新会话（否则会拿旧 CLI 的会话 id 去续接，直接报错），
   * 并把选择持久化到系统设置；模型 / 权限随后由 perAgent 默认值重新初始化。
   */
  const switchAgent = useCallback(
    async (id: AgentId) => {
      if (id === selectedId) return;
      reset();
      setPendingImages([]);
      setPreviewImage(null);
      setFileTrigger(null);
      setHistoryOpen(false);
      try {
        const next = await agentsApi.saveAgentSettings({ activeId: id });
        setSettings(next);
        setCwd(next.agent?.defaultCwd || undefined);
      } catch (err) {
        setBootError((err as Error).message);
      }
    },
    [selectedId, reset],
  );

  const refreshSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      // 历史会话按当前智能体切换：只列该智能体的会话，避免跨 CLI 续接
      const res = await agentsApi.sessions(100, selectedId);
      setSessions(res.sessions);
    } catch {
      /* 列表拉取失败：面板显示空态 */
      setSessions([]);
    } finally {
      setLoadingSessions(false);
    }
  }, [selectedId]);

  const toggleHistory = useCallback(() => {
    setHistoryOpen((open) => {
      if (!open) void refreshSessions();
      return !open;
    });
  }, [refreshSessions]);

  const openSession = useCallback(
    async (item: AgentSessionSummary) => {
      // 会话属于其他智能体：先切过去（同步智能体、模型选项与默认权限），再加载内容
      if (item.agentId !== selectedId) {
        await switchAgent(item.agentId as AgentId);
      }
      const ok = await loadSession(item);
      if (ok) {
        setHistoryOpen(false);
        // 历史内容整体替换后强制贴底，避免停留在旧内容的滚动位置看起来像「没变」
        isNearBottomRef.current = true;
        setAtBottom(true);
        requestAnimationFrame(() => scrollToBottom());
      }
    },
    [loadSession, scrollToBottom, selectedId, switchAgent],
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
    setFileTrigger(null);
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

  /** 聚焦并尽量唤出原生下拉（不支持的浏览器仅聚焦） */
  const focusSelect = (el: HTMLSelectElement | null) => {
    if (!el) return;
    el.focus();
    try {
      (el as HTMLSelectElement & { showPicker?: () => void }).showPicker?.();
    } catch {
      /* 部分浏览器限制调用时机：保持聚焦即可 */
    }
  };

  /** 解析光标前的 @ 片段；没有工作目录时无法解析相对路径，不弹层 */
  const updateFileTrigger = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
    if (!match || !cwd) {
      setFileTrigger(null);
      return;
    }
    setFileTrigger({ start: caret - match[1].length - 1, query: match[1] });
    setFileIndex(0);
  };

  /** 选中文件：把 @片段 替换成 @相对路径 */
  const applyFile = (rel: string | undefined) => {
    const trigger = fileTrigger;
    const el = textareaRef.current;
    if (!trigger || !rel) return;
    const caret = el?.selectionStart ?? input.length;
    const next = `${input.slice(0, trigger.start)}@${rel} ${input.slice(caret)}`;
    const pos = trigger.start + rel.length + 2;
    setInput(next);
    setFileTrigger(null);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(pos, pos);
    });
  };

  // @ 引用文件：防抖查询工作目录下的文件（服务端带 30s 目录缓存）
  useEffect(() => {
    if (!fileTrigger || !cwd) {
      setFileItems([]);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      setFileLoading(true);
      agentsApi
        .listFiles(cwd, fileTrigger.query)
        .then((res) => {
          if (alive) setFileItems(res.files);
        })
        .catch(() => {
          if (alive) setFileItems([]);
        })
        .finally(() => {
          if (alive) setFileLoading(false);
        });
    }, 160);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [fileTrigger, cwd]);

  // 大图预览：Esc 关闭
  useEffect(() => {
    if (!previewImage) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewImage(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewImage]);

  /** 复制最近一条回答（/copy） */
  const copyLastAnswer = () => {
    const last = [...items].reverse().find((it) => it.kind === 'message' && it.text.trim());
    if (last && last.kind === 'message') {
      void navigator.clipboard?.writeText(last.text).catch(() => {});
    }
  };

  /** 复制单条消息文本（用户 / 助手） */
  const copyMessage = useCallback(
    (text: string) => {
      if (!text) return;
      void navigator.clipboard?.writeText(text).then(
        () => notify(t('agent.copied'), 'success'),
        () => notify(t('agent.copyFailed'), 'error'),
      );
    },
    [t],
  );

  /** 把用户消息回填到发送框，便于修改后重发 */
  const editUserMessage = useCallback((text: string) => {
    setInput(text);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      el?.focus();
      el?.setSelectionRange(text.length, text.length);
    });
  }, []);

  /** 失败重试：复用最后一条用户消息重新发起 */
  const retryTurn = useCallback(() => {
    void retryLast({
      agentId: selectedId,
      model: model || undefined,
      permissionMode: permission || undefined,
      cwd,
    });
  }, [retryLast, selectedId, model, permission, cwd]);

  /** 本轮失败时，把重试入口挂在最后一条助手消息 / 错误块上 */
  const retryableId =
    phase === 'error'
      ? [...items].reverse().find((it) => it.kind === 'error' || it.kind === 'message')?.id
      : undefined;

  /** 插入 @ 触发文件引用（/mention） */
  const insertAtSign = () => {
    const next = `${input}${input && !input.endsWith(' ') ? ' ' : ''}@`;
    setInput(next);
    updateFileTrigger(next, next.length);
    textareaRef.current?.focus();
  };

  /** 打开技能二级列表：读取当前智能体已同步的技能 */
  const openSkills = () => {
    if (!selectedId) return;
    setSkillOpen(true);
    setSkillLoading(true);
    setSkillItems([]);
    setSkillIndex(0);
    agentsApi
      .skills(selectedId, 'both')
      .then((res) => setSkillItems(res.skills))
      .catch(() => setSkillItems([]))
      .finally(() => setSkillLoading(false));
  };

  /** 选中技能：把调用指令写进输入框（CLI 无头模式不执行斜杠命令，用自然语言触发技能） */
  const applySkill = (skill: AgentSkillSummary | undefined) => {
    if (!skill) return;
    const prefix = input && !input.endsWith(' ') ? ' ' : '';
    const next = `${input}${prefix}请使用技能「${skill.name}」完成任务：`;
    setInput(next);
    setSkillOpen(false);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      el?.focus();
      el?.setSelectionRange(next.length, next.length);
    });
  };

  const runSlashAction = (action: AgentSlashAction | undefined) => {
    switch (action) {
      case 'model':
        focusSelect(modelSelectRef.current);
        break;
      case 'permission':
        focusSelect(permissionSelectRef.current);
        break;
      case 'folder':
        void pickFolder();
        break;
      case 'agent':
        focusSelect(agentSelectRef.current);
        break;
      case 'new':
        reset();
        break;
      case 'history':
        toggleHistory();
        break;
      case 'copy':
        copyLastAnswer();
        break;
      case 'stop':
        cancel();
        break;
      case 'file':
        insertAtSign();
        break;
      case 'skill':
        openSkills();
        break;
      default:
        break;
    }
  };

  // 斜杠命令来自当前智能体的选项：各 CLI 支持范围不同，只列该智能体支持的
  const slashCommands: AgentSlashCommand[] = options?.slashCommands ?? [];
  const slashQuery = /^\/(\S*)$/.exec(input)?.[1]?.toLowerCase() ?? null;
  const slashMatches =
    slashQuery === null
      ? []
      : slashCommands.filter(
          (cmd) =>
            cmd.id.toLowerCase().includes(slashQuery) ||
            cmd.description.toLowerCase().includes(slashQuery),
        );
  const slashOpen = !menuDismissed && slashQuery !== null && slashMatches.length > 0;
  const fileOpen = fileTrigger !== null && Boolean(cwd);

  const runSlash = (index: number) => {
    const cmd = slashMatches[Math.min(index, slashMatches.length - 1)];
    // 仅交互终端可用的命令不执行（保持菜单打开，避免误清空输入）
    if (!cmd || cmd.kind !== 'action') return;
    setInput('');
    setSlashIndex(0);
    setMenuDismissed(false);
    runSlashAction(cmd.action);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (skillOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (skillItems.length) setSkillIndex((i) => (i + 1) % skillItems.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (skillItems.length) setSkillIndex((i) => (i - 1 + skillItems.length) % skillItems.length);
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) || e.key === 'Tab') {
        e.preventDefault();
        if (skillItems.length) applySkill(skillItems[Math.min(skillIndex, skillItems.length - 1)]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSkillOpen(false);
        return;
      }
    }
    if (slashOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % slashMatches.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        runSlash(slashIndex);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuDismissed(true);
        return;
      }
    }
    if (fileOpen && fileItems.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setFileIndex((i) => (i + 1) % fileItems.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setFileIndex((i) => (i - 1 + fileItems.length) % fileItems.length);
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) || e.key === 'Tab') {
        e.preventDefault();
        applyFile(fileItems[Math.min(fileIndex, fileItems.length - 1)]);
        return;
      }
    }
    if (e.key === 'Escape' && fileOpen) {
      e.preventDefault();
      setFileTrigger(null);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      onSend();
    }
  };

  const modelItems = options?.models.items ?? [{ id: '', label: t('agent.followDefault') }];
  const allowCustom = options?.models.allowCustom ?? false;
  const modelInList = modelItems.some((m) => m.id === model);
  // 会话回填的模型可能不在当前列表里（自定义模型）：自动切到自定义输入框，避免显示与状态不一致
  const showCustomModel = customModel || (Boolean(model) && !modelInList && allowCustom);
  const modelValue = showCustomModel ? '__custom__' : modelInList ? model : '';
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
          items.map((item, index) => {
            const prev = index > 0 ? items[index - 1] : undefined;
            // 微信式：只在用户消息上方显示时间，且首条或与上一条间隔超过 5 分钟才显示
            const showTime =
              item.kind === 'user' && (!prev || item.at - prev.at >= TIME_SEP_GAP_MS);
            return (
              <Fragment key={item.id}>
                {showTime && (
                  <div className="agent-time-sep">
                    <span>{formatChatTime(item.at, t)}</span>
                  </div>
                )}
                <ChatItemView
                  item={item}
                  onCopy={copyMessage}
                  onEditUser={item.kind === 'user' ? editUserMessage : undefined}
                  onRetry={item.id === retryableId ? retryTurn : undefined}
                />
              </Fragment>
            );
          })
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
          {availableAgents.length > 0 ? (
            <label className="agent-compose-field agent-select-field" title={displayAgent?.path}>
              <span className={`agent-dot ${displayAgent?.available ? 'on' : ''}`} />
              <select
                ref={agentSelectRef}
                value={selectedId ?? ''}
                onChange={(e) => void switchAgent(e.target.value as AgentId)}
                disabled={running}
                title={t('agent.switchAgent')}
                aria-label={t('agent.switchAgent')}
              >
                {availableAgents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.displayName}
                    {a.version ? ` v${a.version}` : ''}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="agent-agent-chip" title={displayAgent?.path}>
              <span className={`agent-dot ${displayAgent?.available ? 'on' : ''}`} />
              {displayAgent?.displayName ?? t('nav.agent')}
            </span>
          )}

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
              ref={modelSelectRef}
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

          {showCustomModel && (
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
              ref={permissionSelectRef}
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
                <button
                  type="button"
                  className="agent-pending-thumb"
                  onClick={() => setPreviewImage(img)}
                  title={t('agent.viewImage')}
                  aria-label={t('agent.viewImage')}
                >
                  <img src={img.dataUrl} alt={img.name} />
                </button>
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
            textareaRef={textareaRef}
            value={input}
            minRows={1}
            maxHeight={200}
            placeholder={hasAgent ? t('agent.composerPlaceholder') : t('agent.composerNoAgent')}
            onChange={(e) => {
              const value = e.target.value;
              setInput(value);
              setMenuDismissed(false);
              setSlashIndex(0);
              setSkillOpen(false);
              updateFileTrigger(value, e.target.selectionStart ?? value.length);
            }}
            onSelect={(e) =>
              updateFileTrigger(e.currentTarget.value, e.currentTarget.selectionStart ?? 0)
            }
            onBlur={() => setFileTrigger(null)}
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

        {/* 技能二级列表：/skills 选中后从这里挑选要调用的技能 */}
        {skillOpen && (
          <div className="agent-menu-pop" role="listbox" aria-label={t('agent.skills')}>
            {skillLoading && <div className="agent-menu-empty">{t('common.loading')}</div>}
            {!skillLoading && skillItems.length === 0 && (
              <div className="agent-menu-empty">{t('agent.skillsEmpty')}</div>
            )}
            {skillItems.map((skill, i) => (
              <button
                key={skill.path}
                type="button"
                role="option"
                aria-selected={i === skillIndex}
                className={`agent-menu-item ${i === skillIndex ? 'active' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setSkillIndex(i)}
                onClick={() => applySkill(skill)}
                title={skill.path}
              >
                <span className="cmd">{skill.name}</span>
                <span className="hint">{skill.description}</span>
                <span className="tag">
                  {skill.source === 'user' ? t('agent.skillUser') : t('agent.skillProject')}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* 斜杠命令菜单：与 CLI 一致的 / 唤起体验 */}
        {slashOpen && (
          <div className="agent-menu-pop" role="listbox" aria-label={t('agent.commands')}>
            {slashMatches.map((cmd, i) => (
              <button
                key={cmd.id}
                type="button"
                role="option"
                aria-selected={i === slashIndex}
                aria-disabled={cmd.kind !== 'action'}
                disabled={cmd.kind !== 'action'}
                className={`agent-menu-item ${i === slashIndex ? 'active' : ''} ${
                  cmd.kind !== 'action' ? 'disabled' : ''
                }`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setSlashIndex(i)}
                onClick={() => runSlash(i)}
                title={cmd.kind !== 'action' ? t('agent.cliOnly') : undefined}
              >
                <span className="cmd">/{cmd.id}</span>
                <span className="hint">{cmd.description}</span>
                {cmd.kind !== 'action' && <span className="tag">{t('agent.cliOnlyTag')}</span>}
              </button>
            ))}
          </div>
        )}

        {/* @ 引用文件：光标在 @ 片段时弹出工作目录文件列表 */}
        {fileOpen && (
          <div className="agent-menu-pop" role="listbox" aria-label={t('agent.fileRef')}>
            {fileLoading && fileItems.length === 0 && (
              <div className="agent-menu-empty">{t('agent.fileRefLoading')}</div>
            )}
            {!fileLoading && fileItems.length === 0 && (
              <div className="agent-menu-empty">{t('agent.fileRefEmpty')}</div>
            )}
            {fileItems.map((file, i) => (
              <button
                key={file}
                type="button"
                role="option"
                aria-selected={i === fileIndex}
                className={`agent-menu-item ${i === fileIndex ? 'active' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setFileIndex(i)}
                onClick={() => applyFile(file)}
              >
                <span className="cmd">{file.split('/').pop()}</span>
                <span className="hint">{file}</span>
              </button>
            ))}
          </div>
        )}

        {/* 待发送图片大图预览：点击遮罩或按 Esc 关闭 */}
        {previewImage && (
          <div
            className="chat-image-lightbox"
            role="dialog"
            aria-label={t('agent.imagePreview')}
            onClick={() => setPreviewImage(null)}
          >
            <img src={previewImage.dataUrl} alt={previewImage.name} />
          </div>
        )}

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
