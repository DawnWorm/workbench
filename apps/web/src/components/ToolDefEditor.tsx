import { useRef, useState } from 'react';
import type { HealthCheck, RiskLevel, Step, Tool, ToolParam, ToolType, PipelineStep, PreviewResult } from '@workbench/shared';
import { api } from '../api/client';
import { useI18n } from '../i18n';
import { PathPickerInput } from './PathPickerInput';
import { PipelineEditor } from './PipelineEditor';
import { PreviewResultModal } from './PreviewResultModal';
import { ToggleRow, CategoryInput } from './ItemSettings';
import { AutoGrowTextarea } from './AutoGrowTextarea';
import { ParamEditor } from './runtime/ParamEditor';
import { RuntimePreview } from './runtime/RuntimePreview';
import { AppPicker } from './AppPicker';
import { appIdPlaceholder } from './platform';
import { IconClose, IconPlay, IconTools } from './Icons';

const EMPTY_STEP: Step = {
  name: '',
  type: 'inline',
  command: '',
  shell: 'bash',
  timeout: 60,
  display: 'background',
  onFail: 'abort',
};

export interface ToolDefPayload {
  name: string;
  description: string;
  type: ToolType;
  pinned: boolean;
  favorite: boolean;
  category?: string;
  risk: RiskLevel | null;
  command?: { start: { steps: Step[] }; stop: { steps: Step[] }; healthChecks: HealthCheck[] };
  params?: ToolParam[];
  runtimeOverride?: { locked: boolean } | null;
  file?: { path: string };
  app?: { appId: string; displayName?: string };
  bookmark?: { url: string; browser?: string; folder?: string };
}

/**
 * 工具定义编辑器（受控草稿）：
 * - mode='page'：工具页新建/编辑（ToolsPage 传 initial + onSubmit 负责落库）；
 * - mode='draft'：笔记派生（fork）弹窗内使用，保存只写回笔记快照，不落库。
 */
export function ToolDefEditor({
  initial,
  existingCategories = [],
  mode = 'page',
  onCancel,
  onSubmit,
}: {
  initial?: Tool;
  existingCategories?: string[];
  mode?: 'page' | 'draft';
  onCancel: () => void;
  onSubmit: (payload: ToolDefPayload) => Promise<void> | void;
}) {
  const { t } = useI18n();
  const draft = mode === 'draft';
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
    const payload: ToolDefPayload = {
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
      await onSubmit(payload);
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
    <>
      <div className="form">
          <div className="form-grid">
            <div className="form-row">
              <label>{t('modules.fieldName')}</label>
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="form-row">
              <label>{t('tools.fieldType')}</label>
              <select value={type} disabled={draft} onChange={(e) => setType(e.target.value as ToolType)}>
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
                {initial && !draft && <RuntimePreview toolId={initial.id} />}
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
        <button className="btn secondary" onClick={onCancel}>{t('common.cancel')}</button>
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
    </>
  );
}

