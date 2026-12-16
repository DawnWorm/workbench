import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type {
  JavaEntryKind,
  PipelineDef,
  PipelineScript,
  PipelineStep,
  RiskLevel,
  RuntimeKind,
  Step,
  Tool,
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
import { MarkdownBlock } from '../components/agent/MarkdownBlock';
import {
  IconPlus,
  IconTrash,
  IconChevronDown,
  IconChevronUp,
  IconGrip,
  IconCommand,
  IconSearch,
  IconClose,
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

export function PipelineEditorPage() {
  const { t: tr } = useI18n();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const isNew = !id;

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [pinned, setPinned] = useState(false);
  const [favorite, setFavorite] = useState(false);
  const [risk, setRisk] = useState<RiskLevel | ''>('');
  const [category, setCategory] = useState('');
  const [steps, setSteps] = useState<PipelineStep[]>([]);
  const [tools, setTools] = useState<Tool[]>([]);
  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [savedId, setSavedId] = useState<string | undefined>(id);
  const [descPreview, setDescPreview] = useState(false);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});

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

  // 加载流水线
  useEffect(() => {
    if (!id) return;
    void (async () => {
      try {
        const p = await api.get<PipelineDef>(`/api/pipelines/${id}`);
        setName(p.name);
        setDescription(p.description);
        setPinned(Boolean(p.pinned));
        setFavorite(Boolean(p.favorite));
        setRisk(p.risk ?? '');
        setCategory(p.category ?? '');
        setSteps(p.steps);
        setSavedId(p.id);
      } catch (e) {
        notify(tr('common.opFailed', { message: (e as Error).message }));
      } finally {
        setLoading(false);
      }
    })();
  }, [id]);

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
  const addToolScript = (stepIdx: number, tool: Tool) => {
    const script: PipelineScript = { id: newId(), source: 'tool', toolId: tool.id, label: tool.name };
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

  const onDropTool = (stepIdx: number, e: React.DragEvent) => {
    e.preventDefault();
    const toolId = e.dataTransfer.getData('application/x-wb-tool');
    const tool = tools.find((x) => x.id === toolId);
    if (tool) addToolScript(stepIdx, tool);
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
        navigate(`/pipelines/${created.id}/edit`, { replace: true });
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

  // 工具面板：搜索结果过滤（复用工具页搜索能力）
  const matchedIds = useMemo(() => {
    if (!panelSearch.active) return null;
    return new Set(panelSearch.results.filter((r) => r.kind === 'tool').map((r) => r.id));
  }, [panelSearch.active, panelSearch.results]);

  const visibleTools = matchedIds ? tools.filter((t) => matchedIds.has(t.id)) : tools;

  const toolGroups = useMemo(() => {
    const map = new Map<string, Tool[]>();
    for (const t of visibleTools) {
      const cat = t.category?.trim() || '';
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat)!.push(t);
    }
    return [...map.entries()];
  }, [visibleTools]);

  const paramInputsFor = (script: PipelineScript): Tool | undefined =>
    script.source === 'tool' ? tools.find((x) => x.id === script.toolId) : undefined;

  const existingCategories = useMemo(
    () => [...new Set(tools.map((t) => t.category).filter(Boolean) as string[])],
    [tools],
  );

  const renderToolItem = (tool: Tool) => (
    <div
      className="tool-panel-item"
      key={tool.id}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-wb-tool', tool.id);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      title={tool.name}
    >
      <IconCommand size={14} />
      <span>{tool.name}</span>
    </div>
  );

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
        <button className="btn" onClick={() => void save()} disabled={saving}>
          {saving ? tr('common.saving') : tr('common.save')}
        </button>
      </div>

      <div className="editor-layout">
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

          {/* 步骤 */}
          <div className="form-section">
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
                  return (
                    <div className="script-card" key={script.id}>
                      <div className="script-card-head">
                        <span className={`type-chip ${script.source === 'tool' ? 'tool' : 'inline'}`}>
                          {script.source === 'tool' ? tr('pipelines.scriptFromToolTag') : tr('pipelines.scriptInlineTag')}
                        </span>
                        <span className="script-label">{script.label || '—'}</span>
                        {missing && <span className="flag flag-risk risk-high">{tr('pipelines.toolMissingBadge')}</span>}
                        <div className="script-card-actions">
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

                      {script.source === 'tool' && tool && toolParams.length > 0 && (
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

        {/* 右侧：工具面板（分类默认折叠 + 搜索） */}
        <aside className="editor-aside">
          <div className="form-section-head">
            <span className="form-section-title">{tr('pipelines.toolPanel')}</span>
          </div>
          <div className="tool-panel-search">
            <IconSearch size={15} />
            <input
              value={panelSearch.query}
              placeholder={tr('pipelines.toolPanelSearchPlaceholder')}
              onChange={(e) => panelSearch.search(e.target.value)}
            />
            {panelSearch.active && (
              <button className="icon-btn" onClick={panelSearch.clear} title={tr('common.closeSearch')}>
                <IconClose size={14} />
              </button>
            )}
          </div>

          {tools.length === 0 ? (
            <div className="field-hint">{tr('pipelines.toolPanelEmpty')}</div>
          ) : panelSearch.active ? (
            // 搜索中：平铺展示匹配结果
            <div className="tool-panel-group">
              {visibleTools.length === 0 ? (
                <div className="field-hint">{tr('pipelines.toolPanelEmpty')}</div>
              ) : (
                visibleTools.map(renderToolItem)
              )}
            </div>
          ) : (
            toolGroups.map(([cat, list]) => {
              const key = cat || '__none__';
              const open = Boolean(openGroups[key]);
              return (
                <div className="tool-panel-group" key={key}>
                  <button
                    type="button"
                    className="tool-panel-group-head"
                    onClick={() => setOpenGroups((g) => ({ ...g, [key]: !g[key] }))}
                    aria-expanded={open}
                  >
                    <IconChevronDown size={14} className={`group-chevron ${open ? '' : 'collapsed'}`} />
                    <span className="tool-panel-group-title">{cat || tr('item.uncategorized')}</span>
                    <span className="group-count">{list.length}</span>
                  </button>
                  {open && list.map(renderToolItem)}
                </div>
              );
            })
          )}
        </aside>
      </div>

      {notice && (
        <div className="notice">{notice}</div>
      )}
    </div>
  );
}
