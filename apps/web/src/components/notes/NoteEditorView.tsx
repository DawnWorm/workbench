import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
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
import { AutoGrowTextarea } from '../AutoGrowTextarea';
import { EnhancedMarkdown } from '../markdown/EnhancedMarkdown';
import { replaceEmbedFence } from '../markdown/embedParser';
import { ToggleRow } from '../ItemSettings';
import {
  IconClose,
  IconExternal,
  IconPipelines,
  IconPlay,
  IconSearch,
  IconSettings,
  IconTools,
  IconUpload,
} from '../Icons';
import { NoteColorPicker } from './NoteColorPicker';
import { resolveNoteAssetUrl } from './noteMarkdown';
import { rewriteAssetRefs, scanLocalImageRefs } from './mdImport';
import { NEW_DRAFT_KEY, removeDraft, saveDraft as persistDraft, type NoteDraftRecord } from './noteDrafts';
import {
  applyEditorAction,
  embedFence,
  insertEmbed,
  type NoteEditorAction,
  type TextSelection,
} from './noteEditorTools';
import {
  listExecUnitVariants,
  materializeEntityBody,
  removeExecUnit,
  stripExecComments,
  upsertExecUnit,
  type ExecVariants,
} from './noteExecEditor';
import { ExecUnitEditor } from './ExecUnitEditor';
import { NoteExecSettings } from './NoteExecSettings';
import {
  renderedOffsetToSource,
  replaceBlock,
  splitBlocks,
  withDefinitions,
} from './noteBlocks';

const ALLOWED_IMAGE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MODE_KEY = 'wb:note-editor-mode';

/** 正文编辑模式：分栏预览 / 纯源码 / 超级模式（源码 + 紧随其下的实时渲染） */
type EditorMode = 'split' | 'source' | 'super';

const EDITOR_MODES: EditorMode[] = ['split', 'source', 'super'];

function loadMode(): EditorMode {
  const raw = localStorage.getItem(MODE_KEY);
  return raw === 'split' || raw === 'source' || raw === 'super' ? raw : 'split';
}

function saveMode(mode: EditorMode): void {
  localStorage.setItem(MODE_KEY, mode);
}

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

/** 点击坐标 → 块内渲染文本偏移；拿不到（老浏览器 / 点在空白）返回 null */
function offsetFromPoint(root: HTMLElement, x: number, y: number): number | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  let node: Node | null = null;
  let offset = 0;
  const pos = doc.caretPositionFromPoint?.(x, y);
  if (pos) {
    node = pos.offsetNode;
    offset = pos.offset;
  } else {
    const range = doc.caretRangeFromPoint?.(x, y);
    if (range) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  }
  if (!node || !root.contains(node)) return null;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let acc = 0;
  if (node.nodeType === Node.ELEMENT_NODE) {
    while (walker.nextNode()) {
      const text = walker.currentNode as Text;
      if (node.contains(text)) return acc;
      acc += text.data.length;
    }
    return acc;
  }
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    if (text === node) return acc + Math.min(offset, text.data.length);
    acc += text.data.length;
  }
  return acc;
}

/**
 * 笔记全页编辑器：顶部基础信息（名称/描述/颜色/笔记本/收藏/置顶）+ 正文三种模式
 * + Markdown 快捷工具栏 + 工具/流水线嵌入（支持检索）。
 * 草稿模式（外部 Markdown 导入）保存链路：create → uploadAsset → update；失败回滚。
 */
export function NoteEditorView(props: NoteEditorViewProps) {
  const { note, notebooks, defaultNotebookId, existingNames = [], draft, draftLabel, initialDraft, onSaved, onClose, onDiscarded } = props;
  const { t } = useI18n();

  // 本地草稿恢复：存在时优先使用草稿内容（未保存的最新编辑）
  const [name, setName] = useState(initialDraft?.name ?? note?.name ?? draft?.name ?? '');
  const [description, setDescription] = useState(initialDraft?.description ?? note?.description ?? '');
  const [body, setBody] = useState(initialDraft?.body ?? note?.body ?? draft?.body ?? '');
  const [color, setColor] = useState<NoteColorKey | undefined>(initialDraft?.color ?? note?.color);
  const [favorite, setFavorite] = useState(Boolean(initialDraft?.favorite ?? note?.favorite));
  const [pinned, setPinned] = useState(Boolean(initialDraft?.pinned ?? note?.pinned));
  const [notebookId, setNotebookId] = useState(
    initialDraft?.notebookId ?? note?.notebookId ?? defaultNotebookId ?? '',
  );
  const [mode, setMode] = useState<EditorMode>(loadMode);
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
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const cursorRef = useRef<TextSelection>({ start: 0, end: 0 });
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 插入工具 / 流水线：弹层 + 检索
  const [insertKind, setInsertKind] = useState<'tool' | 'pipeline' | null>(null);
  const [insertQuery, setInsertQuery] = useState('');
  const [tools, setTools] = useState<Tool[]>([]);
  const [pipelines, setPipelines] = useState<PipelineDef[]>([]);
  const [listsLoaded, setListsLoaded] = useState(false);
  const insertSearch = useSearch();

  // 超级模式：块级就地编辑（index >= blocks.length 表示在末尾追加新块）
  const [blockEdit, setBlockEdit] = useState<{
    index: number;
    draft: string;
    caret: number;
    minHeight: number;
  } | null>(null);
  const blockRef = useRef<HTMLTextAreaElement | null>(null);
  const blockDoc = useMemo(() => splitBlocks(body), [body]);

  /** 合并正在编辑的块，得到"当前真实正文"（保存 / 脏检查 / 草稿图片扫描共用） */
  const mergeEditing = (): string => {
    if (!blockEdit) return body;
    const block = blockDoc.blocks[blockEdit.index];
    if (block) return replaceBlock(body, block, blockEdit.draft);
    if (!blockEdit.draft.trim()) return body;
    const base = body.replace(/\s+$/, '');
    return base ? `${base}\n\n${blockEdit.draft}` : blockEdit.draft;
  };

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
    mergeEditing() !== initial.current.body ||
    color !== initial.current.color ||
    favorite !== initial.current.favorite ||
    pinned !== initial.current.pinned ||
    notebookId !== initial.current.notebookId ||
    executable !== initial.current.executable;

  // ---------- 本地临时草稿：未保存内容自动落 localStorage，意外退出后可恢复 ----------
  const draftKey = note?.id ?? NEW_DRAFT_KEY;
  useEffect(() => {
    if (draft) return; // 导入草稿队列不参与本地临时存储
    const merged = mergeEditing();
    const isDirty =
      name !== initial.current.name ||
      description !== initial.current.description ||
      merged !== initial.current.body ||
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
        body: merged,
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
  }, [name, description, body, blockEdit, color, favorite, pinned, notebookId, executable, draftKey, draft]);

  // 草稿模式：正文引用但未在所选文件中找到的图片（保存时原样保留并提示）
  const missingRefs = draft
    ? scanLocalImageRefs(mergeEditing()).filter((ref) => !findDraftFile(draft.sourceFiles, ref))
    : [];

  /** 保存嵌入卡片本地内容：只改笔记正文里的围栏，不回写原工具 / 流水线 */
  const updateEmbedContent = (language: string, raw: string, content: string | undefined) => {
    const base = mergeEditing();
    const next = replaceEmbedFence(base, language, raw, content);
    if (next === base) return;
    setBlockEdit(null);
    setBody(next);
  };

  const preview = useMemo(
    () => (
      <EnhancedMarkdown
        text={stripExecComments(body)}
        resolveUrl={resolveNoteAssetUrl}
        editableEmbeds
        onUpdateEmbed={updateEmbedContent}
      />
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [body, blockEdit],
  );

  /** 正文中的执行单元（用于结构化编辑入口） */
  const execUnits = useMemo(
    () => (executable ? parseNoteExecUnits(body, currentExecPlatform()).units : []),
    [body, executable],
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

  /** 提交当前块的编辑（失焦 / Esc / Ctrl+Enter / 保存前） */
  const commitBlock = () => {
    if (!blockEdit) return;
    const block = blockDoc.blocks[blockEdit.index];
    if (block) {
      const next = replaceBlock(body, block, blockEdit.draft);
      if (next !== body) setBody(next);
    } else if (blockEdit.draft.trim()) {
      const base = body.replace(/\s+$/, '');
      setBody(base ? `${base}\n\n${blockEdit.draft}` : blockEdit.draft);
    }
    setBlockEdit(null);
  };

  const switchMode = (next: EditorMode) => {
    if (blockEdit) commitBlock();
    setMode(next);
    saveMode(next);
  };

  /** 点击渲染块：进入就地编辑，并按点击位置近似定位光标 */
  const startEditBlock = (index: number, e: MouseEvent<HTMLDivElement>) => {
    if (blockEdit) {
      commitBlock();
      return;
    }
    const block = blockDoc.blocks[index];
    if (!block) return;
    const root = e.currentTarget;
    const rendered = offsetFromPoint(root, e.clientX, e.clientY);
    const caret = rendered == null ? block.text.length : renderedOffsetToSource(block.text, rendered);
    setBlockEdit({ index, draft: block.text, caret, minHeight: root.offsetHeight });
  };

  /** 末尾追加新块并进入编辑 */
  const appendBlock = () => {
    if (blockEdit) return;
    setBlockEdit({ index: blockDoc.blocks.length, draft: '', caret: 0, minHeight: 0 });
  };

  /** 作为独立块追加到正文末尾（超级模式下插入图片 / 工具 / 流水线） */
  const appendNewBlock = (text: string) => {
    const base = mergeEditing().replace(/\s+$/, '');
    setBlockEdit(null);
    setBody(base ? `${base}\n\n${text}` : text);
  };

  // 进入块编辑后聚焦并恢复光标（只在切换块时执行，块内输入不打断）
  useEffect(() => {
    if (!blockEdit) return;
    const el = blockRef.current;
    if (!el) return;
    el.focus();
    const pos = Math.min(blockEdit.caret, el.value.length);
    el.setSelectionRange(pos, pos);
  }, [blockEdit?.index]);

  const onBlockKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!blockEdit) return;
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      commitBlock();
      return;
    }
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const el = e.currentTarget;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    const draft = `${blockEdit.draft.slice(0, start)}  ${blockEdit.draft.slice(end)}`;
    setBlockEdit({ ...blockEdit, draft, caret: start + 2 });
    requestAnimationFrame(() => blockRef.current?.setSelectionRange(start + 2, start + 2));
  };

  /** 应用快捷工具栏动作，并恢复选区（超级模式作用于当前编辑块） */
  const runAction = (action: NoteEditorAction) => {
    if (mode === 'super') {
      if (!blockEdit) return;
      const el = blockRef.current;
      const sel = el
        ? { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 }
        : { start: blockEdit.caret, end: blockEdit.caret };
      const res = applyEditorAction(blockEdit.draft, sel, action);
      setBlockEdit({ ...blockEdit, draft: res.text, caret: res.selection.start });
      requestAnimationFrame(() => {
        const node = blockRef.current;
        if (!node) return;
        node.focus();
        node.setSelectionRange(res.selection.start, res.selection.end);
      });
      return;
    }
    const el = bodyRef.current;
    const sel = el ? { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 } : cursorRef.current;
    const res = applyEditorAction(body, sel, action);
    setBody(res.text);
    cursorRef.current = res.selection;
    requestAnimationFrame(() => {
      const node = bodyRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(res.selection.start, res.selection.end);
    });
  };

  const insertAtCursor = (text: string) => {
    const { start, end } = cursorRef.current;
    const next = `${body.slice(0, start)}${text}${body.slice(end)}`;
    setBody(next);
    const pos = start + text.length;
    cursorRef.current = { start: pos, end: pos };
  };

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
      if (mode === 'super') appendNewBlock(ref);
      else insertAtCursor(ref);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  /** 当前插入位置：源码/分栏取光标；超级模式取当前块光标或正文末尾 */
  const insertionOffset = (): number => {
    if (mode === 'super') {
      if (!blockEdit) return body.length;
      const block = blockDoc.blocks[blockEdit.index];
      if (!block) return mergeEditing().length;
      return block.start + Math.min(blockEdit.caret, block.text.length);
    }
    return cursorRef.current.start;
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
      const offset = insertionOffset();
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
      setBody(upsertExecUnit(mergeEditing(), unit, { any: text }, offset));
      setBlockEdit(null);
      return;
    }

    if (mode === 'super') {
      appendNewBlock(embedFence(kind, entry.id, entry.name));
      return;
    }
    const el = bodyRef.current;
    const sel = el ? { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 } : cursorRef.current;
    const res = insertEmbed(body, sel, kind, entry.id, entry.name);
    setBody(res.text);
    cursorRef.current = res.selection;
    requestAnimationFrame(() => {
      const node = bodyRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(res.selection.start, res.selection.end);
    });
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
    setExecUnitEdit({ unit, variants: {}, isNew: true, offset: insertionOffset() });
  };

  const openExecUnit = (unit: NoteExecUnit) => {
    setExecUnitEdit({ unit, variants: listExecUnitVariants(mergeEditing(), unit.id), isNew: false });
  };

  const saveExecUnit = (payload: { language?: ExecLanguage; variants: ExecVariants }) => {
    if (!execUnitEdit) return;
    const base = mergeEditing();
    const unit: NoteExecUnit = {
      ...execUnitEdit.unit,
      language:
        execUnitEdit.unit.kind === 'code'
          ? payload.language ?? execUnitEdit.unit.language ?? 'python'
          : undefined,
    };
    setBody(
      upsertExecUnit(
        base,
        unit,
        payload.variants,
        execUnitEdit.isNew ? execUnitEdit.offset : undefined,
      ),
    );
    setBlockEdit(null);
    setExecUnitEdit(null);
  };

  const deleteExecUnit = (unitId: string) => {
    setBody(removeExecUnit(mergeEditing(), unitId));
    setBlockEdit(null);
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
    // 保存前先合并正在编辑的块，保证落库内容与界面一致
    const merged = mergeEditing();
    if (merged !== body) setBody(merged);
    if (blockEdit) setBlockEdit(null);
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

  // 超级模式下未选中块时，格式化动作不可用（插入工具/流水线仍可用）
  const actionProps = mode === 'super' && !blockEdit ? { disabled: true } : {};

  const renderBlockEditor = () =>
    blockEdit ? (
      <AutoGrowTextarea
        className="note-body-input super"
        textareaRef={blockRef}
        value={blockEdit.draft}
        minRows={1}
        maxHeight={4000}
        style={blockEdit.minHeight ? { minHeight: blockEdit.minHeight } : undefined}
        placeholder={t('notes.bodyPlaceholder')}
        onChange={(e) =>
          setBlockEdit({ ...blockEdit, draft: e.target.value, caret: e.target.selectionStart ?? 0 })
        }
        onSelect={(e) => setBlockEdit({ ...blockEdit, caret: e.currentTarget.selectionStart ?? 0 })}
        onBlur={commitBlock}
        onKeyDown={onBlockKeyDown}
      />
    ) : null;

  const bodyInput = (minRows: number, maxHeight: number, extraClass?: string) => (
    <AutoGrowTextarea
      className={extraClass ? `note-body-input ${extraClass}` : 'note-body-input'}
      textareaRef={bodyRef}
      value={body}
      minRows={minRows}
      maxHeight={maxHeight}
      placeholder={t('notes.bodyPlaceholder')}
      onChange={(e) => setBody(e.target.value)}
      onSelect={(e) => {
        const el = e.currentTarget;
        cursorRef.current = { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 };
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Tab') return;
        e.preventDefault();
        const el = e.currentTarget;
        const start = el.selectionStart ?? 0;
        const end = el.selectionEnd ?? 0;
        const next = `${body.slice(0, start)}  ${body.slice(end)}`;
        setBody(next);
        cursorRef.current = { start: start + 2, end: start + 2 };
        requestAnimationFrame(() => {
          bodyRef.current?.setSelectionRange(start + 2, start + 2);
        });
      }}
    />
  );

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

      {/* 正文编辑区 */}
      <div className="form-section note-editor-body">
        {/* 模式切换 + 快捷工具栏：长笔记滚动时吸顶 */}
        <div className="note-editor-body-head">
          <div className="form-section-head">
            <div>
              <span className="form-section-title">{t('notes.fieldBody')}</span>
              <span className="form-section-hint">
                {mode === 'split' ? t('notes.modeHintSplit') : mode === 'source' ? t('notes.modeHintSource') : t('notes.modeHintSuper')}
              </span>
            </div>
            <div className="mode-switch" role="group" aria-label={t('notes.fieldBody')}>
              {EDITOR_MODES.map((item) => (
                <button
                  key={item}
                  type="button"
                  className={`mode-btn ${mode === item ? 'active' : ''}`}
                  onClick={() => switchMode(item)}
                >
                  {item === 'split' ? t('notes.modeSplit') : item === 'source' ? t('notes.modeSource') : t('notes.modeSuper')}
                </button>
              ))}
            </div>
          </div>

          <div
            className="note-md-toolbar"
            role="toolbar"
            aria-label={t('notes.fieldBody')}
            onMouseDown={(e) => {
              // 超级模式下点工具栏不应让编辑块失焦（否则会先提交再执行动作）
              if (mode === 'super' && blockEdit) e.preventDefault();
            }}
          >
          <div className="note-md-group">
            <button type="button" className="note-md-btn" title={t('notes.mdTool.h1')} {...actionProps} onClick={() => runAction('h1')}>H1</button>
            <button type="button" className="note-md-btn" title={t('notes.mdTool.h2')} {...actionProps} onClick={() => runAction('h2')}>H2</button>
            <button type="button" className="note-md-btn" title={t('notes.mdTool.h3')} {...actionProps} onClick={() => runAction('h3')}>H3</button>
          </div>
          <span className="note-md-sep" />
          <div className="note-md-group">
            <button type="button" className="note-md-btn bold" title={t('notes.mdTool.bold')} {...actionProps} onClick={() => runAction('bold')}>B</button>
            <button type="button" className="note-md-btn italic" title={t('notes.mdTool.italic')} {...actionProps} onClick={() => runAction('italic')}>I</button>
            <button type="button" className="note-md-btn strike" title={t('notes.mdTool.strike')} {...actionProps} onClick={() => runAction('strike')}>S</button>
            <button type="button" className="note-md-btn" title={t('notes.mdTool.code')} {...actionProps} onClick={() => runAction('code')}>{'</>'}</button>
          </div>
          <span className="note-md-sep" />
          <div className="note-md-group">
            <button type="button" className="note-md-btn" title={t('notes.mdTool.quote')} {...actionProps} onClick={() => runAction('quote')}>“”</button>
            <button type="button" className="note-md-btn" title={t('notes.mdTool.ul')} {...actionProps} onClick={() => runAction('ul')}>•</button>
            <button type="button" className="note-md-btn" title={t('notes.mdTool.ol')} {...actionProps} onClick={() => runAction('ol')}>1.</button>
            <button type="button" className="note-md-btn" title={t('notes.mdTool.task')} {...actionProps} onClick={() => runAction('task')}>[ ]</button>
          </div>
          <span className="note-md-sep" />
          <div className="note-md-group">
            <button type="button" className="note-md-btn" title={t('notes.mdTool.table')} {...actionProps} onClick={() => runAction('table')}>▦</button>
            <button type="button" className="note-md-btn" title={t('notes.mdTool.link')} {...actionProps} onClick={() => runAction('link')}><IconExternal size={14} /></button>
            <button type="button" className="note-md-btn" title={t('notes.mdTool.divider')} {...actionProps} onClick={() => runAction('divider')}>—</button>
            <button type="button" className="note-md-btn" title={t('notes.mdTool.codeblock')} {...actionProps} onClick={() => runAction('codeblock')}>{'{ }'}</button>
            <button type="button" className="note-md-btn" title={t('notes.mdTool.image')} {...actionProps} onClick={() => fileInputRef.current?.click()}>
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
        </div>
        </div>

        {executable && (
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
                {unit.kind === 'code'
                  ? unit.language
                  : t(`notes.exec.kind.${unit.kind}`)}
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
        )}

        {mode === 'split' && (
          <div className="note-split">
            <div className="note-split-edit">
              {bodyInput(14, 560)}
            </div>
            <div className="note-split-preview">
              <div className="note-preview-title">{t('notes.previewPane')}</div>
              {body.trim() ? preview : <div className="field-hint">{t('notes.previewEmpty')}</div>}
            </div>
          </div>
        )}

        {mode === 'source' && bodyInput(18, 680, 'full')}

        {mode === 'super' && (
          <div className="note-super">
            {blockDoc.blocks.map((block, index) => (
              <div className="note-block" key={`${index}:${block.start}`}>
                {blockEdit?.index === index ? (
                  renderBlockEditor()
                ) : (
                  <div
                    className="note-block-render"
                    onClick={(e) => startEditBlock(index, e)}
                    title={t('notes.superEditHint')}
                  >
                    <EnhancedMarkdown
                      text={withDefinitions(stripExecComments(block.text), blockDoc.definitions)}
                      resolveUrl={resolveNoteAssetUrl}
                      editableEmbeds
                      onUpdateEmbed={updateEmbedContent}
                    />
                  </div>
                )}
              </div>
            ))}
            {blockEdit && blockEdit.index >= blockDoc.blocks.length ? (
              <div className="note-block editing">{renderBlockEditor()}</div>
            ) : (
              <div className="note-block-tail" onClick={appendBlock} title={t('notes.superAppend')}>
                {blockDoc.blocks.length === 0 && <span>{t('notes.superEmpty')}</span>}
              </div>
            )}
          </div>
        )}
      </div>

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
