import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  Settings,
  Tool,
  ToolParam,
  ToolType,
  RiskLevel,
  Step,
  ToolBatchItem,
  PipelineStep,
  PreviewResult,
  ToolRunRecord,
} from '@workbench/shared';
import { api } from '../api/client';
import { useEntitySearch } from '../api/useSearch';
import { useToolRunning } from '../api/useToolRunning';
import { useToolBatch } from '../api/useToolBatch';
import { PathPickerInput } from '../components/PathPickerInput';
import { PipelineEditor } from '../components/PipelineEditor';
import { PreviewResultModal } from '../components/PreviewResultModal';
import { ToggleRow, CategoryInput } from '../components/ItemSettings';
import { AutoGrowTextarea } from '../components/AutoGrowTextarea';
import { ParamEditor } from '../components/runtime/ParamEditor';
import { ParamPromptModal } from '../components/runtime/ParamPromptModal';
import { loadToolParamValues, saveParamValues } from '../components/runtime/paramMemory';
import { CodeBlock } from '../components/markdown/CodeBlock';
import { OpenWithModal } from '../components/OpenWithModal';
import { RiskConfirmHost, useRiskConfirm } from '../components/RiskConfirmHost';
import { EntityPreviewModal } from '../components/preview/EntityPreviewModal';
import { RuntimeSyncModal } from '../components/runtime/RuntimeSyncModal';
import { RuntimePreview } from '../components/runtime/RuntimePreview';
import { BatchExecuteModal, userParamsOf } from '../components/runtime/BatchExecuteModal';
import { AppPicker } from '../components/AppPicker';
import { useFavoriteToggle, FavToggleButton, FavoriteGroup } from '../components/FavoriteSection';
import { CollapseAllButton } from '../components/CollapseAllButton';
import { FocusBanner } from '../components/FocusBanner';
import { useFocusFilter } from '../hooks/useFocusFilter';
import { useDragReorder } from '../components/useDragReorder';
import { appIdPlaceholder } from '../components/platform';
import { loadViewMode, saveViewMode, type ViewMode } from '../components/viewMode';
import { loadCollapsed, saveCollapsed } from '../components/collapseState';
import { groupByCategory, hasAnyCategory, sortByPinned } from '../components/grouping';
import { notify } from '../components/NoticeHost';
import { useI18n, translateSys } from '../i18n';
import {
  IconTools,
  IconCommand,
  IconFolder,
  IconSearch,
  IconPlus,
  IconExternal,
  IconEdit,
  IconTrash,
  IconInbox,
  IconClose,
  IconListView,
  IconCardView,
  IconPin,
  IconStar,
  IconChevronDown,
  IconTag,
  IconSort,
  IconGrip,
  IconLock,
  IconCopy,
  IconDownload,
  IconUpload,
  IconMore,
  IconBookmark,
  IconPlay,
  IconRocket,
  IconFile,
} from '../components/Icons';

const EMPTY_STEP: Step = {
  name: '',
  type: 'inline',
  command: '',
  shell: 'bash',
  timeout: 60,
  display: 'background',
  onFail: 'abort',
};

/** 批量执行取选中项中的最高风险等级 */
function maxRisk(risks: Array<RiskLevel | undefined>): RiskLevel {
  if (risks.includes('high')) return 'high';
  if (risks.includes('medium')) return 'medium';
  return 'low';
}

export function ToolsPage() {
  const { t: tr } = useI18n();
  const typeLabel = (type: ToolType) =>
    type === 'command' ? tr('tools.typeCommand') : type === 'file' ? tr('tools.typeFile')
      : type === 'bookmark' ? tr('tools.typeBookmark') : tr('tools.typeApp');
  const [tools, setTools] = useState<Tool[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Tool | null>(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<ViewMode>(() => loadViewMode('tools'));
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const [openWithFor, setOpenWithFor] = useState<{
    id: string;
    options: { label: string; command: string }[];
  } | null>(null);
  const { results, search, active, clear } = useEntitySearch('tool');
  const risk = useRiskConfirm();
  const { statuses: runningMap, refresh: refreshRunning } = useToolRunning();
  // 批量执行：服务端队列 + WS 进度
  const batch = useToolBatch();
  // 折叠状态：分类分组默认展开，用户可收起（记录已折叠的 key），按页面持久化
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => loadCollapsed('tools'));
  useEffect(() => {
    saveCollapsed('tools', collapsed);
  }, [collapsed]);
  const toggleCollapse = (key: string) =>
    setCollapsed((c) => ({ ...c, [key]: !c[key] }));
  // 收藏区展开状态（共享 hook）
  const [favOpen, setFavOpen] = useFavoriteToggle('tool');

  // ---- 拖拽排序（共享 hook）----
  const [sortMode, setSortMode] = useState(false);
  const [categoryOrder, setCategoryOrder] = useState<string[]>([]);
  const [settingsVersion, setSettingsVersion] = useState(0);
  const [syncFor, setSyncFor] = useState<Tool | null>(null);

  // ---- 导出 / 导入 ----
  const [showExport, setShowExport] = useState(false);
  const [exportSel, setExportSel] = useState<Set<string>>(new Set());
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState('');
  const [importMode, setImportMode] = useState<'file' | 'paste' | 'bookmarks'>('file');
  const importFileRef = useRef<HTMLInputElement>(null);
  const [toolbarMenuOpen, setToolbarMenuOpen] = useState(false);
  const [cardMenuFor, setCardMenuFor] = useState<string | null>(null);
  // 预览弹窗：当前预览的工具 id
  const [previewFor, setPreviewFor] = useState<string | null>(null);
  const [copyChoiceFor, setCopyChoiceFor] = useState<Tool | null>(null);
  // 批量删除模式：所有工具可选，勾选后底部删除条二次确认
  const [batchDeleteMode, setBatchDeleteMode] = useState(false);
  const [batchSel, setBatchSel] = useState<Set<string>>(new Set());
  // 批量分类模式（与批量删除互斥，共用勾选集合）
  const [batchCategoryMode, setBatchCategoryMode] = useState(false);
  const [batchCategoryInput, setBatchCategoryInput] = useState('');
  const [batchCategoryTouched, setBatchCategoryTouched] = useState(false);
  // 批量执行模式（与批量删除/分类互斥，共用勾选集合）
  const [batchExecuteMode, setBatchExecuteMode] = useState(false);
  // 批量执行待填参数的工具列表（非空即打开参数弹窗）
  const [batchExecList, setBatchExecList] = useState<Tool[] | null>(null);

  /** 读取分类顺序与设置版本（拖拽排序后分类顺序会写入 settings，需要重取） */
  const loadCategoryOrder = async () => {
    try {
      const st = await api.get<Settings>('/api/settings');
      setCategoryOrder(st.toolCategoryOrder ?? []);
      setSettingsVersion(st.settingsVersion ?? 0);
    } catch {
      /* 忽略 */
    }
  };

  useEffect(() => {
    void loadCategoryOrder();
  }, []);

  /** 结束排序：重新拉取工具与分类顺序，让新顺序立即生效（否则本地仍是旧 sortOrder） */
  const exitSortMode = () => {
    setSortMode(false);
    void load();
    void loadCategoryOrder();
  };

  const load = async () => {
    try {
      setTools(await api.get<Tool[]>('/api/tools'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const openCreate = () => { setEditing(null); setShowForm(true); };
  const openEdit = (t: Tool) => { setEditing(t); setShowForm(true); };

  /** 提取工具的可分享配置（去掉 id / 时间戳 / 运行时状态） */
  const toolPayload = (t: Tool, name = t.name) => ({
    name,
    description: t.description,
    aliases: t.aliases,
    type: t.type,
    ...(t.command ? { command: {
      start: t.command.start,
      stop: t.command.stop,
      healthChecks: t.command.healthChecks,
      params: t.command.params,
    } } : {}),
    ...(t.file ? { file: t.file } : {}),
    ...(t.app ? { app: t.app } : {}),
    ...(t.bookmark ? { bookmark: t.bookmark } : {}),
    ...(t.risk ? { risk: t.risk } : {}),
    pinned: t.pinned ?? false,
    favorite: t.favorite ?? false,
    category: t.category,
  });

  /** 书签复制：弹窗选择「复制 URL」或「创建备份工具」 */
  const handleCopy = (t: Tool) => {
    if (t.type === 'bookmark') { setCopyChoiceFor(t); return; }
    void doCopyTool(t);
  };

  /** 复制书签 URL 到剪贴板 */
  const copyBookmarkUrl = async (t: Tool) => {
    const url = t.bookmark?.url ?? '';
    try {
      await navigator.clipboard.writeText(url);
      notify(tr('tools.copiedUrlToast'), 'success');
    } catch {
      // 剪贴板 API 不可用时回退到 execCommand
      const el = document.createElement('textarea');
      el.value = url;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
      notify(tr('tools.copiedUrlToast'), 'success');
    }
    setCopyChoiceFor(null);
  };

  /** 完整复制配置，名称加 backup 后缀，副本追加到列表末尾 */
  const doCopyTool = async (t: Tool) => {
    const name = `${t.name} ${tr('tools.copySuffix')}`;
    try {
      await api.post('/api/tools', { ...toolPayload(t, name), pinned: false, favorite: false });
      notify(tr('tools.copiedToast', { name }), 'success');
      void load();
    } catch (e) {
      notify(tr('common.opFailed', { message: (e as Error).message }), 'error');
    }
  };

  /** 导出：把勾选工具写成 JSON 文件 */
  const doExport = () => {
    // 按分类分组顺序导出，与弹窗展示顺序一致
    const selected = exportGroups.flatMap((g) => g.items).filter((t) => exportSel.has(t.id));
    if (selected.length === 0) { notify(tr('tools.noSelection'), 'warning'); return; }
    const doc = {
      format: 'workbench-tools',
      version: 1,
      exportedAt: new Date().toISOString(),
      tools: selected.map((t) => toolPayload(t)),
    };
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `workbench-tools-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setShowExport(false);
    notify(tr('tools.exportSuccess', { count: selected.length }), 'success');
  };

  /** 解析浏览器导出的书签 HTML（Netscape Bookmark File 格式） */
  const parseBookmarksHtml = (html: string): { name: string; url: string; folder?: string }[] => {
    const out: { name: string; url: string; folder?: string }[] = [];
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const seen = new Set<string>();
    // 用 A[HREF] 抓取全部书签，文件夹信息从最近父级 H3 取
    doc.querySelectorAll('a[href]').forEach((a) => {
      const url = a.getAttribute('href') ?? '';
      if (!/^https?:\/\//i.test(url) || seen.has(url)) return;
      seen.add(url);
      const name = (a.textContent ?? '').trim() || url;
      let folder: string | undefined;
      const parent = a.closest('dl');
      const h3 = parent?.parentElement?.querySelector('h3');
      if (h3?.textContent?.trim()) folder = h3.textContent.trim();
      out.push({ name, url, folder });
    });
    return out;
  };

  /** 导入浏览器书签 HTML：解析后批量创建书签工具 */
  const doImportBookmarks = async () => {
    if (!importText.trim()) { notify(tr('tools.invalidFormat'), 'error'); return; }
    const items = parseBookmarksHtml(importText);
    if (items.length === 0) { notify(tr('tools.invalidFormat'), 'error'); return; }
    const existing = new Set(tools.map((t) => t.name));
    let count = 0;
    try {
      for (const item of items) {
        let name = item.name;
        let n = 2;
        while (existing.has(name)) name = `${item.name} ${tr('tools.copySuffix')} ${n++}`;
        existing.add(name);
        await api.post('/api/tools', {
          name,
          description: item.folder ?? '',
          type: 'bookmark',
          bookmark: { url: item.url, folder: item.folder, browser: 'browser' },
          pinned: false,
          favorite: false,
        });
        count += 1;
      }
      setShowImport(false);
      setImportText('');
      notify(tr('tools.importSuccess', { count }), 'success');
      void load();
    } catch (e) {
      notify(tr('tools.importFail', { message: (e as Error).message }), 'error');
    }
  };

  /** 导入：解析文本/文件，批量创建工具；重名自动加后缀 */
  const doImport = async () => {
    let parsed: { tools?: unknown[] } | unknown[];
    try {
      parsed = JSON.parse(importText);
    } catch {
      notify(tr('tools.invalidFormat'), 'error');
      return;
    }
    const list = Array.isArray(parsed) ? parsed : (parsed as { tools?: unknown[] })?.tools;
    if (!Array.isArray(list) || list.length === 0) {
      notify(tr('tools.invalidFormat'), 'error');
      return;
    }
    const existing = new Set(tools.map((t) => t.name));
    let count = 0;
    try {
      for (const raw of list) {
        const item = raw as Partial<Tool>;
        if (!item?.name || !item?.type) continue;
        let name = item.name;
        let n = 2;
        while (existing.has(name)) name = `${item.name} ${tr('tools.copySuffix')} ${n++}`;
        existing.add(name);
        await api.post('/api/tools', toolPayload(item as Tool, name));
        count += 1;
      }
      setShowImport(false);
      setImportText('');
      notify(tr('tools.importSuccess', { count }), 'success');
      void load();
    } catch (e) {
      notify(tr('tools.importFail', { message: (e as Error).message }), 'error');
    }
  };

  const openExport = () => {
    setExportSel(new Set(tools.map((t) => t.id)));
    setShowExport(true);
  };
  const toggleView = (v: ViewMode) => { setView(v); saveViewMode('tools', v); };
  const openSearch = () => { setSearchOpen(true); setTimeout(() => searchRef.current?.focus(), 0); };
  const closeSearch = () => { clear(); setSearchOpen(false); };

  const [promptFor, setPromptFor] = useState<Tool | null>(null);
  // 命令类工具真实执行状态（execute 返回 runId 后轮询）
  const [runStatus, setRunStatus] = useState<Record<string, ToolRunRecord>>({});
  // 执行失败弹窗（展示失败原因与参数替换后的脚本）
  const [execError, setExecError] = useState<{ toolName: string; message: string; script?: string } | null>(null);

  /** 轮询命令类工具的真实执行结果，直到进程退出（成功/失败） */
  const pollRun = (toolId: string, runId: string, toolName: string, openError = true) => {
    const startedAt = Date.now();
    // 前 30 秒高频（短脚本），之后降频（长驻服务），避免无谓请求
    const nextInterval = () => (Date.now() - startedAt < 30_000 ? 2000 : 10000);
    const tick = async () => {
      try {
        const rec = await api.get<ToolRunRecord>(`/api/tools/runs/${runId}`, { noRetry: true });
        setRunStatus((prev) => ({ ...prev, [toolId]: rec }));
        if (rec.status === 'running') {
          setTimeout(() => void tick(), nextInterval());
          return;
        }
        if (rec.status === 'failed') {
          const msg = translateSys(rec.error ?? '') || tr('tools.execFailedStatus');
          notify(`${rec.toolName}: ${tr('tools.execFailedStatus')}`, 'error');
          if (openError) setExecError({ toolName: rec.toolName, message: msg, script: rec.script });
        } else {
          notify(`${rec.toolName}: ${tr('tools.execSucceeded')}`, 'success');
        }
      } catch {
        // 记录已过期或服务重启：停止轮询
      }
    };
    setRunStatus((prev) => ({
      ...prev,
      [toolId]: {
        id: runId,
        toolId,
        toolName,
        status: 'running',
        startedAt: Date.now(),
      },
    }));
    setTimeout(() => void tick(), 1000);
  };

  const executeToolNow = async (t: Tool, args?: Record<string, string>) => {
    // app 类型已在运行时不重复打开
    if (t.type === 'app' && runningMap[t.id]) return;
    try {
      const res = await api.post<{
        ok: boolean;
        message: string;
        needsOpenWith?: boolean;
        openWithOptions?: { label: string; command: string }[];
        runId?: string;
        script?: string;
      }>(`/api/tools/${t.id}/execute`, args ? { args } : undefined, { noRetry: true });
      if (res.needsOpenWith && res.openWithOptions) {
        setOpenWithFor({ id: t.id, options: res.openWithOptions });
      }
      // 执行结果必须可见：成功/失败都提示，不再静默
      if (res.ok === false) {
        const msg = translateSys(res.message) || res.message;
        notify(`${t.name}: ${msg}`, 'error');
        setExecError({ toolName: t.name, message: msg, script: res.script });
      } else if (res.runId) {
        // 命令类：启动成功不等于执行完成，以真实退出状态为准
        notify(`${t.name}: ${tr('tools.execRunning')}`, 'info');
        pollRun(t.id, res.runId, t.name);
      } else if (t.type === 'command' || t.type === 'bookmark') {
        notify(`${t.name}: ${translateSys(res.message) || res.message}`, 'success');
      }
      // app 打开后稍等再查状态（应用启动需要时间），随后周期性轮询会持续校正
      if (t.type === 'app') {
        setTimeout(() => void refreshRunning(), 1200);
        setTimeout(() => void refreshRunning(), 3500);
      }
    } catch (e) {
      alert(tr('common.execFailed', { message: (e as Error).message }));
    }
  };

  /** 执行前风险确认（§6.1 全局规范）：仅命令类工具需要，打开文件/应用/书签直接执行 */
  const doExecute = (t: Tool, args?: Record<string, string>) => {
    if (t.type !== 'command') {
      void executeToolNow(t, args);
      return;
    }
    risk.ask({
      name: t.name,
      risk: t.risk,
      detail: tr('search.entity.tool'),
      onConfirm: () => executeToolNow(t, args),
    });
  };

  const handleExecute = (t: Tool) => {
    const ask = (t.command?.params ?? []).filter((p) => p.mode === 'user');
    if (t.type === 'command' && ask.length) {
      setPromptFor(t);
      return;
    }
    void doExecute(t);
  };

  /** 快捷切换置顶：已置顶则取消，否则置顶 */
  const handleTogglePin = async (t: Tool) => {
    try {
      await api.put(`/api/tools/${t.id}`, { pinned: !t.pinned });
      await load();
    } catch (e) {
      alert(tr('common.opFailed', { message: (e as Error).message }));
    }
  };

  const handleDelete = async (t: Tool) => {
    if (!confirm(tr('common.confirmDeleteTool', { name: t.name }))) return;
    await api.del(`/api/tools/${t.id}`);
    await load();
  };

  // 进入/退出批量模式时保持当前滚动视角，避免列表因布局变化跳回
  const scrollSnapshotRef = useRef<number | null>(null);
  const captureScroll = () => {
    const el = document.querySelector<HTMLElement>('.content');
    scrollSnapshotRef.current = el ? el.scrollTop : null;
  };
  useLayoutEffect(() => {
    const top = scrollSnapshotRef.current;
    const el = document.querySelector<HTMLElement>('.content');
    if (el && top != null) el.scrollTop = top;
    scrollSnapshotRef.current = null;
  }, [batchDeleteMode, batchCategoryMode, batchExecuteMode]);

  /** 进入批量删除模式（退出排序模式） */
  const enterBatchDelete = () => {
    captureScroll();
    setSortMode(false);
    setBatchCategoryMode(false);
    setBatchSel(new Set());
    setBatchDeleteMode(true);
  };

  const exitBatchDelete = () => {
    captureScroll();
    setBatchDeleteMode(false);
    setBatchSel(new Set());
  };

  /** 进入批量分类模式（退出排序模式）；与批量删除共用勾选集合 */
  const enterBatchCategory = () => {
    captureScroll();
    setSortMode(false);
    setBatchDeleteMode(false);
    setBatchSel(new Set());
    setBatchCategoryInput('');
    setBatchCategoryTouched(false);
    setBatchCategoryMode(true);
  };

  const exitBatchCategory = () => {
    captureScroll();
    setBatchCategoryMode(false);
    setBatchSel(new Set());
  };

  /** 进入批量执行模式（退出排序/删除/分类模式） */
  const enterBatchExecute = () => {
    captureScroll();
    setSortMode(false);
    setBatchDeleteMode(false);
    setBatchCategoryMode(false);
    setBatchSel(new Set());
    setBatchExecuteMode(true);
  };

  const exitBatchExecute = () => {
    captureScroll();
    setBatchExecuteMode(false);
    setBatchSel(new Set());
  };

  /** 提交批量执行：服务端队列 + 全局并发上限，进度经 WS 回推 */
  const runBatchExecute = async (
    list: Tool[],
    argsByTool: Record<string, Record<string, string>>,
  ) => {
    const items: ToolBatchItem[] = list.map((t) => {
      const args = argsByTool[t.id];
      return args && Object.keys(args).length > 0 ? { id: t.id, args } : { id: t.id };
    });
    const names = Object.fromEntries(list.map((t) => [t.id, t.name]));
    exitBatchExecute();
    try {
      const summary = await batch.start(items, names);
      const failNames = Object.keys(summary.failures).map((id) => names[id] ?? id);
      if (summary.fail === 0 && summary.cancelled === 0) {
        notify(tr('tools.batchExecDone', { count: summary.ok }), 'success');
      } else {
        let msg = tr('tools.batchExecPartial', { ok: summary.ok, fail: summary.fail });
        if (summary.cancelled > 0) {
          msg += ` · ${tr('tools.batchExecCancelled', { count: summary.cancelled })}`;
        }
        if (failNames.length > 0) {
          msg += ` · ${tr('tools.batchExecFailList', { list: failNames.join(', ') })}`;
        }
        notify(msg, 'warning');
      }
      // 批量项启动成功不等于执行完成：按 runId 轮询真实退出状态
      for (const [id, runId] of Object.entries(summary.runIds)) {
        pollRun(id, runId, names[id] ?? id, false);
      }
      // app 打开后稍等再查状态，随后周期性轮询会持续校正
      if (list.some((t) => t.type === 'app')) {
        setTimeout(() => void refreshRunning(), 1200);
        setTimeout(() => void refreshRunning(), 3500);
      }
    } catch (e) {
      notify(tr('common.opFailed', { message: (e as Error).message }), 'error');
    }
  };

  /** 批量执行前统一确认（仅命令类需要；风险取命令类中最高级） */
  const confirmBatchExecute = (
    list: Tool[],
    argsByTool: Record<string, Record<string, string>>,
  ) => {
    const commands = list.filter((t) => t.type === 'command');
    if (commands.length === 0) {
      void runBatchExecute(list, argsByTool);
      return;
    }
    risk.ask({
      name: tr('tools.batchExecute'),
      risk: maxRisk(commands.map((t) => t.risk)),
      detail: tr('tools.batchExecuteAction', { count: list.length }),
      onConfirm: () => runBatchExecute(list, argsByTool),
    });
  };

  /** 点击「执行选中」：有需填参数的工具则先弹窗收集，否则直接提交 */
  const startBatchExecute = () => {
    if (batch.running) return;
    const list = [...batchSel]
      .map((id) => tools.find((t) => t.id === id))
      .filter((t): t is Tool => Boolean(t));
    if (list.length === 0) return;
    if (list.some((t) => userParamsOf(t).length > 0)) {
      setBatchExecList(list);
    } else {
      confirmBatchExecute(list, {});
    }
  };

  /** 批量分类默认值：按勾选顺序取第一个有分类的工具，用其分类名作默认值 */
  const firstSelectedCategory =
    [...batchSel]
      .map((id) => tools.find((t) => t.id === id)?.category)
      .find(Boolean) ?? '';
  const batchCategoryValue = batchCategoryTouched ? batchCategoryInput : firstSelectedCategory;
  /** 批量删除/分类/执行共用选择态 */
  const batchMode = batchDeleteMode || batchCategoryMode || batchExecuteMode;

  /** 批量分类：对勾选工具统一设置分类（无分类→新增，有分类→修改） */
  const executeBatchCategory = async () => {
    const name = batchCategoryValue.trim();
    if (batchSel.size === 0 || !name) return;
    const ids = [...batchSel];
    try {
      for (const id of ids) await api.put(`/api/tools/${id}`, { category: name });
      exitBatchCategory();
      notify(tr('tools.batchCategorized', { count: ids.length, category: name }), 'success');
      await load();
    } catch (e) {
      alert(tr('common.opFailed', { message: (e as Error).message }));
    }
  };

  const toggleBatchSel = (id: string) => {
    setBatchSel((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  /** 分类全选/取消全选：把该分组内所有工具一次性加入或移出勾选集合 */
  const toggleGroupSel = (ids: string[], select: boolean) => {
    setBatchSel((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (select) next.add(id); else next.delete(id);
      }
      return next;
    });
  };

  /** 批量删除确认后执行 */
  const executeBatchDelete = async () => {
    const ids = [...batchSel];
    if (ids.length === 0) return;
    if (!confirm(tr('common.confirmBatchDelete', { count: ids.length }))) return;
    try {
      for (const id of ids) await api.del(`/api/tools/${id}`);
      exitBatchDelete();
      notify(tr('tools.batchDeleted', { count: ids.length }), 'success');
      await load();
    } catch (e) {
      alert(tr('common.opFailed', { message: (e as Error).message }));
    }
  };

  // 无分类时也要让置顶项排最前
  const filtered = sortByPinned(
    active ? tools.filter((t) => results.some((r) => r.kind === 'tool' && r.id === t.id)) : tools,
  );
  // 查找页 ?focus=<id>：只展示单条，跳过收藏/分类/拖拽
  const focus = useFocusFilter(tools, { loading });

  const baseGroups = groupByCategory(filtered, {
    categoryOrder,
    respectPinned: !sortMode,
    uncategorizedLabel: tr('item.uncategorized'),
  });
  // 导出弹窗按分类分组（顺序与列表一致，忽略搜索过滤）
  const exportGroups = groupByCategory(sortByPinned(tools), {
    categoryOrder,
    uncategorizedLabel: tr('item.uncategorized'),
  });
  /** 导出：分类级全选/取消全选 */
  const toggleExportGroup = (ids: string[], select: boolean) => {
    setExportSel((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (select) next.add(id); else next.delete(id);
      }
      return next;
    });
  };
  const { groups, itemProps, groupProps, reset: resetDrag } = useDragReorder<Tool>({
    kind: 'tool',
    baseGroups,
    sortMode,
    onError: (msg) => alert(tr('common.saveOrderFailed', { message: msg })),
  });
  // 最后一个仍展开的分组：添加卡片跟随它，保持网格连续排列
  const lastExpandedKey = groups.filter((g) => !collapsed[g.key]).pop()?.key ?? null;
  // 全部折叠/展开：以当前可见分组为准
  const allGroupsCollapsed = groups.length > 0 && groups.every((g) => collapsed[g.key]);
  const toggleAllGroups = () => {
    if (allGroupsCollapsed) {
      setCollapsed({});
    } else {
      setCollapsed(Object.fromEntries(groups.map((g) => [g.key, true])));
    }
  };


  const toolIcon = (t: Tool) => {
    if (t.app?.icon) return <img src={t.app.icon} style={{ width: 20, height: 20 }} alt="" />;
    const Icon = t.type === 'command' ? IconCommand : t.type === 'file' ? IconFolder
      : t.type === 'bookmark' ? IconBookmark : IconTools;
    return <Icon size={20} />;
  };
  const displayName = (t: Tool) => t.app?.displayName ?? t.name;

  /** 操作按钮文案：命令=执行，应用=启动，文件/书签=打开 */
  const actionLabel = (t: Tool, running: boolean) => {
    if (t.type === 'command') return running ? tr('common.executeDone') : tr('common.execute');
    if (t.type === 'app') return running ? tr('common.opened') : tr('common.start');
    return running ? tr('common.opened') : tr('common.open');
  };

  /** 操作按钮图标：执行=播放，启动=火箭，打开=外链（与文案一一对应） */
  const actionIcon = (t: Tool) => {
    if (t.type === 'command') return <IconPlay size={14} />;
    if (t.type === 'app') return <IconRocket size={14} />;
    return <IconExternal size={14} />;
  };

  const riskLabel = (r: RiskLevel) =>
    r === 'high' ? tr('tools.riskHigh') : r === 'medium' ? tr('tools.riskMedium') : tr('tools.riskLow');

  /** 危险程度标识：未设置则不渲染 */
  const riskBadge = (t: Tool) => {
    if (!t.risk) return null;
    return (
      <span className={`flag flag-risk risk-${t.risk}`} title={`${tr('tools.riskLabel')}: ${riskLabel(t.risk)}`}>
        <span className="risk-dot" /> {riskLabel(t.risk)}
      </span>
    );
  };

  /** 已个性化工具显示锁标；全局版本比锁定时更新时提示可查看差异 */
  const runtimeBadge = (t: Tool) => {
    const ov = t.runtimeOverride;
    if (!ov?.locked) return null;
    const stale = Boolean(t.runtimeStatus?.settingsChanged) || (ov.basedOn?.settingsVersion ?? 0) < settingsVersion;
    const scriptChanged = Boolean(t.runtimeStatus?.scriptChanged);
    const date = new Date(ov.lockedAt).toLocaleDateString();
    const title = `${tr('tools.lockDate', { date })}${scriptChanged ? ` · ${tr('tools.scriptChanged')}` : ''}`;
    return (
      <button
        className={`flag flag-lock ${stale || scriptChanged ? 'stale' : ''}`}
        title={title}
        onClick={(e) => { e.stopPropagation(); setSyncFor(t); }}
      >
        <IconLock size={11} />
        {scriptChanged ? tr('tools.scriptChanged') : stale ? tr('tools.settingsChanged') : tr('tools.lockBadge')}
      </button>
    );
  };

  /** 命令类工具真实执行状态标识 */
  const execBadge = (t: Tool) => {
    const run = runStatus[t.id];
    if (!run) return null;
    if (run.status === 'running') {
      return <span className="flag flag-running">{tr('tools.execRunning')}</span>;
    }
    if (run.status === 'failed') {
      return <span className="flag flag-error">{tr('tools.execFailedStatus')}</span>;
    }
    return <span className="flag">{tr('tools.execSucceeded')}</span>;
  };

  const favorites = sortByPinned(tools.filter((t) => t.favorite));

  // 添加卡片：卡片模式为网格项（跟随最后一张），列表模式为底部整行
  const addTile = active ? null : view === 'card' ? (
    <button className="add-tile add-tile-cell" onClick={openCreate} key="__add__">
      <span className="add-tile-icon"><IconPlus size={24} /></span>
      <span>{tr('tools.addTitle')}</span>
      <small>{tr('tools.addDesc')}</small>
    </button>
  ) : (
    <button className="add-tile add-tile-inline" onClick={openCreate} key="__add__">
      <span className="add-tile-icon"><IconPlus size={22} /></span>
      <span>{tr('tools.addTitle')}</span>
    </button>
  );

  const renderToolCard = (t: Tool, groupKey = '') => {
    const running = Boolean(runningMap[t.id]);
    const disabled = running;
    const dp = itemProps(t.id, groupKey);
    const selected = batchSel.has(t.id);
    return (
      <div
        className={[
          'card',
          disabled ? 'card-running st-running' : 'card-clickable',
          t.pinned ? 'card-pinned' : '',
          sortMode ? 'sortable' : '',
          batchMode ? 'batch-selectable' : '',
          batchMode && selected ? 'batch-selected' : '',
          dp.over ? 'drag-over' : '',
        ].filter(Boolean).join(' ')}
        key={`c-${t.id}`}
        title={sortMode ? tr('modules.dragSort') : batchMode ? tr('tools.batchSelectHint') : tr('tools.clickToOpen')}
        onClick={batchMode ? () => toggleBatchSel(t.id) : sortMode ? undefined : () => setPreviewFor(t.id)}
        draggable={dp.draggable}
        onDragStart={dp.onDragStart}
        onDragOver={dp.onDragOver}
        onDrop={dp.onDrop}
        onDragEnd={dp.onDragEnd}
      >
        {batchMode && (
          <input
            type="checkbox"
            className="batch-check"
            checked={selected}
            onChange={() => toggleBatchSel(t.id)}
            onClick={(e) => e.stopPropagation()}
            aria-label={t.name}
          />
        )}
        <div className={`card-tools ${cardMenuFor === t.id ? 'menu-open' : ''}`} onClick={(e) => e.stopPropagation()}>
          <div className="menu-anchor">
            <button
              className={`card-tool ${cardMenuFor === t.id ? 'active' : ''}`}
              onClick={() => setCardMenuFor((v) => (v === t.id ? null : t.id))}
              title={tr('common.more')}
              aria-expanded={cardMenuFor === t.id}
            >
              <IconMore size={15} />
            </button>
            {cardMenuFor === t.id && (
              <>
                <div className="menu-backdrop" onClick={() => setCardMenuFor(null)} />
                <div className="dropdown-menu">
                  <button onClick={() => { setCardMenuFor(null); handleTogglePin(t); }}>
                    <IconPin size={16} /> {t.pinned ? tr('common.unpin') : tr('common.pin')}
                  </button>
                  <button onClick={() => { setCardMenuFor(null); handleCopy(t); }}>
                    <IconCopy size={16} /> {tr('tools.copyTitle')}
                  </button>
                  <button onClick={() => { setCardMenuFor(null); openEdit(t); }}>
                    <IconEdit size={16} /> {tr('common.edit')}
                  </button>
                  <button onClick={() => { setCardMenuFor(null); setPreviewFor(t.id); }}>
                    <IconFile size={16} /> {tr('preview.action')}
                  </button>
                  <div className="dropdown-sep" />
                  <button className="danger" onClick={() => { setCardMenuFor(null); handleDelete(t); }}>
                    <IconTrash size={16} /> {tr('common.delete')}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
        <div className="card-header">
          <div className={`card-icon ${running ? 'has-running' : ''}`}>
            {toolIcon(t)}
            {running && <span className="status-dot running" title={tr('status.running')} />}
          </div>
          <span className="card-title">{displayName(t)}</span>
        </div>
        <div className="card-desc">{t.description || tr('common.noDescription')}</div>
        <div className="card-foot">
          <span className="card-meta">
            <span className="type-chip">{typeLabel(t.type)}</span>
            {active && t.category && (
              <span className="cat-chip" title={t.category}>
                <IconTag size={11} />{t.category}
              </span>
            )}
            {running && <span className="flag flag-running">{tr('status.running')}</span>}
            {runtimeBadge(t)}
            {riskBadge(t)}
            {execBadge(t)}
            {t.favorite && <span className="flag flag-fav" title={tr('common.favorite')}><IconStar size={12} />{tr('common.favorite')}</span>}
          </span>
          <div className="card-actions" onClick={(e) => e.stopPropagation()}>
            <button className="btn small secondary" onClick={() => handleExecute(t)} disabled={disabled}>
              {actionIcon(t)} {actionLabel(t, running)}
            </button>
          </div>
        </div>
      </div>
    );
  };

  const renderToolRow = (t: Tool, groupKey = '') => {
    const running = Boolean(runningMap[t.id]);
    const disabled = running;
    const dp = itemProps(t.id, groupKey);
    const selected = batchSel.has(t.id);
    return (
      <div
        className={[
          'list-row',
          disabled ? 'st-running' : 'list-clickable',
          t.pinned ? 'row-pinned' : '',
          sortMode ? 'sortable' : '',
          batchMode ? 'batch-selectable' : '',
          batchMode && selected ? 'batch-selected' : '',
          dp.over ? 'drag-over' : '',
        ].filter(Boolean).join(' ')}
        key={`r-${t.id}`}
        title={sortMode ? tr('modules.dragSort') : batchMode ? tr('tools.batchSelectHint') : tr('tools.clickToOpen')}
        onClick={batchMode ? () => toggleBatchSel(t.id) : sortMode ? undefined : () => setPreviewFor(t.id)}
        draggable={dp.draggable}
        onDragStart={dp.onDragStart}
        onDragOver={dp.onDragOver}
        onDrop={dp.onDrop}
        onDragEnd={dp.onDragEnd}
      >
        {batchMode && (
          <input
            type="checkbox"
            className="batch-check"
            checked={selected}
            onChange={() => toggleBatchSel(t.id)}
            onClick={(e) => e.stopPropagation()}
            aria-label={t.name}
          />
        )}
        <div className={`list-icon ${running ? 'has-running' : ''}`}>
          {toolIcon(t)}
          {running && <span className="status-dot running" title={tr('status.running')} />}
        </div>
        <div className="list-main">
          <div className="list-name">
            {displayName(t)} <span className="badge">{typeLabel(t.type)}</span>
            {active && t.category && (
              <span className="cat-chip" title={t.category}>
                <IconTag size={11} />{t.category}
              </span>
            )}
            {running && <span className="flag flag-running">{tr('status.running')}</span>}
            {runtimeBadge(t)}
            {riskBadge(t)}
            {execBadge(t)}
            {t.favorite && <IconStar size={13} className="inline-star" />}
          </div>
          <div className="list-desc">{t.description || tr('common.noDescription')}</div>
        </div>
        <div className="list-actions" onClick={(e) => e.stopPropagation()}>
          <button className="btn small secondary" onClick={() => handleExecute(t)} disabled={disabled}>
            {actionIcon(t)} {actionLabel(t, running)}
          </button>
          <span className="list-tools">
            <button
              className={`card-tool pin ${t.pinned ? 'active' : ''}`}
              onClick={() => handleTogglePin(t)}
              title={t.pinned ? tr('common.unpin') : tr('common.pin')}
            >
              <IconPin size={15} />
            </button>
            <button className="card-tool" onClick={() => handleCopy(t)} title={tr('tools.copyTitle')}><IconCopy size={15} /></button>
            <button className="card-tool" onClick={() => openEdit(t)} title={tr('common.edit')}><IconEdit size={15} /></button>
            <button className="card-tool" onClick={() => setPreviewFor(t.id)} title={tr('preview.action')}><IconFile size={15} /></button>
            <button className="card-tool danger" onClick={() => handleDelete(t)} title={tr('common.delete')}><IconTrash size={15} /></button>
          </span>
        </div>
      </div>
    );
  };

  return (
    <div className={batchMode ? 'batch-mode' : undefined}>
      <div className="toolbar">
        <button className="btn small toolbar-create" onClick={openCreate}>
          <IconPlus size={16} /> {tr('tools.addTitle')}
        </button>
        <div className="toolbar-spacer" />
        <div className={`search-inline ${searchOpen ? 'open' : ''}`}>
          {searchOpen ? (
            <>
              <IconSearch size={18} />
              <input
                ref={searchRef}
                className="search-input"
                placeholder={tr('common.searchPlaceholder')}
                onChange={(e) => search(e.target.value)}
                onBlur={() => { if (!searchRef.current?.value) closeSearch(); }}
              />
              <button className="search-close" onClick={closeSearch} title={tr('common.closeSearch')}>
                <IconClose size={16} />
              </button>
            </>
          ) : (
            <button className="icon-btn" onClick={openSearch} title={tr('common.search')}>
              <IconSearch size={18} />
            </button>
          )}
        </div>
        <FavToggleButton
          count={favorites.length}
          open={favOpen}
          onToggle={() => setFavOpen((v) => !v)}
        />
        <CollapseAllButton
          allCollapsed={allGroupsCollapsed}
          disabled={!hasAnyCategory(filtered) || groups.length === 0 || sortMode || focus.active}
          onToggle={toggleAllGroups}
        />
        <div className="view-toggle" title={tr('common.toggleView')}>
          <button className={view === 'card' ? 'active' : ''} onClick={() => toggleView('card')} title={tr('common.cardView')}><IconCardView size={17} /></button>
          <button className={view === 'list' ? 'active' : ''} onClick={() => toggleView('list')} title={tr('common.listView')}><IconListView size={17} /></button>
        </div>
        <div className="menu-anchor">
          <button
            className={`icon-btn ${toolbarMenuOpen ? 'active-sort' : ''}`}
            onClick={() => { setToolbarMenuOpen((v) => !v); setCardMenuFor(null); }}
            title={tr('common.more')}
            aria-expanded={toolbarMenuOpen}
          >
            <IconMore size={18} />
          </button>
          {toolbarMenuOpen && (
            <>
              <div className="menu-backdrop" onClick={() => setToolbarMenuOpen(false)} />
              <div className="dropdown-menu">
                <button onClick={() => { setToolbarMenuOpen(false); openExport(); }} disabled={tools.length === 0}>
                  <IconDownload size={16} /> {tr('tools.exportTitle')}
                </button>
                <button onClick={() => { setToolbarMenuOpen(false); setShowImport(true); }}>
                  <IconUpload size={16} /> {tr('tools.importTitle')}
                </button>
                <div className="dropdown-sep" />
                <button
                  className={sortMode ? 'active' : ''}
                  onClick={() => { setToolbarMenuOpen(false); sortMode ? exitSortMode() : setSortMode(true); }}
                  disabled={active || focus.active || filtered.length < 2}
                >
                  <IconSort size={16} /> {sortMode ? tr('common.finishSort') : tr('common.reorder')}
                </button>
                <div className="dropdown-sep" />
                <button
                  className={batchExecuteMode ? 'active' : ''}
                  onClick={() => { setToolbarMenuOpen(false); batchExecuteMode ? exitBatchExecute() : enterBatchExecute(); }}
                  disabled={tools.length === 0}
                >
                  <IconPlay size={16} /> {batchExecuteMode ? tr('tools.batchExecuteExit') : tr('tools.batchExecute')}
                </button>
                <button
                  className={batchCategoryMode ? 'active' : ''}
                  onClick={() => { setToolbarMenuOpen(false); batchCategoryMode ? exitBatchCategory() : enterBatchCategory(); }}
                  disabled={tools.length === 0}
                >
                  <IconTag size={16} /> {batchCategoryMode ? tr('tools.batchCategoryExit') : tr('tools.batchCategory')}
                </button>
                <button
                  className={`danger ${batchDeleteMode ? 'active' : ''}`}
                  onClick={() => { setToolbarMenuOpen(false); batchDeleteMode ? exitBatchDelete() : enterBatchDelete(); }}
                  disabled={tools.length === 0}
                >
                  <IconTrash size={16} /> {batchDeleteMode ? tr('tools.batchDeleteExit') : tr('tools.batchDelete')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {focus.focusId && (
        <FocusBanner name={focus.focused?.name} missing={focus.missing} onClear={focus.clear} />
      )}

      {focus.active ? (
        <div className={view === 'card' ? 'grid' : 'list-view'}>
          {focus.items.map((t) => (view === 'card' ? renderToolCard(t) : renderToolRow(t)))}
        </div>
      ) : loading ? (
        <div className="empty">
          <div className="empty-icon"><IconTools size={28} /></div>
          <div className="empty-title">{tr('common.loading')}</div>
        </div>
      ) : filtered.length === 0 ? (
        <div className="empty">
          <div className="empty-icon"><IconInbox size={28} /></div>
          <div className="empty-title">{active ? tr('tools.emptySearchTitle') : tr('tools.emptyTitle')}</div>
          <div className="empty-desc">
            {active ? tr('tools.emptySearchDesc') : tr('tools.emptyDesc')}
          </div>
          {!active && <div className="empty-add-slot">{addTile}</div>}
        </div>
      ) : (
        <>
          {sortMode && (
            <div className="sort-hint">
              <IconGrip size={15} />
              {tr('modules.sortHint')}
            </div>
          )}
          {/* 收藏栏：工具栏按钮控制折叠，展开时固定在最上方 */}
          {!active && favOpen && (
            <FavoriteGroup
              items={favorites}
              view={view}
              renderItem={(t) => (view === 'card' ? renderToolCard(t) : renderToolRow(t))}
            />
          )}

          {/* 有分类时按分组展示（每组可折叠），否则平铺 */}
          {hasAnyCategory(filtered) ? (
            groups.map((g, gi) => {
              const isCollapsed = collapsed[g.key];
              const isLast = gi === groups.length - 1;
              const gp = groupProps(g.key);
              const groupIds = g.items.map((t) => t.id);
              const selectedCount = groupIds.filter((id) => batchSel.has(id)).length;
              const allSelected = groupIds.length > 0 && selectedCount === groupIds.length;
              return (
                <section
                  className={`group ${sortMode ? 'group-sortable' : ''} ${
                    gp.over ? 'group-drag-over' : ''
                  }`}
                  key={g.key}
                >
                  <div className="group-head-row">
                    {/* 批量模式下按分类全选/取消全选 */}
                    {batchMode && (
                      <input
                        type="checkbox"
                        className="batch-check group-check"
                        checked={allSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = selectedCount > 0 && !allSelected;
                        }}
                        onChange={(e) => toggleGroupSel(groupIds, e.target.checked)}
                        aria-label={g.label}
                      />
                    )}
                    <button
                      className="group-head"
                      onClick={() => (sortMode ? undefined : toggleCollapse(g.key))}
                      aria-expanded={!isCollapsed}
                      draggable={gp.draggable}
                      onDragStart={gp.onDragStart}
                      onDragOver={gp.onDragOver}
                      onDrop={gp.onDrop}
                      onDragEnd={gp.onDragEnd}
                      title={sortMode ? tr('modules.dragCategory') : undefined}
                    >
                      <IconChevronDown size={16} className={`group-chevron ${isCollapsed ? 'collapsed' : ''}`} />
                      {g.uncategorized ? null : <IconTag size={16} className="group-icon" />}
                      <span className="group-title">{g.label}</span>
                      <span className="group-count">{g.items.length}</span>
                    </button>
                  </div>
                  {!isCollapsed && (
                    <div className={view === 'card' ? 'grid' : 'list-view'}>
                      {g.items.map((t) =>
                        view === 'card' ? renderToolCard(t, g.key) : renderToolRow(t, g.key),
                      )}
                      {view === 'card' && !sortMode && g.key === lastExpandedKey && addTile}
                    </div>
                  )}
                </section>
              );
            })
          ) : (
            <div className={view === 'card' ? 'grid' : 'list-view'}>
              {groups[0]?.items.map((t) =>
                view === 'card' ? renderToolCard(t, groups[0].key) : renderToolRow(t, groups[0].key),
              )}
              {view === 'card' && !sortMode && addTile}
            </div>
          )}

          {/* 所有分组都折叠时的兜底入口（否则添加卡片会随分组一起消失） */}
          {view === 'card' && !sortMode && lastExpandedKey === null && (
            <div className="grid grid-add">{addTile}</div>
          )}

          {/* 列表模式：添加按钮置底 */}
          {view === 'list' && addTile}
        </>
      )}

      {showForm && (
        <ToolForm
          initial={editing ?? undefined}
          existingCategories={[...new Set(tools.map((t) => t.category).filter(Boolean) as string[])]}
          onClose={() => { setShowForm(false); setEditing(null); }}
          onSaved={() => void load()}
        />
      )}

      {promptFor && (
        <ParamPromptModal
          toolName={promptFor.name}
          params={(promptFor.command?.params ?? []).filter((p) => p.mode === 'user')}
          initial={loadToolParamValues(promptFor.id)}
          onSubmit={(values, remember) => {
            saveParamValues(promptFor.id, values, remember);
            const target = promptFor;
            setPromptFor(null);
            void doExecute(target, values);
          }}
          onClose={() => setPromptFor(null)}
        />
      )}

      {syncFor && (
        <RuntimeSyncModal
          tool={syncFor}
          onClose={() => setSyncFor(null)}
          onSynced={() => void load()}
        />
      )}

      {previewFor && (
        <EntityPreviewModal
          open
          kind="tool"
          entityId={previewFor}
          onClose={() => setPreviewFor(null)}
          onOpenEditor={(tool) => { setPreviewFor(null); openEdit(tool); }}
        />
      )}

      {execError && (
        <div className="modal-overlay">
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{execError.toolName} · {tr('tools.execFailedStatus')}</h3>
              <button className="icon-btn" onClick={() => setExecError(null)} title={tr('common.close')}>
                <IconClose size={18} />
              </button>
            </div>
            <div className="modal-desc">{execError.message}</div>
            {execError.script && (
              <div className="form-section">
                <div className="form-section-title">{tr('tools.executedScript')}</div>
                <CodeBlock text={execError.script} />
              </div>
            )}
            <div className="modal-footer">
              <button className="btn secondary" onClick={() => setExecError(null)}>{tr('common.close')}</button>
            </div>
          </div>
        </div>
      )}

      {openWithFor && (
        <OpenWithModal
          options={openWithFor.options}
          onChoose={async (command) => {
            await api.post(`/api/tools/${openWithFor.id}/open-with`, { openWith: command });
            setOpenWithFor(null);
          }}
          onClose={() => setOpenWithFor(null)}
        />
      )}

      {showExport && (
        <div className="modal-overlay" onClick={() => setShowExport(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{tr('tools.exportTitle')}</h3>
              <button className="icon-btn" onClick={() => setShowExport(false)} title={tr('common.close')}><IconClose size={18} /></button>
            </div>
            <p className="modal-desc">{tr('tools.exportDesc')}</p>
            <div className="transfer-toolbar">
              <button className="btn small secondary" onClick={() => setExportSel(new Set(tools.map((t) => t.id)))}>
                {tr('tools.selectAll')}
              </button>
              <button className="btn small secondary" onClick={() => setExportSel(new Set())}>
                {tr('tools.selectNone')}
              </button>
              <span className="transfer-count">{tr('tools.selectedCount', { count: exportSel.size })}</span>
            </div>
            <div className="transfer-list">
              {exportGroups.map((g) => {
                const groupIds = g.items.map((t) => t.id);
                const count = groupIds.filter((id) => exportSel.has(id)).length;
                const all = groupIds.length > 0 && count === groupIds.length;
                return (
                  <div className="transfer-group" key={g.key}>
                    <label className="transfer-group-head">
                      <input
                        type="checkbox"
                        checked={all}
                        ref={(el) => {
                          if (el) el.indeterminate = count > 0 && !all;
                        }}
                        onChange={(e) => toggleExportGroup(groupIds, e.target.checked)}
                        aria-label={g.label}
                      />
                      {g.uncategorized ? null : <IconTag size={14} className="group-icon" />}
                      <span>{g.label}</span>
                      <span className="field-hint">{count}/{groupIds.length}</span>
                    </label>
                    <div className="transfer-group-items">
                      {g.items.map((item) => (
                        <label className="transfer-item" key={item.id}>
                          <input
                            type="checkbox"
                            checked={exportSel.has(item.id)}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setExportSel((prev) => {
                                const next = new Set(prev);
                                if (checked) next.add(item.id); else next.delete(item.id);
                                return next;
                              });
                            }}
                          />
                          <span className="transfer-name">{item.name}</span>
                          <span className="badge">{typeLabel(item.type)}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="modal-footer">
              <button className="btn secondary" onClick={() => setShowExport(false)}>{tr('common.cancel')}</button>
              <button className="btn" onClick={doExport} disabled={exportSel.size === 0}>
                <IconDownload size={15} /> {tr('tools.exportAction')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showImport && (
        <div className="modal-overlay" onClick={() => setShowImport(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{tr('tools.importTitle')}</h3>
              <button className="icon-btn" onClick={() => setShowImport(false)} title={tr('common.close')}><IconClose size={18} /></button>
            </div>
            <p className="modal-desc">{tr('tools.importDesc')}</p>
            <div className="import-tabs">
              <button className={importMode === 'file' ? 'active' : ''} onClick={() => setImportMode('file')}>
                <IconUpload size={15} /> {tr('tools.importFile')}
              </button>
              <button className={importMode === 'paste' ? 'active' : ''} onClick={() => setImportMode('paste')}>
                {tr('tools.importPaste')}
              </button>
              <button className={importMode === 'bookmarks' ? 'active' : ''} onClick={() => setImportMode('bookmarks')}>
                <IconBookmark size={15} /> {tr('tools.importBookmarks')}
              </button>
            </div>
            {importMode === 'file' ? (
              <div className="form-row">
                <input
                  ref={importFileRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (file) setImportText(await file.text());
                  }}
                />
                {importText && <span className="transfer-count">{tr('tools.selectedCount', { count: 1 })}</span>}
              </div>
            ) : importMode === 'bookmarks' ? (
              <div className="form-row">
                <label>{tr('tools.bookmarkHtmlFile')}</label>
                <input
                  type="file"
                  accept=".html,.htm,text/html"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (file) setImportText(await file.text());
                  }}
                />
                {importText && (
                  <span className="transfer-count">
                    {tr('tools.bookmarkParsed', { count: parseBookmarksHtml(importText).length })}
                  </span>
                )}
              </div>
            ) : (
              <div className="form-row">
                <textarea
                  className="import-paste"
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  placeholder={tr('tools.importPlaceholder')}
                  rows={12}
                />
              </div>
            )}
            <div className="modal-footer">
              <button className="btn secondary" onClick={() => setShowImport(false)}>{tr('common.cancel')}</button>
              <button
                className="btn"
                onClick={importMode === 'bookmarks' ? doImportBookmarks : doImport}
                disabled={!importText.trim()}
              >
                <IconUpload size={15} /> {tr('tools.importAction')}
              </button>
            </div>
          </div>
        </div>
      )}

      {batchDeleteMode && (
        <div className="batch-bar" onClick={(e) => e.stopPropagation()}>
          <span className="batch-count">{tr('tools.batchSelected', { count: batchSel.size })}</span>
          <button className="btn small secondary" onClick={exitBatchDelete}>{tr('tools.batchDeleteExit')}</button>
          <button
            className="btn small danger"
            onClick={executeBatchDelete}
            disabled={batchSel.size === 0}
          >
            <IconTrash size={14} /> {tr('tools.batchDeleteAction', { count: batchSel.size })}
          </button>
        </div>
      )}

      {batchCategoryMode && (
        <div className="batch-bar" onClick={(e) => e.stopPropagation()}>
          <span className="batch-count">{tr('tools.batchSelected', { count: batchSel.size })}</span>
          <div className="batch-category-field">
            <input
              className="batch-category-input"
              list="wb-batch-category-options"
              value={batchCategoryValue}
              onChange={(e) => {
                setBatchCategoryInput(e.target.value);
                setBatchCategoryTouched(true);
              }}
              placeholder={tr('tools.batchCategoryPlaceholder')}
              aria-label={tr('tools.batchCategory')}
            />
            <datalist id="wb-batch-category-options">
              {[...new Set(tools.map((t) => t.category).filter(Boolean) as string[])].map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </div>
          <button className="btn small secondary" onClick={exitBatchCategory}>{tr('tools.batchCategoryExit')}</button>
          <button
            className="btn small"
            onClick={executeBatchCategory}
            disabled={batchSel.size === 0 || !batchCategoryValue.trim()}
          >
            <IconTag size={14} /> {tr('tools.batchCategoryAction', { count: batchSel.size })}
          </button>
        </div>
      )}

      {batchExecuteMode && (
        <div className="batch-bar" onClick={(e) => e.stopPropagation()}>
          <span className="batch-count">{tr('tools.batchSelected', { count: batchSel.size })}</span>
          <button className="btn small secondary" onClick={exitBatchExecute}>{tr('tools.batchExecuteExit')}</button>
          <button
            className="btn small"
            onClick={startBatchExecute}
            disabled={batchSel.size === 0 || batch.running}
          >
            <IconPlay size={14} /> {tr('tools.batchExecuteAction', { count: batchSel.size })}
          </button>
        </div>
      )}

      {batch.running && (
        <div className="batch-bar" onClick={(e) => e.stopPropagation()}>
          <span className="batch-count">
            {tr('tools.batchExecProgress', {
              done: batch.done,
              total: batch.total,
              name: batch.current || '—',
            })}
          </span>
          <button className="btn small secondary" onClick={() => void batch.cancel()}>
            {tr('tools.batchExecCancel')}
          </button>
        </div>
      )}

      {batchExecList && (
        <BatchExecuteModal
          tools={batchExecList.filter((t) => userParamsOf(t).length > 0)}
          totalCount={batchExecList.length}
          initial={(() => {
            const seed: Record<string, Record<string, string>> = {};
            for (const t of batchExecList) {
              seed[t.id] = loadToolParamValues(t.id);
            }
            return seed;
          })()}
          onSubmit={(argsByTool, remember) => {
            // 勾选记忆时写入工具记忆与同名参数全局记忆
            if (remember) {
              for (const t of batchExecList) {
                saveParamValues(t.id, argsByTool[t.id] ?? {}, true);
              }
            }
            const list = batchExecList;
            setBatchExecList(null);
            confirmBatchExecute(list, argsByTool);
          }}
          onClose={() => setBatchExecList(null)}
        />
      )}

      {copyChoiceFor && (
        <div className="modal-overlay" onClick={() => setCopyChoiceFor(null)}>
          <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{tr('tools.copyChoiceTitle')}</h3>
              <button className="icon-btn" onClick={() => setCopyChoiceFor(null)} title={tr('common.close')}><IconClose size={18} /></button>
            </div>
            <p className="modal-desc">{tr('tools.copyChoiceDesc')}</p>
            <div className="form">
              <button className="btn secondary copy-choice" onClick={() => copyBookmarkUrl(copyChoiceFor)}>
                <IconBookmark size={16} /> {tr('tools.copyUrl')}
                <small>{copyChoiceFor.bookmark?.url}</small>
              </button>
              <button className="btn secondary copy-choice" onClick={() => { setCopyChoiceFor(null); void doCopyTool(copyChoiceFor); }}>
                <IconCopy size={16} /> {tr('tools.copyTitle')}
                <small>{copyChoiceFor.name} {tr('tools.copySuffix')}</small>
              </button>
            </div>
          </div>
        </div>
      )}

      <RiskConfirmHost request={risk.request} onClose={risk.close} />
    </div>
  );
}

function ToolForm({
  initial,
  existingCategories,
  onClose,
  onSaved,
}: {
  initial?: Tool;
  existingCategories: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [type, setType] = useState<ToolType>(initial?.type ?? 'command');
  const [pinned, setPinned] = useState(initial?.pinned ?? false);
  const [favorite, setFavorite] = useState(initial?.favorite ?? false);
  const [category, setCategory] = useState(initial?.category ?? '');
  const [risk, setRisk] = useState<RiskLevel | ''>(initial?.risk ?? '');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [startSteps, setStartSteps] = useState<Step[]>(
    initial?.command?.start.steps.length
      ? initial.command.start.steps.map((s) => ({ ...s }))
      : [{ ...EMPTY_STEP }],
  );
  const [filePath, setFilePath] = useState(initial?.file?.path ?? '');
  const [bookmarkUrl, setBookmarkUrl] = useState(initial?.bookmark?.url ?? '');
  const [bookmarkBrowser, setBookmarkBrowser] = useState(initial?.bookmark?.browser ?? '');
  const [bookmarkFolder, setBookmarkFolder] = useState(initial?.bookmark?.folder ?? '');
  const [appId, setAppId] = useState(initial?.app?.appId ?? '');
  const [displayName, setDisplayName] = useState(initial?.app?.displayName ?? '');
  const [params, setParams] = useState<ToolParam[]>(() => initial?.command?.params ?? []);
  const [locked, setLocked] = useState(Boolean(initial?.runtimeOverride?.locked));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // 预执行（草稿执行，不落库、不产生执行记录）
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewRunning, setPreviewRunning] = useState(false);
  const [previewResult, setPreviewResult] = useState<PreviewResult | null>(null);
  const [previewError, setPreviewError] = useState<string | undefined>(undefined);

  // 记录上次「自动填充」的名称：若用户未改动，切换来源时跟随更新；改过则不再覆盖
  const autoNameRef = useRef<string | null>(null);
  const lastAutoDescRef = useRef<string | null>(null);

  /** 从路径取末端名称（兼容 / 与 \，忽略结尾斜杠） */
  const baseNameOf = (p: string): string => {
    const trimmed = p.replace(/[\\/]+$/, '');
    const parts = trimmed.split(/[\\/]/);
    return parts[parts.length - 1] || trimmed;
  };

  /**
   * 自动填充名称与描述：
   * - 名称：空值、或仍是上次自动填充值时，跟随新来源更新；用户手改过则不再覆盖
   * - 描述：同上规则（避免覆盖用户手写内容）
   * 注意：不能在 setState 的 updater 里改 ref（StrictMode 会双调用导致判断错乱），
   * 因此用闭包中的当前值判断后再赋值。
   */
  const autoFillMeta = (value: string) => {
    if (!value) return;
    const curName = name;
    if (!curName.trim() || curName === autoNameRef.current) {
      setName(value);
      autoNameRef.current = value;
    }
    // 描述独立判断：为空或是上次自动填的值时跟随，用户手写过则保留
    if (!description.trim() || description === lastAutoDescRef.current) {
      setDescription(value);
      lastAutoDescRef.current = value;
    }
  };

  /** 预执行当前草稿的启动脚本（仅命令类型工具） */
  const runPreview = async () => {
    const filled = startSteps.filter((s) => s.command.trim());
    if (filled.length === 0) {
      setError(t('pipelines.previewNoScripts'));
      return;
    }
    const previewSteps: PipelineStep[] = filled.map((s, i) => ({
      id: `preview-step-${i}`,
      name: s.name || `${i + 1}`,
      kind: 'script',
      mode: 'serial',
      scripts: [{ id: `preview-script-${i}`, source: 'inline', label: s.name || `${i + 1}`, step: s }],
    }));
    setPreviewOpen(true);
    setPreviewRunning(true);
    setPreviewResult(null);
    setPreviewError(undefined);
    try {
      const res = await api.post<PreviewResult>('/api/pipelines/preview', { steps: previewSteps }, { noRetry: true });
      setPreviewResult(res);
    } catch (e) {
      setPreviewError((e as Error).message);
    } finally {
      setPreviewRunning(false);
    }
  };

  const save = async () => {
    if (!name.trim()) { setError(t('tools.nameRequired')); return; }
    const payload: Record<string, unknown> = {
      name,
      description,
      type,
      pinned,
      favorite,
      category: category.trim() || undefined,
      // 空字符串表示清除危险程度（不设置）
      risk: risk || null,
    };
    if (type === 'command') {
      const steps = startSteps.filter((s) => s.command.trim());
      payload.command = {
        start: { steps },
        stop: initial?.command?.stop ?? { steps: [] },
        healthChecks: initial?.command?.healthChecks ?? [],
      };
      payload.params = params;
      payload.runtimeOverride = locked ? { locked: true } : null;
    } else if (type === 'file') {
      if (!filePath.trim()) { setError(t('tools.pathRequired')); return; }
      payload.file = { path: filePath };
    } else if (type === 'app') {
      if (!appId.trim()) { setError(t('tools.appRequired')); return; }
      payload.app = { appId, displayName: displayName || undefined };
    } else if (type === 'bookmark') {
      const url = bookmarkUrl.trim();
      if (!url) { setError(t('tools.urlRequired')); return; }
      // 补齐协议，避免打开失败
      const normalized = /^https?:\/\//i.test(url) ? url : `https://${url}`;
      payload.bookmark = {
        url: normalized,
        browser: bookmarkBrowser.trim() || undefined,
        folder: bookmarkFolder.trim() || undefined,
      };
    }
    setSaving(true);
    setError('');
    try {
      if (initial) await api.put(`/api/tools/${initial.id}`, payload);
      else await api.post('/api/tools', payload);
      onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const updateStep = (patch: Partial<Step>, i: number) =>
    setStartSteps((st) => st.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const removeStep = (i: number) => setStartSteps((st) => st.filter((_, j) => j !== i));

  return (
    <div className="modal-overlay">
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{initial ? t('tools.formEdit', { name: initial.name }) : t('tools.formCreate')}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}><IconClose size={18} /></button>
        </div>

        <div className="form">
          <div className="form-grid">
            <div className="form-row">
              <label>{t('modules.fieldName')}</label>
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="form-row">
              <label>{t('tools.fieldType')}</label>
              <select value={type} onChange={(e) => setType(e.target.value as ToolType)}>
                <option value="command">{t('tools.typeCommandLong')}</option>
                <option value="file">{t('tools.typeFileLong')}</option>
                <option value="app">{t('tools.typeAppLong')}</option>
                <option value="bookmark">{t('tools.typeBookmarkLong')}</option>
              </select>
            </div>
          </div>
          <div className="form-row">
            <label>{t('modules.fieldDesc')}</label>
            <AutoGrowTextarea
              className="desc-input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('tools.descPlaceholder')}
              minRows={2}
              maxHeight={160}
            />
          </div>

          <div className="form-section">
            <div className="form-section-head"><div><span className="form-section-title">{t('modules.displaySection')}</span><span className="form-section-hint">{t('tools.displayHint')}</span></div></div>
            <div className="toggle-grid">
              <ToggleRow icon="pin" title={t('modules.pinTitle')} desc={t('modules.pinDesc')} checked={pinned} onChange={setPinned} />
              <ToggleRow icon="star" title={t('modules.favTitle')} desc={t('tools.favDesc')} checked={favorite} onChange={setFavorite} accent="warning" />
            </div>
            <CategoryInput value={category} onChange={setCategory} existing={existingCategories} />
            <div className="form-row risk-field">
              <label>{t('tools.riskLabel')}</label>
              <div className="risk-options" role="radiogroup" aria-label={t('tools.riskLabel')}>
                <button
                  type="button"
                  className={`risk-option risk-none ${risk === '' ? 'active' : ''}`}
                  onClick={() => setRisk('')}
                  role="radio"
                  aria-checked={risk === ''}
                >
                  <span className="risk-dot" /> {t('tools.riskNone')}
                </button>
                <button
                  type="button"
                  className={`risk-option risk-low ${risk === 'low' ? 'active' : ''}`}
                  onClick={() => setRisk('low')}
                  role="radio"
                  aria-checked={risk === 'low'}
                >
                  <span className="risk-dot" /> {t('tools.riskLow')}
                </button>
                <button
                  type="button"
                  className={`risk-option risk-medium ${risk === 'medium' ? 'active' : ''}`}
                  onClick={() => setRisk('medium')}
                  role="radio"
                  aria-checked={risk === 'medium'}
                >
                  <span className="risk-dot" /> {t('tools.riskMedium')}
                </button>
                <button
                  type="button"
                  className={`risk-option risk-high ${risk === 'high' ? 'active' : ''}`}
                  onClick={() => setRisk('high')}
                  role="radio"
                  aria-checked={risk === 'high'}
                >
                  <span className="risk-dot" /> {t('tools.riskHigh')}
                </button>
              </div>
            </div>
          </div>

          {type === 'command' && (
            <>
              <PipelineEditor
                title={t('modules.startPipeline')}
                hint={t('tools.startPipelineHint')}
                steps={startSteps}
                onChange={updateStep}
                onRemove={removeStep}
                onAdd={() => setStartSteps((st) => [...st, { ...EMPTY_STEP }])}
                showLifecycle
                actions={
                  <button
                    className="btn secondary small"
                    type="button"
                    onClick={() => void runPreview()}
                    disabled={previewRunning}
                  >
                    <IconPlay size={14} /> {t('pipelines.previewRun')}
                  </button>
                }
              />
              <details className="form-section advanced-settings">
                <summary className="advanced-summary">
                  <span className="form-section-title">{t('tools.advancedTitle')}</span>
                  <span className="advanced-tags">
                    {locked && <span className="flag flag-lock">{t('tools.lockBadge')}</span>}
                    {params.length > 0 && (
                      <span className="flag">{t('tools.paramCount', { count: params.length })}</span>
                    )}
                  </span>
                </summary>
                <div className="field-hint">{t('tools.advancedHint')}</div>
                <div className="toggle-grid">
                  <ToggleRow
                    icon="pin"
                    title={t('tools.lockTitle')}
                    desc={t('tools.lockDesc')}
                    checked={locked}
                    onChange={setLocked}
                  />
                </div>
                {initial && <RuntimePreview toolId={initial.id} />}
                <ParamEditor
                  params={params}
                  onChange={setParams}
                  scriptPath={startSteps[0]?.type === 'script-file' ? startSteps[0].command : undefined}
                  runtime={startSteps[0]?.runtime}
                />
              </details>
            </>
          )}

          {type === 'file' && (
            <div className="form-section">
              <div className="form-section-head"><div><span className="form-section-title">{t('tools.fileSection')}</span><span className="form-section-hint">{t('tools.fileHint')}</span></div></div>
              <PathPickerInput
                value={filePath}
                onChange={(p) => {
                  setFilePath(p);
                  if (p.trim()) autoFillMeta(baseNameOf(p));
                }}
                kinds={['folder', 'file']}
                placeholder={t('tools.filePlaceholder')}
              />
            </div>
          )}

          {type === 'bookmark' && (
            <div className="form-section">
              <div className="form-section-head"><div><span className="form-section-title">{t('tools.bookmarkSection')}</span><span className="form-section-hint">{t('tools.bookmarkHint')}</span></div></div>
              <div className="form-row">
                <label>{t('tools.bookmarkUrl')}</label>
                <input
                  value={bookmarkUrl}
                  onChange={(e) => {
                    setBookmarkUrl(e.target.value);
                    autoFillMeta(e.target.value.replace(/^https?:\/\//i, '').split('/')[0] || e.target.value);
                  }}
                  placeholder="https://example.com"
                />
              </div>
              <div className="form-grid">
                <div className="form-row">
                  <label>{t('tools.bookmarkBrowser')}</label>
                  <input value={bookmarkBrowser} onChange={(e) => setBookmarkBrowser(e.target.value)} placeholder="Chrome / Edge / Firefox" />
                </div>
                <div className="form-row">
                  <label>{t('tools.bookmarkFolder')}</label>
                  <input value={bookmarkFolder} onChange={(e) => setBookmarkFolder(e.target.value)} placeholder={t('tools.bookmarkFolderPlaceholder')} />
                </div>
              </div>
            </div>
          )}

          {type === 'app' && (
            <div className="form-section">
              <div className="form-section-head"><div><span className="form-section-title">{t('tools.appSection')}</span><span className="form-section-hint">{t('tools.appHint')}</span></div></div>
              <div className="form-row">
                <label>{t('tools.appField')}</label>
                <div className="field-with-action">
                  <input
                    value={appId}
                    onChange={(e) => setAppId(e.target.value)}
                    placeholder={appIdPlaceholder()}
                  />
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => setPickerOpen(true)}
                  >
                    <IconTools size={14} /> {t('tools.chooseApp')}
                  </button>
                </div>
                {appId && <div className="field-hint">{appId}</div>}
              </div>
              <div className="form-row">
                <label>{t('tools.displayName')}</label>
                <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={t('tools.displayNamePlaceholder')} />
              </div>
            </div>
          )}

          {error && <div className="form-error">{error}</div>}
        </div>

        {pickerOpen && (
          <AppPicker
            onPick={(app) => {
              setAppId(app.appId);
              if (!displayName.trim()) setDisplayName(app.name);
              autoFillMeta(app.name);
              setPickerOpen(false);
            }}
            onClose={() => setPickerOpen(false)}
          />
        )}

        <div className="modal-footer">
          <button className="btn secondary" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn" onClick={save} disabled={saving}>{saving ? t('common.saving') : t('common.save')}</button>
        </div>

        {previewOpen && (
          <PreviewResultModal
            result={previewResult}
            running={previewRunning}
            error={previewError}
            onClose={() => setPreviewOpen(false)}
          />
        )}
      </div>
    </div>
  );
}

