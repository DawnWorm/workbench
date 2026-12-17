import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type {
  JavaEntryKind,
  PipelineDef,
  PipelineScript,
  PipelineStep,
  PipelineStepMode,
  PreviewResult,
  RiskLevel,
  RuntimeKind,
  Step,
  Tool,
  ToolParam,
  ToolRuntimeOverride,
} from '@workbench/shared';
import { api } from '../api/client';
import { useSearch } from '../api/useSearch';
import { useI18n } from '../i18n';
import { syncStepMarkdown } from '../pipeline/step-markdown';
import { PathPickerInput } from '../components/PathPickerInput';
import { AutoGrowTextarea } from '../components/AutoGrowTextarea';
import { ParamEditor } from '../components/runtime/ParamEditor';
import { CategoryInput, ToggleRow } from '../components/ItemSettings';
import { PreviewResultModal } from '../components/PreviewResultModal';
import { MarkdownBlock } from '../components/agent/MarkdownBlock';
import {
  IconPlus,
  IconTrash,
  IconChevronDown,
  IconChevronUp,
  IconGrip,
  IconCommand,
  IconFolder,
  IconBookmark,
  IconTools,
  IconPipelines,
  IconSearch,
  IconClose,
  IconPlay,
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

/** 资源面板条目（工具 / 流水线共用渲染） */
interface PanelEntry {
  id: string;
  name: string;
  icon: React.ReactNode;
}

function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

const MODES: RuntimeKind[] = ['shell', 'python', 'node', 'java'];
const JAVA_ENTRY_KINDS: JavaEntryKind[] = ['source', 'class', 'jar', 'module'];

/** 内联脚本字段编辑器（复用命令行工具的可配置项；高级设置含个性化运行环境 + 启动参数） */
function InlineScriptFields({
  script,
  onChange,
}: {
  script: PipelineScript;
  onChange: (patch: Partial<PipelineScript>) => void;
}) {
  const { t } = useI18n();
  const step = script.step;
  if (!step) return null;
  const kind: RuntimeKind = step.runtime?.kind ?? 'shell';
  const isLang = kind !== 'shell';
  const entryKind: JavaEntryKind = step.runtime?.entryKind ?? 'source';
  const entry = step.runtime?.entry ?? (isLang ? step.command : '');
  const locked = Boolean(script.runtimeOverride?.locked);

  const setStep = (patch: Partial<Step>) => onChange({ step: { ...step, ...patch } });

  const switchKind = (k: RuntimeKind) => {
    if (k === 'shell') {
      setStep({ runtime: undefined });
      return;
    }
    const nextEntry = isLang ? (step.runtime?.entry ?? '') : step.type === 'script-file' ? step.command : '';
    setStep({
      type: 'script-file',
      command: nextEntry,
      runtime: { kind: k, entry: nextEntry, ...(k === 'java' ? { entryKind } : {}) },
    });
  };

  const setLocked = (v: boolean) =>
    onChange({
      runtimeOverride: v ? ({ locked: true } as unknown as ToolRuntimeOverride) : undefined,
    });

  return (
    <>
      <div className="step-grid">
        <label className="step-field step-field-name">
          <span className="step-label">{t('pipelines.scriptLabel')}</span>
          <input
            value={script.label}
            placeholder={t('pipeline.stepName')}
            onChange={(e) => onChange({ label: e.target.value })}
          />
        </label>

        <label className="step-field step-field-type">
          <span className="step-label">{t('pipeline.mode')}</span>
          <select value={kind} onChange={(e) => switchKind(e.target.value as RuntimeKind)}>
            {MODES.map((m) => (
              <option key={m} value={m}>
                {m === 'shell' ? t('pipeline.modeShell') : m === 'python' ? 'Python' : m === 'node' ? 'Node' : 'Java'}
              </option>
            ))}
          </select>
        </label>

        {isLang ? (
          <>
            {kind === 'java' && (
              <label className="step-field step-field-type">
                <span className="step-label">{t('pipeline.labelType')}</span>
                <select
                  value={entryKind}
                  onChange={(e) =>
                    setStep({ runtime: { kind, entry, entryKind: e.target.value as JavaEntryKind } })
                  }
                >
                  {JAVA_ENTRY_KINDS.map((k) => (
                    <option key={k} value={k}>{t(`pipeline.entryKind_${k}`)}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="step-field step-field-grow">
              <span className="step-label">{t('pipeline.labelProgram')}</span>
              {kind === 'java' && (entryKind === 'class' || entryKind === 'module') ? (
                <input
                  value={entry}
                  placeholder={t('pipeline.entryTextPlaceholder')}
                  onChange={(e) =>
                    setStep({ command: e.target.value, runtime: { kind, entry: e.target.value, ...(kind === 'java' ? { entryKind } : {}) } })
                  }
                />
              ) : (
                <PathPickerInput
                  value={entry}
                  onChange={(v) =>
                    setStep({ command: v, runtime: { kind, entry: v, ...(kind === 'java' ? { entryKind } : {}) } })
                  }
                  kinds={['file']}
                  placeholder={t('pipeline.pickProgram')}
                />
              )}
            </label>
          </>
        ) : (
          <>
            <label className="step-field step-field-type">
              <span className="step-label">{t('pipeline.labelKind')}</span>
              <select value={step.type} onChange={(e) => setStep({ type: e.target.value as Step['type'] })}>
                <option value="inline">{t('pipeline.typeInline')}</option>
                <option value="script-file">{t('pipeline.typeFile')}</option>
              </select>
            </label>
            <label className="step-field step-field-grow">
              <span className="step-label">{step.type === 'inline' ? t('pipeline.labelCommand') : t('pipeline.labelScript')}</span>
              {step.type === 'inline' ? (
                <textarea
                  className="inline-command"
                  value={step.command}
                  placeholder={t('pipeline.commandPlaceholder')}
                  onChange={(e) => setStep({ command: e.target.value })}
                  rows={2}
                />
              ) : (
                <PathPickerInput value={step.command} onChange={(v) => setStep({ command: v })} kinds={['file']} placeholder={t('pipeline.pickScript')} />
              )}
            </label>
            <label className="step-field step-field-type">
              <span className="step-label">{t('pipeline.shellLabel')}</span>
              <select value={step.shell} onChange={(e) => setStep({ shell: e.target.value as Step['shell'] })}>
                {['bash', 'zsh', 'sh', 'cmd', 'powershell'].map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </label>
          </>
        )}

        <label className="step-field step-field-type">
          <span className="step-label">{t('pipeline.labelTimeout')}</span>
          <input type="number" min={0} value={step.timeout} onChange={(e) => setStep({ timeout: Number(e.target.value) })} />
        </label>
      </div>

      <details className="form-section advanced-settings" open>
        <summary className="advanced-summary">
          <span className="form-section-title">{t('pipelines.scriptAdvanced')}</span>
          <span className="advanced-tags">
            {locked && <span className="flag flag-lock">{t('tools.lockBadge')}</span>}
            {(script.params?.length ?? 0) > 0 && (
              <span className="flag">{t('tools.paramCount', { count: script.params?.length ?? 0 })}</span>
            )}
          </span>
        </summary>
        <div className="toggle-grid">
          <ToggleRow
            icon="pin"
            title={t('tools.lockTitle')}
            desc={t('tools.lockDesc')}
            checked={locked}
            onChange={setLocked}
          />
        </div>
        <ParamEditor params={script.params ?? []} onChange={(next) => onChange({ params: next })} />
      </details>
    </>
  );
}

export function PipelineEditorPage({ path, active }: { path: string | null; active: boolean }) {
  const { t: tr } = useI18n();
  const navigate = useNavigate();
  // 从常驻挂载的路径推导当前编辑对象（无 id = 新建）
  const pathMatch = /^\/pipelines\/([^/]+)\/edit$/.exec(path ?? '');
  const id = pathMatch ? pathMatch[1] : undefined;

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [pinned, setPinned] = useState(false);
  const [favorite, setFavorite] = useState(false);
  const [risk, setRisk] = useState<RiskLevel | ''>('');
  const [category, setCategory] = useState('');
  const [steps, setSteps] = useState<PipelineStep[]>([]);
  const [tools, setTools] = useState<Tool[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedId, setSavedId] = useState<string | undefined>(undefined);
  const [descPreview, setDescPreview] = useState(false);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [openScripts, setOpenScripts] = useState<Record<string, boolean>>({});
  // 右侧资源面板：默认折叠；可切工具/复用流水线；支持多选后整组拖拽
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<'tools' | 'pipelines'>('tools');
  const [panelMulti, setPanelMulti] = useState(false);
  const [panelSel, setPanelSel] = useState<Set<string>>(new Set());
  const [pipelines, setPipelines] = useState<PipelineDef[]>([]);
  // 预执行（草稿执行，不落库、不产生执行记录）
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewRunning, setPreviewRunning] = useState(false);
  const [previewResult, setPreviewResult] = useState<PreviewResult | null>(null);
  const [previewError, setPreviewError] = useState<string | undefined>(undefined);

  const panelSearch = useSearch();

  const [notice, setNotice] = useState('');
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notify = (msg: string) => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    setNotice(msg);
    noticeTimerRef.current = setTimeout(() => setNotice(''), 8000);
  };
  useEffect(
    () => () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    },
    [],
  );

  // 工具面板
  useEffect(() => {
    void api.get<Tool[]>('/api/tools').then(setTools).catch(() => {});
  }, []);

  // 复用流水线面板的数据源
  const loadPipelines = () =>
    api.get<PipelineDef[]>('/api/pipelines').then(setPipelines).catch(() => {});
  useEffect(() => {
    void loadPipelines();
  }, []);

  // 拖拽到页面上下边缘时自动滚动，避免「拖到了工具却到不了下方步骤」
  useEffect(() => {
    let raf = 0;
    let dy = 0;
    let dragging = false;
    const onDragStart = () => {
      dragging = true;
    };
    const onDragEnd = () => {
      dragging = false;
      dy = 0;
    };
    const onDragOver = (e: DragEvent) => {
      if (!dragging) return;
      const scroller = document.querySelector('.content');
      if (!scroller) return;
      const rect = scroller.getBoundingClientRect();
      dy = e.clientY > rect.bottom - 90 ? 16 : e.clientY < rect.top + 90 ? -16 : 0;
    };
    const tick = () => {
      if (dragging && dy) {
        const scroller = document.querySelector('.content');
        if (scroller) scroller.scrollTop += dy;
      }
      raf = requestAnimationFrame(tick);
    };
    document.addEventListener('dragstart', onDragStart);
    document.addEventListener('dragend', onDragEnd);
    document.addEventListener('drop', onDragEnd);
    window.addEventListener('dragover', onDragOver);
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('dragstart', onDragStart);
      document.removeEventListener('dragend', onDragEnd);
      document.removeEventListener('drop', onDragEnd);
      window.removeEventListener('dragover', onDragOver);
    };
  }, []);

  const resetForm = () => {
    setName('');
    setDescription('');
    setPinned(false);
    setFavorite(false);
    setRisk('');
    setCategory('');
    setSteps([]);
    setSavedId(undefined);
    setOpenScripts({});
  };

  // 进入某个编排路径时加载一次；切到其它菜单再回来不重新加载，已填内容保留
  const appliedPathRef = useRef<string | null | undefined>(undefined);
  const loadTokenRef = useRef(0);
  useEffect(() => {
    if (!active) return;
    if (appliedPathRef.current === path) return;
    appliedPathRef.current = path;
    const token = ++loadTokenRef.current;
    if (!id) {
      resetForm();
      setLoading(false);
      return;
    }
    setLoading(true);
    void (async () => {
      try {
        const p = await api.get<PipelineDef>(`/api/pipelines/${id}`);
        if (loadTokenRef.current !== token) return;
        setName(p.name);
        setDescription(p.description);
        setPinned(Boolean(p.pinned));
        setFavorite(Boolean(p.favorite));
        setRisk(p.risk ?? '');
        setCategory(p.category ?? '');
        setSteps(p.steps);
        setSavedId(p.id);
      } catch (e) {
        if (loadTokenRef.current !== token) return;
        notify(tr('common.opFailed', { message: (e as Error).message }));
      } finally {
        if (loadTokenRef.current === token) setLoading(false);
      }
    })();
  }, [active, path, id]);

  const applySteps = (next: PipelineStep[]) => {
    setSteps(next);
    setDescription((prev) => syncStepMarkdown(prev, next));
  };

  const addStep = () => applySteps([...steps, { id: newId(), name: '', kind: 'script', mode: 'serial', scripts: [] }]);
  const removeStep = (idx: number) => applySteps(steps.filter((_, i) => i !== idx));
  const moveStep = (idx: number, dir: -1 | 1) => {
    const j = idx + dir;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[idx], next[j]] = [next[j], next[idx]];
    applySteps(next);
  };
  const patchStep = (idx: number, patch: Partial<PipelineStep>) =>
    applySteps(steps.map((s, i) => (i === idx ? { ...s, ...patch } : s)));

  const addInlineScript = (stepIdx: number) => {
    const script: PipelineScript = { id: newId(), source: 'inline', label: '', step: { ...EMPTY_STEP }, params: [] };
    patchStep(stepIdx, { scripts: [...steps[stepIdx].scripts, script] });
  };
  const patchScript = (stepIdx: number, scriptId: string, patch: Partial<PipelineScript>) => {
    patchStep(stepIdx, {
      scripts: steps[stepIdx].scripts.map((s) => (s.id === scriptId ? { ...s, ...patch } : s)),
    });
  };
  const removeScript = (stepIdx: number, scriptId: string) => {
    patchStep(stepIdx, { scripts: steps[stepIdx].scripts.filter((s) => s.id !== scriptId) });
  };
  const moveScript = (stepIdx: number, scriptId: string, dir: -1 | 1) => {
    const list = steps[stepIdx].scripts;
    const from = list.findIndex((s) => s.id === scriptId);
    const to = from + dir;
    if (from < 0 || to < 0 || to >= list.length) return;
    const next = [...list];
    [next[from], next[to]] = [next[to], next[from]];
    patchStep(stepIdx, { scripts: next });
  };

  /** 解析拖拽载荷（JSON 数组；兼容旧的单 id 字符串） */
  const parseDragIds = (raw: string): string[] => {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [raw];
    }
  };

  const onDropTool = (stepIdx: number, e: React.DragEvent) => {
    const ids = parseDragIds(e.dataTransfer.getData('application/x-wb-tools'));
    if (ids.length === 0) return; // 非工具载荷：交由步骤区域的「复用流水线」处理
    e.preventDefault();
    e.stopPropagation();
    const added: PipelineScript[] = ids
      .map((toolId) => tools.find((x) => x.id === toolId))
      .filter((t): t is Tool => Boolean(t))
      .map((tool) => ({ id: newId(), source: 'tool', toolId: tool.id, label: tool.name }));
    if (added.length > 0) patchStep(stepIdx, { scripts: [...steps[stepIdx].scripts, ...added] });
  };

  /** 复用流水线：克隆步骤与脚本（重新生成 id），追加到当前流水线 */
  const cloneStep = (step: PipelineStep): PipelineStep => ({
    ...step,
    id: newId(),
    scripts: step.scripts.map((sc) => ({ ...sc, id: newId() })),
  });

  const onDropPipeline = (e: React.DragEvent) => {
    const ids = parseDragIds(e.dataTransfer.getData('application/x-wb-pipelines'));
    if (ids.length === 0) return;
    e.preventDefault();
    const reused: PipelineStep[] = [];
    for (const pid of ids) {
      const source = pipelines.find((p) => p.id === pid);
      if (!source) continue;
      for (const step of source.steps) reused.push(cloneStep(step));
    }
    if (reused.length > 0) {
      applySteps([...steps, ...reused]);
      notify(tr('pipelines.reusedSteps', { count: reused.length }));
    }
  };

  const save = async () => {
    if (!name.trim()) {
      notify(tr('pipelines.nameRequired'));
      return;
    }
    setSaving(true);
    const payload = {
      name: name.trim(),
      description,
      pinned,
      favorite,
      risk: risk || null,
      category,
      steps,
    };
    try {
      if (savedId) {
        await api.put(`/api/pipelines/${savedId}`, payload);
        notify(tr('pipelines.saved'));
      } else {
        const created = await api.post<PipelineDef>('/api/pipelines', payload);
        setSavedId(created.id);
        notify(tr('pipelines.saved'));
        // 新增成功：返回列表（列表页重新挂载并刷新）；失败则停留在当前界面
        navigate('/pipelines');
        resetForm();
      }
    } catch (e) {
      notify(tr('pipelines.saveFailed', { message: (e as Error).message }));
    } finally {
      setSaving(false);
    }
  };

  const saveAsTool = async (scriptId: string) => {
    if (!savedId) {
      notify(tr('pipelines.saveAsToolNeedSave'));
      return;
    }
    try {
      const tool = await api.post<Tool>(`/api/pipelines/${savedId}/scripts/${scriptId}/save-as-tool`, {});
      notify(tr('pipelines.saveAsToolDone', { name: tool.name }));
      setTools(await api.get<Tool[]>('/api/tools'));
    } catch (e) {
      notify(tr('common.opFailed', { message: (e as Error).message }));
    }
  };

  // 资源面板：搜索结果按当前页签过滤（复用全局搜索能力）
  const matchedIds = useMemo(() => {
    if (!panelSearch.active) return null;
    const kind = panelTab === 'tools' ? 'tool' : 'pipeline';
    return new Set(panelSearch.results.filter((r) => r.kind === kind).map((r) => r.id));
  }, [panelSearch.active, panelSearch.results, panelTab]);

  const visibleTools = matchedIds ? tools.filter((t) => matchedIds.has(t.id)) : tools;

  // 复用流水线：排除当前正在编辑的流水线
  const visiblePipelines = useMemo(
    () => pipelines.filter((p) => p.id !== id).filter((p) => !matchedIds || matchedIds.has(p.id)),
    [pipelines, id, matchedIds],
  );

  const toolGroups = useMemo(() => {
    const map = new Map<string, Tool[]>();
    for (const t of visibleTools) {
      const cat = t.category?.trim() || '';
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat)!.push(t);
    }
    return [...map.entries()];
  }, [visibleTools]);

  const pipelineGroups = useMemo(() => {
    const map = new Map<string, PipelineDef[]>();
    for (const p of visiblePipelines) {
      const cat = p.category?.trim() || '';
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat)!.push(p);
    }
    return [...map.entries()];
  }, [visiblePipelines]);

  const paramInputsFor = (script: PipelineScript): Tool | undefined =>
    script.source === 'tool' ? tools.find((x) => x.id === script.toolId) : undefined;

  const existingCategories = useMemo(
    () => [...new Set(tools.map((t) => t.category).filter(Boolean) as string[])],
    [tools],
  );

  // 工具图标：与工具页一致，按类型区分（应用优先用自带图标）
  const toolIcon = (tool: Tool, size = 14) => {
    if (tool.app?.icon) return <img src={tool.app.icon} width={size} height={size} alt="" />;
    const Icon = tool.type === 'command' ? IconCommand : tool.type === 'file' ? IconFolder
      : tool.type === 'bookmark' ? IconBookmark : IconTools;
    return <Icon size={size} />;
  };
  const toolTypeLabel = (type: Tool['type']) =>
    type === 'command' ? tr('tools.typeCommand') : type === 'file' ? tr('tools.typeFile')
      : type === 'bookmark' ? tr('tools.typeBookmark') : tr('tools.typeApp');

  // ---- 资源面板（工具 / 复用流水线）：搜索、分类折叠、多选整组拖拽 ----
  const switchPanelTab = (tab: 'tools' | 'pipelines') => {
    setPanelTab(tab);
    setPanelSel(new Set());
    panelSearch.clear();
    if (tab === 'pipelines') void loadPipelines();
  };

  const togglePanelItem = (itemId: string) =>
    setPanelSel((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });

  const togglePanelGroup = (ids: string[], select: boolean) =>
    setPanelSel((prev) => {
      const next = new Set(prev);
      for (const gid of ids) {
        if (select) next.add(gid);
        else next.delete(gid);
      }
      return next;
    });

  const setPanelMultiMode = (v: boolean) => {
    setPanelMulti(v);
    if (!v) setPanelSel(new Set());
  };

  const startDragItems = (e: React.DragEvent, ids: string[]) => {
    e.dataTransfer.setData(
      panelTab === 'tools' ? 'application/x-wb-tools' : 'application/x-wb-pipelines',
      JSON.stringify(ids),
    );
    e.dataTransfer.effectAllowed = 'copy';
  };

  const renderPanelItem = (item: PanelEntry) => {
    const checked = panelMulti && panelSel.has(item.id);
    const dragIds = panelMulti && checked && panelSel.size > 1 ? [...panelSel] : [item.id];
    return (
      <div
        className={`tool-panel-item ${checked ? 'selected' : ''}`}
        key={item.id}
        draggable
        onDragStart={(e) => startDragItems(e, dragIds)}
        onClick={panelMulti ? () => togglePanelItem(item.id) : undefined}
        title={item.name}
      >
        {panelMulti && (
          <input
            type="checkbox"
            className="panel-check"
            checked={checked}
            onChange={() => togglePanelItem(item.id)}
            onClick={(e) => e.stopPropagation()}
            aria-label={item.name}
          />
        )}
        {item.icon}
        <span>{item.name}</span>
      </div>
    );
  };

  const renderPanelGroups = (groups: Array<[string, PanelEntry[]]>, emptyLabel: string) => {
    if (groups.length === 0) return <div className="field-hint">{emptyLabel}</div>;
    // 搜索中：平铺展示匹配结果
    if (panelSearch.active) {
      const flat = groups.flatMap(([, list]) => list);
      return <div className="tool-panel-group">{flat.map(renderPanelItem)}</div>;
    }
    return groups.map(([cat, list]) => {
      const key = `${panelTab}:${cat || '__none__'}`;
      const open = Boolean(openGroups[key]);
      const ids = list.map((x) => x.id);
      const allSelected = panelMulti && ids.length > 0 && ids.every((x) => panelSel.has(x));
      const someSelected = panelMulti && !allSelected && ids.some((x) => panelSel.has(x));
      return (
        <div className="tool-panel-group" key={key}>
          <div className="tool-panel-group-head">
            {panelMulti && (
              <input
                type="checkbox"
                className="panel-check"
                checked={allSelected}
                ref={(el) => {
                  if (el) el.indeterminate = someSelected;
                }}
                onChange={(e) => togglePanelGroup(ids, e.target.checked)}
                aria-label={cat || tr('item.uncategorized')}
              />
            )}
            <button
              type="button"
              className="group-toggle"
              onClick={() => setOpenGroups((g) => ({ ...g, [key]: !g[key] }))}
              aria-expanded={open}
            >
              <IconChevronDown size={14} className={`group-chevron ${open ? '' : 'collapsed'}`} />
              <span className="tool-panel-group-title">{cat || tr('item.uncategorized')}</span>
              <span className="group-count">{list.length}</span>
            </button>
          </div>
          {open && list.map(renderPanelItem)}
        </div>
      );
    });
  };

  const toolEntries: Array<[string, PanelEntry[]]> = toolGroups.map(([cat, list]) => [
    cat,
    list.map((t) => ({ id: t.id, name: t.name, icon: toolIcon(t) })),
  ]);
  const pipelineEntries: Array<[string, PanelEntry[]]> = pipelineGroups.map(([cat, list]) => [
    cat,
    list.map((p) => ({ id: p.id, name: p.name, icon: <IconPipelines size={14} /> })),
  ]);

  /** 预执行草稿（整条 / 单步骤 / 单脚本）：不落库、不产生执行记录 */
  const runPreview = async (previewSteps: PipelineStep[]) => {
    const runnable = previewSteps.filter((s) => (s.scripts ?? []).length > 0);
    if (runnable.length === 0) {
      notify(tr('pipelines.previewNoScripts'));
      return;
    }
    setPreviewOpen(true);
    setPreviewRunning(true);
    setPreviewResult(null);
    setPreviewError(undefined);
    try {
      const res = await api.post<PreviewResult>('/api/pipelines/preview', { steps: runnable }, { noRetry: true });
      setPreviewResult(res);
    } catch (e) {
      setPreviewError((e as Error).message);
    } finally {
      setPreviewRunning(false);
    }
  };

  if (loading) {
    return (
      <div className="page">
        <div className="empty">
          <div className="empty-title">{tr('common.loading')}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="toolbar">
        <button className="btn secondary" onClick={() => navigate('/pipelines')}>
          {tr('pipelines.back')}
        </button>
        <div className="toolbar-spacer" />
        <button className="btn secondary" onClick={() => void runPreview(steps)} disabled={previewRunning}>
          <IconPlay size={14} /> {tr('pipelines.previewPipeline')}
        </button>
        <button className="btn" onClick={() => void save()} disabled={saving}>
          {saving ? tr('common.saving') : tr('common.save')}
        </button>
      </div>

      <div className={`editor-layout ${panelOpen ? '' : 'single'}`}>
        <div className="editor-main form">
          {/* 名称 */}
          <div className="form-row">
            <label>{tr('pipelines.fieldName')}</label>
            <input value={name} placeholder={tr('pipelines.namePlaceholder')} onChange={(e) => setName(e.target.value)} />
          </div>

          {/* 描述 + Markdown 预览 */}
          <div className="form-row">
            <label>{tr('pipelines.fieldDesc')}</label>
            <div className="desc-toolbar">
              <div className="mode-switch" role="group">
                <button type="button" className={`mode-btn ${!descPreview ? 'active' : ''}`} onClick={() => setDescPreview(false)}>
                  {tr('pipelines.editMode')}
                </button>
                <button type="button" className={`mode-btn ${descPreview ? 'active' : ''}`} onClick={() => setDescPreview(true)}>
                  {tr('pipelines.preview')}
                </button>
              </div>
            </div>
            {descPreview ? (
              <div className="md-preview">
                {description.trim() ? (
                  <MarkdownBlock text={description.replace(/<!--\s*wb:steps:(start|end)\s*-->/g, '')} />
                ) : (
                  <div className="field-hint">{tr('pipelines.descPreviewEmpty')}</div>
                )}
              </div>
            ) : (
              <AutoGrowTextarea
                className="desc-input"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={tr('pipelines.descPlaceholder')}
                minRows={3}
                maxHeight={220}
              />
            )}
          </div>

          {/* 展示设置：置顶 / 收藏 / 分类 / 危险程度 */}
          <div className="form-section">
            <div className="form-section-head">
              <div>
                <span className="form-section-title">{tr('modules.displaySection')}</span>
                <span className="form-section-hint">{tr('tools.displayHint')}</span>
              </div>
            </div>
            <div className="toggle-grid">
              <ToggleRow icon="pin" title={tr('modules.pinTitle')} desc={tr('modules.pinDesc')} checked={pinned} onChange={setPinned} />
              <ToggleRow icon="star" title={tr('modules.favTitle')} desc={tr('tools.favDesc')} checked={favorite} onChange={setFavorite} accent="warning" />
            </div>
            <CategoryInput value={category} onChange={setCategory} existing={existingCategories} />
            <div className="form-row risk-field">
              <label>{tr('tools.riskLabel')}</label>
              <div className="risk-options" role="radiogroup" aria-label={tr('tools.riskLabel')}>
                <button type="button" className={`risk-option risk-none ${risk === '' ? 'active' : ''}`} onClick={() => setRisk('')} role="radio" aria-checked={risk === ''}>
                  <span className="risk-dot" /> {tr('tools.riskNone')}
                </button>
                <button type="button" className={`risk-option risk-low ${risk === 'low' ? 'active' : ''}`} onClick={() => setRisk('low')} role="radio" aria-checked={risk === 'low'}>
                  <span className="risk-dot" /> {tr('tools.riskLow')}
                </button>
                <button type="button" className={`risk-option risk-medium ${risk === 'medium' ? 'active' : ''}`} onClick={() => setRisk('medium')} role="radio" aria-checked={risk === 'medium'}>
                  <span className="risk-dot" /> {tr('tools.riskMedium')}
                </button>
                <button type="button" className={`risk-option risk-high ${risk === 'high' ? 'active' : ''}`} onClick={() => setRisk('high')} role="radio" aria-checked={risk === 'high'}>
                  <span className="risk-dot" /> {tr('tools.riskHigh')}
                </button>
              </div>
            </div>
          </div>

          {/* 步骤（可接收工具拖拽；也可拖入流水线复用其步骤） */}
          <div
            className="form-section"
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('application/x-wb-pipelines')) e.preventDefault();
            }}
            onDrop={onDropPipeline}
          >
            <div className="form-section-head">
              <div>
                <span className="form-section-title">{tr('pipelines.stepsSection')}</span>
                <span className="form-section-hint">{tr('pipelines.dragToolHint')}</span>
              </div>
              <button className="btn secondary small" type="button" onClick={addStep}>
                <IconPlus size={14} /> {tr('pipelines.addStep')}
              </button>
            </div>

            {steps.length === 0 && <div className="field-hint">{tr('pipelines.noStepsWarn')}</div>}

            {steps.map((step, si) => (
              <div className="step-card" key={step.id} onDragOver={(e) => e.preventDefault()} onDrop={(e) => onDropTool(si, e)}>
                <div className="step-card-head">
                  <div className="step-head-left">
                    <span className="step-index">{tr('pipeline.step', { index: si + 1 })}</span>
                    <input className="step-name-input" value={step.name} placeholder={tr('pipelines.stepNamePlaceholder')} onChange={(e) => patchStep(si, { name: e.target.value })} />
                    {step.scripts.length > 1 && (
                      <select className="step-mode-select" value={step.mode} onChange={(e) => patchStep(si, { mode: e.target.value as PipelineStep['mode'] })}>
                        <option value="serial">{tr('pipeline.modeSerial')}</option>
                        <option value="parallel">{tr('pipeline.modeParallel')}</option>
                      </select>
                    )}
                  </div>
                  <div className="step-head-actions">
                    <button
                      className="icon-btn"
                      onClick={() => void runPreview([step])}
                      disabled={previewRunning}
                      title={tr('pipelines.previewStep')}
                    >
                      <IconPlay size={15} />
                    </button>
                    <button className="icon-btn" onClick={() => moveStep(si, -1)} disabled={si === 0} title="↑">
                      <IconChevronUp size={15} />
                    </button>
                    <button className="icon-btn" onClick={() => moveStep(si, 1)} disabled={si === steps.length - 1} title="↓">
                      <IconChevronDown size={15} />
                    </button>
                    <button className="step-remove" onClick={() => removeStep(si)} title={tr('pipelines.removeStep')}>
                      <IconTrash size={15} />
                    </button>
                  </div>
                </div>

                {step.scripts.length === 0 && (
                  <div className="drop-hint">
                    <IconGrip size={14} /> {tr('pipelines.dropHere')}
                  </div>
                )}

                {step.scripts.map((script, scIdx) => {
                  const tool = paramInputsFor(script);
                  const missing = script.source === 'tool' && !tool;
                  const toolParams = tool?.command?.params ?? [];
                  const detailOpen = Boolean(openScripts[script.id]);
                  return (
                    <div className="script-card" key={script.id}>
                      <div className="script-card-head">
                        <span className={`type-chip ${script.source === 'tool' ? 'tool' : 'inline'}`}>
                          {script.source === 'tool' ? tr('pipelines.scriptFromToolTag') : tr('pipelines.scriptInlineTag')}
                        </span>
                        <span className="script-label">{script.label || '—'}</span>
                        {missing && <span className="flag flag-risk risk-high">{tr('pipelines.toolMissingBadge')}</span>}
                        <div className="script-card-actions">
                          <button
                            className="icon-btn"
                            onClick={() =>
                              void runPreview([
                                { id: step.id, name: step.name, kind: step.kind, mode: 'serial', scripts: [script] },
                              ])
                            }
                            disabled={previewRunning}
                            title={tr('pipelines.previewScript')}
                          >
                            <IconPlay size={14} />
                          </button>
                          {script.source === 'tool' && (
                            <button
                              className="icon-btn"
                              onClick={() => setOpenScripts((m) => ({ ...m, [script.id]: !m[script.id] }))}
                              title={detailOpen ? tr('pipelines.collapseDetail') : tr('pipelines.expandDetail')}
                              aria-expanded={detailOpen}
                            >
                              <IconChevronDown size={14} className={`group-chevron ${detailOpen ? '' : 'collapsed'}`} />
                            </button>
                          )}
                          <button className="icon-btn" onClick={() => moveScript(si, script.id, -1)} disabled={scIdx === 0}>
                            <IconChevronUp size={14} />
                          </button>
                          <button className="icon-btn" onClick={() => moveScript(si, script.id, 1)} disabled={scIdx === step.scripts.length - 1}>
                            <IconChevronDown size={14} />
                          </button>
                          {script.source === 'inline' && (
                            <button className="btn small secondary" onClick={() => void saveAsTool(script.id)}>
                              {tr('pipelines.saveScriptAsTool')}
                            </button>
                          )}
                          <button className="row-remove" onClick={() => removeScript(si, script.id)} title={tr('common.remove')}>
                            <IconTrash size={14} />
                          </button>
                        </div>
                      </div>

                      {script.source === 'inline' && (
                        <InlineScriptFields script={script} onChange={(patch) => patchScript(si, script.id, patch)} />
                      )}

                      {/* 引用工具：默认折叠，展开后只读查看工具详情（不可编辑） */}
                      {script.source === 'tool' && detailOpen && (
                        <>
                          <div className="tool-detail">
                            <div className="tool-detail-meta">
                              {tool ? (
                                <>
                                  <span className="tool-detail-type">
                                    {toolIcon(tool, 15)} {toolTypeLabel(tool.type)}
                                  </span>
                                  {tool.category && <span className="tool-detail-cat">{tool.category}</span>}
                                </>
                              ) : (
                                <span className="tool-detail-type">{tr('pipelines.toolMissingBadge')}</span>
                              )}
                              <span className="tool-detail-readonly">{tr('pipelines.toolDetailReadonly')}</span>
                            </div>

                            {missing && <div className="field-hint">{tr('pipelines.toolMissingWarn')}</div>}

                            {tool && (
                              <>
                                {tool.description?.trim() && (
                                  <div className="tool-detail-desc">
                                    <MarkdownBlock text={tool.description} />
                                  </div>
                                )}
                                <div className="tool-detail-fields">
                                  {tool.type === 'command' && (
                                    <div className="tool-detail-field">
                                      <span className="step-label">{tr('pipelines.toolDetailCommand')}</span>
                                      <code>
                                        {tool.command?.start.steps.map((s) => s.command).filter(Boolean).join(' && ') || '—'}
                                      </code>
                                    </div>
                                  )}
                                  {tool.type === 'file' && (
                                    <div className="tool-detail-field">
                                      <span className="step-label">{tr('pipelines.toolDetailPath')}</span>
                                      <code>{tool.file?.path || '—'}</code>
                                    </div>
                                  )}
                                  {tool.type === 'bookmark' && (
                                    <div className="tool-detail-field">
                                      <span className="step-label">{tr('pipelines.toolDetailUrl')}</span>
                                      <code>{tool.bookmark?.url || '—'}</code>
                                    </div>
                                  )}
                                  {tool.type === 'app' && (
                                    <div className="tool-detail-field">
                                      <span className="step-label">{tr('pipelines.toolDetailApp')}</span>
                                      <code>{tool.app?.displayName || tool.app?.appId || '—'}</code>
                                    </div>
                                  )}
                                </div>
                              </>
                            )}
                          </div>

                          {toolParams.length > 0 && (
                            <div className="step-grid">
                              {toolParams.map((p) => (
                                <label className="step-field" key={p.name}>
                                  <span className="step-label">
                                    {p.label || p.name}
                                    {p.required && <span className="required-star"> *</span>}
                                  </span>
                                  <input
                                    value={script.args?.[p.name] ?? ''}
                                    placeholder={tr('pipelines.paramSetHint')}
                                    onChange={(e) => patchScript(si, script.id, { args: { ...(script.args ?? {}), [p.name]: e.target.value } })}
                                  />
                                </label>
                              ))}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}

                <div className="script-add-row">
                  <button className="btn secondary small" onClick={() => addInlineScript(si)}>
                    <IconPlus size={13} /> {tr('pipelines.addInlineScript')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* 右侧资源面板：默认折叠；工具 / 复用流水线；支持搜索、分类折叠与多选整组拖拽 */}
        {panelOpen ? (
          <aside className="editor-aside">
            <div className="panel-head">
              <div className="mode-switch" role="group">
                <button
                  type="button"
                  className={`mode-btn ${panelTab === 'tools' ? 'active' : ''}`}
                  onClick={() => switchPanelTab('tools')}
                >
                  {tr('pipelines.toolPanelTools')}
                </button>
                <button
                  type="button"
                  className={`mode-btn ${panelTab === 'pipelines' ? 'active' : ''}`}
                  onClick={() => switchPanelTab('pipelines')}
                >
                  {tr('pipelines.toolPanelPipelines')}
                </button>
              </div>
              <button
                type="button"
                className={`panel-multi-btn ${panelMulti ? 'active' : ''}`}
                onClick={() => setPanelMultiMode(!panelMulti)}
                aria-pressed={panelMulti}
                title={tr('pipelines.multiSelectHint')}
              >
                {tr('pipelines.multiSelect')}
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setPanelOpen(false)}
                title={tr('pipelines.panelCollapse')}
              >
                <IconClose size={15} />
              </button>
            </div>

            <div className="tool-panel-search">
              <IconSearch size={15} />
              <input
                value={panelSearch.query}
                placeholder={
                  panelTab === 'tools'
                    ? tr('pipelines.toolPanelSearchPlaceholder')
                    : tr('pipelines.reuseSearchPlaceholder')
                }
                onChange={(e) => panelSearch.search(e.target.value)}
              />
              {panelSearch.active && (
                <button className="icon-btn" onClick={panelSearch.clear} title={tr('common.closeSearch')}>
                  <IconClose size={14} />
                </button>
              )}
            </div>

            {panelTab === 'pipelines' && (
              <div className="panel-hint">
                <IconGrip size={13} /> {tr('pipelines.reuseDropHint')}
              </div>
            )}

            <div className="panel-body">
              {panelTab === 'tools'
                ? renderPanelGroups(toolEntries, tr('pipelines.toolPanelEmpty'))
                : renderPanelGroups(pipelineEntries, tr('pipelines.reuseEmpty'))}
            </div>

            {panelMulti && panelSel.size > 0 && (
              <div
                className="panel-selection"
                draggable
                onDragStart={(e) => startDragItems(e, [...panelSel])}
                title={tr('pipelines.dragSelectedHint')}
              >
                <IconGrip size={14} />
                <span>{tr('pipelines.selectedCount', { count: panelSel.size })}</span>
                <span className="panel-selection-hint">{tr('pipelines.dragSelectedHint')}</span>
              </div>
            )}
          </aside>
        ) : (
          <button
            type="button"
            className="panel-fab"
            onClick={() => setPanelOpen(true)}
            title={tr('pipelines.panelExpand')}
          >
            <IconTools size={18} />
            <span>{tr('pipelines.panelExpand')}</span>
          </button>
        )}
      </div>

      {notice && (
        <div className="notice">{notice}</div>
      )}

      {previewOpen && (
        <PreviewResultModal
          result={previewResult}
          running={previewRunning}
          error={previewError}
          onClose={() => setPreviewOpen(false)}
        />
      )}
    </div>
  );
}
