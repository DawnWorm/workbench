import { useEffect, useMemo, useRef, useState } from 'react';
import {
  currentExecPlatform,
  parseNoteExecUnits,
  type ExecLanguage,
  type Note,
  type NoteColorKey,
  type NoteExecConfig,
  type NoteExecConfigInput,
  type NoteExecUnit,
  type Notebook,
  type PipelineDef,
  type Tool,
} from '@workbench/shared';
import { api } from '../../api/client';
import { useSearch } from '../../api/useSearch';
import { useI18n } from '../../i18n';
import { notesApi } from '../../api/notes';
import { ToggleRow } from '../ItemSettings';
import {
  IconClose,
  IconPipelines,
  IconPlay,
  IconSearch,
  IconSettings,
  IconTools,
  IconUpload,
} from '../Icons';
import { NoteColorPicker } from './NoteColorPicker';
import { MarkdownBodyEditor, type MarkdownBodyEditorHandle } from './MarkdownBodyEditor';
import { resolveNoteAssetUrl } from './noteMarkdown';
import { rewriteAssetRefs, scanLocalImageRefs } from './mdImport';
import { NEW_DRAFT_KEY, removeDraft, saveDraft as persistDraft, type NoteDraftRecord } from './noteDrafts';
import {
  listExecUnitVariants,
  materializeEntityBody,
  removeExecUnit,
  upsertExecUnit,
  type ExecVariants,
} from './noteExecEditor';
import { ExecUnitEditor } from './ExecUnitEditor';
import { NoteExecSettings } from './NoteExecSettings';

const ALLOWED_IMAGE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export interface NoteDraftSource {
  name: string;
  body: string;
  sourceFiles: Map<string, File>;
  /** 导入时选择的「标记为可执行」（默认否） */
  executable?: boolean;
}

export interface NoteEditorViewProps {
  /** 省略 = 新建 */
  note?: Note;
  notebooks: Notebook[];
  /** 新建时预填的归属（空分组组头「新建笔记」） */
  defaultNotebookId?: string;
  /** 草稿保存时用于名称冲突加后缀 */
  existingNames?: string[];
  /** 外部 Markdown 导入草稿模式：保存走 create → upload → update 三步 */
  draft?: NoteDraftSource;
  /** 草稿队列标题（如「草稿 2 / 5」） */
  draftLabel?: string;
  /** 本地临时草稿（意外退出后恢复）：仅普通编辑/新建使用 */
  initialDraft?: NoteDraftRecord;
  onSaved: (note: Note) => void;
  onClose: () => void;
  onDiscarded?: () => void;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      resolve(result.includes(',') ? result.split(',')[1] : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(file);
  });
}

function uniqueName(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base} (${index})`)) index += 1;
  return `${base} (${index})`;
}

/** 在草稿资源中按相对路径找文件（支持目录前缀与唯一同名） */
function findDraftFile(files: Map<string, File>, ref: string): File | undefined {
  if (files.has(ref)) return files.get(ref);
  for (const [key, file] of files) {
    if (key.endsWith(`/${ref}`)) return file;
  }
  const base = ref.split('/').pop();
  const matches = [...files.entries()].filter(([key]) => key.split('/').pop() === base);
  return matches.length === 1 ? matches[0][1] : undefined;
}

interface InsertEntry {
  id: string;
  name: string;
  description: string;
}

/**
 * 笔记全页编辑器：顶部基础信息（名称/描述/颜色/笔记本/收藏/置顶）+ 正文编辑器（三模式）
 * + 工具/流水线嵌入（支持检索）+ 可执行笔记能力。
 * 正文编辑交由 `MarkdownBodyEditor`；本组件负责元数据、图片上传、执行单元与入库逻辑。
 * 草稿模式（外部 Markdown 导入）保存链路：create → uploadAsset → update；失败回滚。
 */
export function NoteEditorView(props: NoteEditorViewProps) {
  const { note, notebooks, defaultNotebookId, existingNames = [], draft, draftLabel, initialDraft, onSaved, onClose, onDiscarded } = props;
  const { t } = useI18n();

  // 本地草稿恢复：存在时优先使用草稿内容（未保存的最新编辑）
  const [name, setName] = useState(initialDraft?.name ?? note?.name ?? draft?.name ?? '');
  const [description, setDescription] = useState(initialDraft?.description ?? note?.description ?? '');
  const initialBody = useRef(initialDraft?.body ?? note?.body ?? draft?.body ?? '').current;
  // 有效正文（含超级模式在编辑中的块）：由 MarkdownBodyEditor 同步，用于脏检查 / 执行单元解析 / 入库
  const [effectiveBody, setEffectiveBody] = useState(initialBody);
  const [color, setColor] = useState<NoteColorKey | undefined>(initialDraft?.color ?? note?.color);
  const [favorite, setFavorite] = useState(Boolean(initialDraft?.favorite ?? note?.favorite));
  const [pinned, setPinned] = useState(Boolean(initialDraft?.pinned ?? note?.pinned));
  const [notebookId, setNotebookId] = useState(
    initialDraft?.notebookId ?? note?.notebookId ?? defaultNotebookId ?? '',
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  // 可执行笔记：开关 + 结构化编辑 + 执行设置
  const [executable, setExecutable] = useState(
    Boolean(initialDraft?.executable ?? note?.executable ?? draft?.executable ?? false),
  );
  const [execConfig, setExecConfig] = useState<NoteExecConfig | undefined>(note?.execConfig);
  const [execUnitEdit, setExecUnitEdit] = useState<{
    unit: NoteExecUnit;
    variants: ExecVariants;
    isNew: boolean;
    /** 新建时的插入偏移（光标位置）；编辑已有块时不使用 */
    offset?: number;
  } | null>(null);
  const [execSettingsOpen, setExecSettingsOpen] = useState(false);

  // 插图时若尚无 id，先创建笔记占位；关闭时若未保存则回收
  const [createdId, setCreatedId] = useState<string | undefined>(undefined);
  const savedRef = useRef(false);
  const editorRef = useRef<MarkdownBodyEditorHandle | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 插入工具 / 流水线：弹层 + 检索
  const [insertKind, setInsertKind] = useState<'tool' | 'pipeline' | null>(null);
  const [insertQuery, setInsertQuery] = useState('');
  const [tools, setTools] = useState<Tool[]>([]);
  const [pipelines, setPipelines] = useState<PipelineDef[]>([]);
  const [listsLoaded, setListsLoaded] = useState(false);
  const insertSearch = useSearch();

  const initial = useRef({
    name: note?.name ?? draft?.name ?? '',
    description: note?.description ?? '',
    body: note?.body ?? draft?.body ?? '',
    color: note?.color,
    favorite: Boolean(note?.favorite),
    pinned: Boolean(note?.pinned),
    notebookId: note?.notebookId ?? defaultNotebookId ?? '',
    executable: Boolean(note?.executable ?? draft?.executable ?? false),
  });
  const dirty =
    name !== initial.current.name ||
    description !== initial.current.description ||
    effectiveBody !== initial.current.body ||
    color !== initial.current.color ||
    favorite !== initial.current.favorite ||
    pinned !== initial.current.pinned ||
    notebookId !== initial.current.notebookId ||
    executable !== initial.current.executable;

  // ---------- 本地临时草稿：未保存内容自动落 localStorage，意外退出后可恢复 ----------
  const draftKey = note?.id ?? NEW_DRAFT_KEY;
  useEffect(() => {
    if (draft) return; // 导入草稿队列不参与本地临时存储
    const isDirty =
      name !== initial.current.name ||
      description !== initial.current.description ||
      effectiveBody !== initial.current.body ||
      color !== initial.current.color ||
      favorite !== initial.current.favorite ||
      pinned !== initial.current.pinned ||
      notebookId !== initial.current.notebookId ||
      executable !== initial.current.executable;
    if (!isDirty) {
      removeDraft(draftKey);
      return;
    }
    const timer = setTimeout(() => {
      persistDraft({
        key: draftKey,
        noteId: note?.id,
        name,
        description,
        body: effectiveBody,
        color,
        favorite,
        pinned,
        notebookId,
        executable,
        updatedAt: Date.now(),
      });
    }, 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, description, effectiveBody, color, favorite, pinned, notebookId, executable, draftKey, draft]);

  // 草稿模式：正文引用但未在所选文件中找到的图片（保存时原样保留并提示）
  const missingRefs = draft
    ? scanLocalImageRefs(effectiveBody).filter((ref) => !findDraftFile(draft.sourceFiles, ref))
    : [];

  /** 正文中的执行单元（用于结构化编辑入口） */
  const execUnits = useMemo(
    () => (executable ? parseNoteExecUnits(effectiveBody, currentExecPlatform()).units : []),
    [effectiveBody, executable],
  );

  // 打开插入弹层时按需加载工具与流水线列表
  useEffect(() => {
    if (!insertKind || listsLoaded) return;
    let alive = true;
    void (async () => {
      try {
        const [toolList, pipelineList] = await Promise.all([
          api.get<Tool[]>('/api/tools'),
          api.get<PipelineDef[]>('/api/pipelines'),
        ]);
        if (!alive) return;
        setTools(toolList);
        setPipelines(pipelineList);
        setListsLoaded(true);
      } catch (e) {
        if (alive) setError((e as Error).message);
      }
    })();
    return () => {
      alive = false;
    };
  }, [insertKind, listsLoaded]);

  const pickImage = async (file: File) => {
    setError(undefined);
    if (!ALLOWED_IMAGE.has(file.type)) {
      setError(t('notes.imageTypeInvalid'));
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setError(t('notes.imageTooLarge'));
      return;
    }
    try {
      let targetId = note?.id ?? createdId;
      if (!targetId) {
        const created = await notesApi.createNote({
          name: name.trim() || t('notes.untitled'),
          description,
          body: '',
        });
        targetId = created.id;
        setCreatedId(created.id);
      }
      const saved = await notesApi.uploadAsset(targetId, {
        filename: file.name,
        mime: file.type,
        dataBase64: await fileToBase64(file),
      });
      const ref = `![${file.name}](assets/${saved.filename})`;
      editorRef.current?.insertText(ref);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  /** 读取实体步骤标题（物化可读正文；失败不阻断插入） */
  const entityStepTitles = async (kind: 'tool' | 'pipeline', id: string): Promise<string[]> => {
    try {
      if (kind === 'tool') {
        const tool = await api.get<Tool>(`/api/tools/${id}`);
        return (tool.command?.start.steps ?? []).map((step) => step.name);
      }
      const pipeline = await api.get<PipelineDef>(`/api/pipelines/${id}`);
      return (pipeline.steps ?? []).map((step) => step.name);
    } catch {
      return [];
    }
  };

  const insertEntity = async (kind: 'tool' | 'pipeline', entry: InsertEntry) => {
    setInsertKind(null);
    setInsertQuery('');
    insertSearch.clear();

    // 可执行笔记：工具/流水线作为执行单元插入，并按实体快照物化可读正文
    if (executable) {
      const offset = editorRef.current?.insertionOffset() ?? 0;
      const steps = await entityStepTitles(kind, entry.id);
      const unit: NoteExecUnit = {
        id: `unit-${Date.now().toString(36)}`,
        kind,
        condition: { type: 'platform', value: 'any' },
        entityId: entry.id,
        entityName: entry.name,
        line: 0,
      };
      const text = materializeEntityBody(entry.name, entry.description, steps);
      const merged = editorRef.current?.mergeBody() ?? effectiveBody;
      editorRef.current?.applyBody(upsertExecUnit(merged, unit, { any: text }, offset));
      return;
    }

    editorRef.current?.insertEmbed(kind, entry.id, entry.name);
  };

  /** 新建执行块（代码单元，默认 Python；条件默认通用） */
  const insertExecBlock = () => {
    const unit: NoteExecUnit = {
      id: `unit-${Date.now().toString(36)}`,
      kind: 'code',
      condition: { type: 'platform', value: 'any' },
      language: 'python',
      line: 0,
    };
    const offset = editorRef.current?.insertionOffset() ?? 0;
    setExecUnitEdit({ unit, variants: {}, isNew: true, offset });
  };

  const openExecUnit = (unit: NoteExecUnit) => {
    const merged = editorRef.current?.mergeBody() ?? effectiveBody;
    setExecUnitEdit({ unit, variants: listExecUnitVariants(merged, unit.id), isNew: false });
  };

  const saveExecUnit = (payload: { language?: ExecLanguage; variants: ExecVariants }) => {
    if (!execUnitEdit) return;
    const merged = editorRef.current?.mergeBody() ?? effectiveBody;
    const unit: NoteExecUnit = {
      ...execUnitEdit.unit,
      language:
        execUnitEdit.unit.kind === 'code'
          ? payload.language ?? execUnitEdit.unit.language ?? 'python'
          : undefined,
    };
    editorRef.current?.applyBody(
      upsertExecUnit(
        merged,
        unit,
        payload.variants,
        execUnitEdit.isNew ? execUnitEdit.offset : undefined,
      ),
    );
    setExecUnitEdit(null);
  };

  const deleteExecUnit = (unitId: string) => {
    const merged = editorRef.current?.mergeBody() ?? effectiveBody;
    editorRef.current?.applyBody(removeExecUnit(merged, unitId));
    setExecUnitEdit(null);
  };

  const saveExecConfig = async (input: NoteExecConfigInput) => {
    const targetId = note?.id ?? createdId;
    if (!targetId) throw new Error(t('notes.exec.settings.saveFirst'));
    const saved = await notesApi.saveExecConfig(targetId, input);
    setExecConfig(saved);
    return saved;
  };

  const saveDraft = async (sourceBody: string) => {
    if (!draft) return;
    const taken = new Set(existingNames);
    const finalName = uniqueName(name.trim() || t('notes.untitled'), taken);
    const payload = {
      name: finalName,
      description,
      body: '',
      color: color ?? null,
      favorite,
      pinned,
      notebookId: notebookId || null,
      executable,
    };
    // 插图时可能已创建占位笔记：复用该笔记，避免遗留孤儿数据
    const created = createdId
      ? await notesApi.updateNote(createdId, payload)
      : await notesApi.createNote(payload);
    let ok = false;
    try {
      const mapping = new Map<string, string>();
      for (const ref of scanLocalImageRefs(sourceBody)) {
        const file = findDraftFile(draft.sourceFiles, ref);
        if (!file) continue;
        const uploaded = await notesApi.uploadAsset(created.id, {
          filename: file.name,
          mime: file.type || 'application/octet-stream',
          dataBase64: await fileToBase64(file),
        });
        mapping.set(ref, uploaded.filename);
      }
      const updated = await notesApi.updateNote(created.id, {
        body: rewriteAssetRefs(sourceBody, mapping),
        description,
        color: color ?? null,
        favorite,
        pinned,
        notebookId: notebookId || null,
        executable,
      });
      ok = true;
      savedRef.current = true;
      onSaved(updated);
    } finally {
      if (!ok) {
        await notesApi.deleteNote(created.id).catch(() => {});
      }
    }
  };

  const save = async () => {
    setSaving(true);
    setError(undefined);
    // 保存前先提交正在编辑的块，保证落库内容与界面一致
    const merged = editorRef.current?.mergeBody() ?? effectiveBody;
    editorRef.current?.applyBody(merged);
    try {
      if (draft) {
        await saveDraft(merged);
        return;
      }
      const targetId = note?.id ?? createdId;
      const payload = {
        name: name.trim(),
        description,
        body: merged,
        color: color ?? null,
        favorite,
        pinned,
        notebookId: notebookId || null,
        executable,
      };
      const saved = targetId
        ? await notesApi.updateNote(targetId, payload)
        : await notesApi.createNote(payload);
      savedRef.current = true;
      removeDraft(draftKey);
      onSaved(saved);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const requestClose = async () => {
    if (dirty && !window.confirm(t('notes.discardConfirm'))) return;
    removeDraft(draftKey);
    if (createdId && !savedRef.current) {
      await notesApi.deleteNote(createdId).catch(() => {});
    }
    onDiscarded?.();
    onClose();
  };

  const insertEntries = (kind: 'tool' | 'pipeline'): InsertEntry[] => {
    const trimmed = insertQuery.trim();
    if (trimmed) {
      return insertSearch.results
        .filter((r) => r.kind === kind)
        .map((r) => ({ id: r.id, name: r.name, description: r.description }));
    }
    if (kind === 'tool') {
      return tools.map((x) => ({ id: x.id, name: x.name, description: x.description }));
    }
    return pipelines.map((x) => ({ id: x.id, name: x.name, description: x.description }));
  };

  const renderInsertMenu = (kind: 'tool' | 'pipeline') => {
    const entries = insertEntries(kind);
    return (
      <>
        <div className="menu-backdrop" onClick={() => setInsertKind(null)} />
        <div className="dropdown-menu note-insert-menu">
          <div className="note-insert-search">
            <IconSearch size={15} />
            <input
              autoFocus
              value={insertQuery}
              placeholder={kind === 'tool' ? t('notes.insertSearchTool') : t('notes.insertSearchPipeline')}
              onChange={(e) => {
                setInsertQuery(e.target.value);
                insertSearch.search(e.target.value);
              }}
            />
          </div>
          <div className="note-insert-list">
            {entries.length === 0 ? (
              <div className="field-hint">
                {kind === 'tool' ? t('notes.insertEmptyTool') : t('notes.insertEmptyPipeline')}
              </div>
            ) : (
              entries.map((entry) => (
                <button key={entry.id} type="button" className="note-insert-item" onClick={() => void insertEntity(kind, entry)}>
                  {kind === 'tool' ? <IconTools size={14} /> : <IconPipelines size={14} />}
                  <span className="note-insert-name">{entry.name}</span>
                  {entry.description && <span className="note-insert-desc">{entry.description}</span>}
                </button>
              ))
            )}
          </div>
        </div>
      </>
    );
  };

  // 工具栏扩展：图片上传 + 插入工具/流水线 + 可执行块（由父组件注入，保持外部工作区无这些能力）
  const toolbarExtra = (
    <>
      <span className="note-md-sep" />
      <div className="note-md-group">
        <button
          type="button"
          className="note-md-btn"
          title={t('notes.mdTool.image')}
          onClick={() => fileInputRef.current?.click()}
        >
          <IconUpload size={14} />
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.currentTarget.value = '';
            if (file) void pickImage(file);
          }}
        />
      </div>
      <span className="note-md-sep" />
      <div className="note-md-group">
        <div className="menu-anchor">
          <button
            type="button"
            className={`note-md-btn ${insertKind === 'tool' ? 'active' : ''}`}
            title={t('notes.insertTool')}
            aria-label={t('notes.insertTool')}
            onClick={() => {
              setInsertKind(insertKind === 'tool' ? null : 'tool');
              setInsertQuery('');
              insertSearch.clear();
            }}
          >
            <IconTools size={14} />
          </button>
          {insertKind === 'tool' && renderInsertMenu('tool')}
        </div>
        <div className="menu-anchor">
          <button
            type="button"
            className={`note-md-btn ${insertKind === 'pipeline' ? 'active' : ''}`}
            title={t('notes.insertPipeline')}
            aria-label={t('notes.insertPipeline')}
            onClick={() => {
              setInsertKind(insertKind === 'pipeline' ? null : 'pipeline');
              setInsertQuery('');
              insertSearch.clear();
            }}
          >
            <IconPipelines size={14} />
          </button>
          {insertKind === 'pipeline' && renderInsertMenu('pipeline')}
        </div>
      </div>
      {executable && (
        <>
          <span className="note-md-sep" />
          <div className="note-md-group">
            <button
              type="button"
              className="note-md-btn"
              title={t('notes.exec.insertBlock')}
              onClick={insertExecBlock}
            >
              <IconPlay size={14} />
            </button>
            {(note?.id || createdId) && (
              <button
                type="button"
                className="note-md-btn"
                title={t('notes.exec.settings.title')}
                onClick={() => setExecSettingsOpen(true)}
              >
                <IconSettings size={14} />
              </button>
            )}
          </div>
        </>
      )}
    </>
  );

  const execBar = executable ? (
    <div className="note-exec-bar">
      <span className="field-hint">
        {t('notes.exec.blocksCount', { count: String(execUnits.length) })}
      </span>
      {execUnits.map((unit) => (
        <button
          key={unit.id}
          type="button"
          className="exec-chip"
          onClick={() => openExecUnit(unit)}
          title={t('notes.exec.editBlock')}
        >
          {unit.kind === 'code' ? unit.language : t(`notes.exec.kind.${unit.kind}`)}
          {' · '}
          {unit.label ?? unit.entityName ?? unit.id}
        </button>
      ))}
      <button
        type="button"
        className="btn secondary small"
        onClick={() => setExecSettingsOpen(true)}
        disabled={!note?.id && !createdId}
        title={!note?.id && !createdId ? t('notes.exec.settings.saveFirst') : undefined}
      >
        <IconSettings size={14} /> {t('notes.exec.settings.title')}
      </button>
    </div>
  ) : undefined;

  return (
    <div className="page note-editor-page">
      <div className="toolbar">
        <button className="btn secondary" type="button" onClick={() => void requestClose()} disabled={saving}>
          {t('notes.backToList')}
        </button>
        {draftLabel && <span className="note-draft-badge">{draftLabel}</span>}
        <div className="toolbar-spacer" />
        <button className="btn secondary" type="button" onClick={() => void requestClose()} disabled={saving}>
          {t('common.cancel')}
        </button>
        <button className="btn primary" type="button" onClick={() => void save()} disabled={saving || !name.trim()}>
          {saving ? t('common.saving') : t('common.save')}
        </button>
      </div>

      {note?.bodyMissing && <div className="notice">{t('notes.bodyMissing')}</div>}
      {draft && missingRefs.length > 0 && (
        <div className="field-hint">{t('notes.draftMissingAssets', { count: String(missingRefs.length) })}</div>
      )}
      {error && <div className="form-error">{error}</div>}

      {/* 基础信息区 */}
      <div className="form-section note-editor-meta">
        <div className="form-section-head">
          <div>
            <span className="form-section-title">{t('notes.baseInfo')}</span>
            <span className="form-section-hint">{t('notes.baseInfoHint')}</span>
          </div>
        </div>
        <label className="step-field">
          <span className="step-label">{t('notes.fieldName')}</span>
          <input
            className="note-name-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('notes.namePlaceholder')}
          />
        </label>
        <label className="step-field">
          <span className="step-label">{t('notes.fieldDescription')}</span>
          <textarea
            className="note-desc-input"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t('notes.descPlaceholder')}
            rows={2}
          />
        </label>
        <div className="note-meta-grid">
          <div className="step-field">
            <span className="step-label">{t('notes.fieldColor')}</span>
            <div className="note-color-control">
              <NoteColorPicker value={color} onChange={setColor} />
            </div>
          </div>
          <label className="step-field">
            <span className="step-label">{t('notes.fieldNotebook')}</span>
            <select value={notebookId} onChange={(e) => setNotebookId(e.target.value)}>
              <option value="">{t('notes.unassigned')}</option>
              {notebooks.map((nb) => (
                <option key={nb.id} value={nb.id}>{nb.name}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="toggle-grid note-toggle-grid">
          <ToggleRow icon="star" title={t('common.favorite')} checked={favorite} onChange={setFavorite} />
          <ToggleRow icon="pin" title={t('common.pin')} checked={pinned} onChange={setPinned} />
          <ToggleRow
            icon="play"
            title={t('notes.exec.toggle')}
            desc={t('notes.exec.toggleDesc')}
            checked={executable}
            onChange={setExecutable}
          />
        </div>
      </div>

      {/* 正文编辑区（三模式 + 工具栏 + 预览，由公共组件承载） */}
      <MarkdownBodyEditor
        ref={editorRef}
        initialBody={initialBody}
        onBodyChange={setEffectiveBody}
        resolveUrl={resolveNoteAssetUrl}
        editableEmbeds
        toolbarExtra={toolbarExtra}
        beforeContent={execBar}
      />

      {execUnitEdit && (
        <ExecUnitEditor
          unit={execUnitEdit.unit}
          variants={execUnitEdit.variants}
          isNew={execUnitEdit.isNew}
          onSave={saveExecUnit}
          onRemove={
            execUnitEdit.isNew ? undefined : () => deleteExecUnit(execUnitEdit.unit.id)
          }
          onClose={() => setExecUnitEdit(null)}
        />
      )}

      {execSettingsOpen && (note?.id || createdId) && (
        <div className="modal-overlay">
          <div className="modal exec-settings-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{t('notes.exec.settings.title')}</h3>
              <button className="icon-btn" onClick={() => setExecSettingsOpen(false)} title={t('common.close')}>
                <IconClose size={18} />
              </button>
            </div>
            <NoteExecSettings
              noteId={(note?.id ?? createdId) as string}
              config={execConfig}
              onSave={saveExecConfig}
            />
          </div>
        </div>
      )}
    </div>
  );
}
