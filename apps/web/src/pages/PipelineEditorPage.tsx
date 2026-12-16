import { useEffect, useRef, useState } from 'react';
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
} from '@workbench/shared';
import { api } from '../api/client';
import { useI18n } from '../i18n';
import { syncStepMarkdown } from '../pipeline/step-markdown';
import { PathPickerInput } from '../components/PathPickerInput';
import { ParamEditor } from '../components/runtime/ParamEditor';
import { CategoryInput } from '../components/ItemSettings';
import {
  IconPlus,
  IconTrash,
  IconChevronDown,
  IconChevronUp,
  IconGrip,
  IconCommand,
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

/** 内联脚本字段编辑器（复用命令行工具的可配置项，但不展示前台/后台） */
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

  return (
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
                onChange={(e) => setStep({ command: e.target.value, runtime: { kind, entry: e.target.value, ...(kind === 'java' ? { entryKind } : {}) } })}
              />
            ) : (
              <PathPickerInput
                value={entry}
                onChange={(v) => setStep({ command: v, runtime: { kind, entry: v, ...(kind === 'java' ? { entryKind } : {}) } })}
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
            <select
              value={step.type}
              onChange={(e) => setStep({ type: e.target.value as Step['type'] })}
            >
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
              <PathPickerInput
                value={step.command}
                onChange={(v) => setStep({ command: v })}
                kinds={['file']}
                placeholder={t('pipeline.pickScript')}
              />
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
        <input
          type="number"
          min={0}
          value={step.timeout}
          onChange={(e) => setStep({ timeout: Number(e.target.value) })}
        />
      </label>

      <div className="step-field step-field-full">
        <ParamEditor params={script.params ?? []} onChange={(next) => onChange({ params: next })} />
      </div>
    </div>
  );
}

export function PipelineEditorPage() {
  const { t: tr } = useI18n();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const isNew = !id;

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [risk, setRisk] = useState<RiskLevel | ''>('');
  const [category, setCategory] = useState('');
  const [steps, setSteps] = useState<PipelineStep[]>([]);
  const [tools, setTools] = useState<Tool[]>([]);
  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [savedId, setSavedId] = useState<string | undefined>(id);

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

  /** 更新步骤并同步描述标记块 */
  const applySteps = (next: PipelineStep[]) => {
    setSteps(next);
    setDescription((prev) => syncStepMarkdown(prev, next));
  };

  const addStep = () => {
    const step: PipelineStep = { id: newId(), name: '', kind: 'script', mode: 'serial', scripts: [] };
    applySteps([...steps, step]);
  };
  const removeStep = (idx: number) => applySteps(steps.filter((_, i) => i !== idx));
  const moveStep = (idx: number, dir: -1 | 1) => {
    const j = idx + dir;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[idx], next[j]] = [next[j], next[idx]];
    applySteps(next);
  };
  const patchStep = (idx: number, patch: Partial<PipelineStep>) => {
    applySteps(steps.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  };

  const addInlineScript = (stepIdx: number) => {
    const script: PipelineScript = {
      id: newId(),
      source: 'inline',
      label: '',
      step: { ...EMPTY_STEP },
      params: [],
    };
    patchStep(stepIdx, { scripts: [...steps[stepIdx].scripts, script] });
  };
  const addToolScript = (stepIdx: number, tool: Tool) => {
    const script: PipelineScript = {
      id: newId(),
      source: 'tool',
      toolId: tool.id,
      label: tool.name,
    };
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

  // 拖拽工具到步骤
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

  // 右侧工具面板按分类分组
  const toolGroups = (() => {
    const map = new Map<string, Tool[]>();
    for (const t of tools) {
      const cat = t.category?.trim() || '';
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat)!.push(t);
    }
    return [...map.entries()];
  })();

  const paramInputsFor = (script: PipelineScript): Tool | undefined =>
    script.source === 'tool' ? tools.find((x) => x.id === script.toolId) : undefined;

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
        <div className="spacer" />
        <button className="btn" onClick={() => void save()} disabled={saving}>
          {saving ? tr('common.saving') : tr('common.save')}
        </button>
      </div>

      <div className="editor-layout">
        {/* 左侧：基础属性 + 步骤 */}
        <div className="editor-main">
          <section className="form-section">
            <div className="form-section-head">
              <span className="form-section-title">{tr('pipelines.basicSection')}</span>
            </div>
            <div className="form-grid">
              <div className="form-row">
                <label>{tr('pipelines.fieldName')}</label>
                <input value={name} placeholder={tr('pipelines.namePlaceholder')} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="form-row">
                <label>{tr('tools.riskLabel')}</label>
                <select value={risk} onChange={(e) => setRisk(e.target.value as RiskLevel | '')}>
                  <option value="">{tr('tools.riskNone')}</option>
                  <option value="low">{tr('tools.riskLow')}</option>
                  <option value="medium">{tr('tools.riskMedium')}</option>
                  <option value="high">{tr('tools.riskHigh')}</option>
                </select>
              </div>
            </div>
            <CategoryInput
              value={category}
              onChange={setCategory}
              existing={[...new Set(tools.map((t) => t.category).filter(Boolean) as string[])]}
            />
            <div className="form-row">
              <label>{tr('pipelines.fieldDesc')}</label>
              <textarea value={description} placeholder={tr('pipelines.descPlaceholder')} onChange={(e) => setDescription(e.target.value)} rows={4} />
            </div>
          </section>

          <section className="form-section">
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
              <div
                className="step-card"
                key={step.id}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => onDropTool(si, e)}
              >
                <div className="step-card-head">
                  <div className="step-head-left">
                    <span className="step-index">{tr('pipeline.step', { index: si + 1 })}</span>
                    <input
                      className="step-name-input"
                      value={step.name}
                      placeholder={tr('pipelines.stepNamePlaceholder')}
                      onChange={(e) => patchStep(si, { name: e.target.value })}
                    />
                    {step.scripts.length > 1 && (
                      <select
                        className="step-mode-select"
                        value={step.mode}
                        onChange={(e) => patchStep(si, { mode: e.target.value as PipelineStep['mode'] })}
                      >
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
                                onChange={(e) =>
                                  patchScript(si, script.id, {
                                    args: { ...(script.args ?? {}), [p.name]: e.target.value },
                                  })
                                }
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
          </section>
        </div>

        {/* 右侧：工具面板 */}
        <aside className="editor-aside">
          <div className="form-section-head">
            <span className="form-section-title">{tr('pipelines.toolPanel')}</span>
          </div>
          {tools.length === 0 ? (
            <div className="field-hint">{tr('pipelines.toolPanelEmpty')}</div>
          ) : (
            toolGroups.map(([cat, list]) => (
              <div className="tool-panel-group" key={cat || '__none__'}>
                <div className="tool-panel-group-title">{cat || tr('item.uncategorized')}</div>
                {list.map((tool) => (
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
                ))}
              </div>
            ))
          )}
        </aside>
      </div>

      {notice && (
        <div
          style={{
            position: 'fixed',
            bottom: 20,
            left: '50%',
            transform: 'translateX(-50%)',
            background: 'rgba(30,30,30,0.92)',
            color: '#fff',
            padding: '8px 16px',
            borderRadius: 8,
            zIndex: 2000,
            maxWidth: '70vw',
          }}
        >
          {notice}
        </div>
      )}
    </div>
  );
}
