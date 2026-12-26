import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  parseNoteExecUnits,
  parseNoteExecVariants,
  replaceEmbedSpec,
  scanEmbedFences,
  serializeEmbedFence,
  type EmbedSpec,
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
import { useHostPlatform } from '../../hooks/useHostPlatform';
import { useI18n } from '../../i18n';
import { notesApi } from '../../api/notes';
import { ToggleRow } from '../ItemSettings';
import { notify } from '../NoticeHost';
import {
  IconChevronDown,
  IconClose,
  IconGrip,
  IconPaperclip,
  IconPipelines,
  IconPlay,
  IconSearch,
  IconSettings,
  IconTools,
  IconImage,
} from '../Icons';
import { NoteColorPicker } from './NoteColorPicker';
import { MarkdownBodyEditor, type MarkdownBodyEditorHandle } from './MarkdownBodyEditor';
import { resolveNoteAssetUrl } from './noteMarkdown';
import { rewriteAssetRefs, scanLocalImageRefs } from './mdImport';
import { NEW_DRAFT_KEY, removeDraft, saveDraft as persistDraft, type NoteDraftRecord } from './noteDrafts';
import {
  listExecUnitVariants,
  removeExecUnit,
  upsertExecUnit,
  type ExecVariants,
} from './noteExecEditor';
import { ExecUnitEditor } from './ExecUnitEditor';
import { NoteExecSettings } from './NoteExecSettings';
import { ForkEditModal } from './ForkEditModal';
import { embedLoader, type EmbedEntity } from '../markdown/embedLoader';
import { localEntityOf } from '../markdown/forkSpec';

const ALLOWED_IMAGE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** 附件体积上限（与服务端一致） */
const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
/** 图片 mime → 扩展名（剪贴板图片无文件名时兜底命名） */
const IMAGE_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
};
/** 附件文件选择器 accept（与服务端白名单一致） */
const ATTACHMENT_ACCEPT = [
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.pdf', '.rtf', '.odt', '.ods', '.odp',
  '.txt', '.md', '.csv', '.tsv', '.log', '.json', '.yaml', '.yml',
  '.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz',
  '.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a', '.wma',
  '.mp4', '.mov', '.avi', '.mkv', '.webm', '.wmv', '.flv',
].join(',');

/** 剪贴板图片可能没有文件名：兜底生成 pasted-<时间戳>.<扩展名> */
function imageFilename(file: File): string {
  const name = (file.name ?? '').trim();
  if (name && /\.[A-Za-z0-9]+$/.test(name)) return name;
  return `pasted-${Date.now()}${IMAGE_EXT[file.type] ?? '.png'}`;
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
  /** 分类名；空表示未分类 */
  category?: string;
}

/** 插入面板拖拽的数据类型（一次可携带多个 `kind:id`） */
const INSERT_DRAG_MIME = 'application/x-wb-note-insert';

/** 勾选项键：`${kind}:${id}` */
function insertKey(kind: 'tool' | 'pipeline', id: string): string {
  return `${kind}:${id}`;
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
  /** 「在笔记中调整」弹窗：fork 单元直接改围栏；wb-exec 实体块转为本地副本 */
  const [forkEdit, setForkEdit] = useState<{
    spec: EmbedSpec;
    activeEntity: EmbedEntity;
    title: string;
    target: { type: 'fence'; unitKey: string } | { type: 'exec'; unitId: string };
  } | null>(null);

  // 插图时若尚无 id，先创建笔记占位；关闭时若未保存则回收
  const [createdId, setCreatedId] = useState<string | undefined>(undefined);
  const savedRef = useRef(false);
  const editorRef = useRef<MarkdownBodyEditorHandle | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);

  // 插入工具 / 流水线：分类分组 + 搜索 + 多选 + 拖拽到正文
  const [insertOpen, setInsertOpen] = useState(false);
  const [insertPos, setInsertPos] = useState<{ top?: number; bottom?: number; right: number; maxHeight: number } | null>(null);
  const insertBtnRef = useRef<HTMLButtonElement>(null);
  const insertPanelRef = useRef<HTMLDivElement>(null);
  const [insertTab, setInsertTab] = useState<'tool' | 'pipeline'>('tool');
  const [insertQuery, setInsertQuery] = useState('');
  const [insertMulti, setInsertMulti] = useState(false);
  /** 已勾选项（`kind:id`），保持勾选顺序，用于批量插入与拖拽 */
  const [insertSel, setInsertSel] = useState<string[]>([]);
  /** 分类折叠状态（默认展开） */
  const [insertGroups, setInsertGroups] = useState<Record<string, boolean>>({});
  const [insertDropActive, setInsertDropActive] = useState(false);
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
  const hostPlatform = useHostPlatform();
  const execUnits = useMemo(
    () => (executable ? parseNoteExecUnits(effectiveBody, hostPlatform).units : []),
    [effectiveBody, executable, hostPlatform],
  );

  // 打开插入面板时按需加载工具与流水线列表
  useEffect(() => {
    if (!insertOpen || listsLoaded) return;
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
  }, [insertOpen, listsLoaded]);

  // 插入面板：portal 到 body + fixed 定位，按按钮位置自适应可用高度，避免被视口/滚动容器截断
  useLayoutEffect(() => {
    if (!insertOpen) {
      setInsertPos(null);
      return;
    }
    const place = () => {
      const anchor = insertBtnRef.current;
      // 按钮 ref 异常（如切换渲染模式后重挂载）时兜底到视口右上角，保证面板一定可见
      if (!anchor) {
        setInsertPos({ top: 96, right: 24, maxHeight: Math.min(540, window.innerHeight - 120) });
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const width = 400;
      const right = Math.max(
        12,
        Math.min(window.innerWidth - rect.right, window.innerWidth - width - 12),
      );
      const spaceBelow = window.innerHeight - rect.bottom - 12;
      const spaceAbove = rect.top - 12;
      const below = spaceBelow >= 320 || spaceBelow >= spaceAbove;
      const maxHeight = Math.max(260, Math.min(540, below ? spaceBelow : spaceAbove));
      if (below) setInsertPos({ top: rect.bottom + 8, right, maxHeight });
      else setInsertPos({ bottom: window.innerHeight - rect.top + 8, right, maxHeight });
    };
    place();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setInsertOpen(false);
    };
    // 外部点击关闭：点按钮本身不在此处理（交给按钮 onClick 切换），避免"点一下关、再点一下开"的失灵感
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (insertPanelRef.current?.contains(target)) return;
      if (insertBtnRef.current?.contains(target)) return;
      setInsertOpen(false);
    };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [insertOpen]);

  /** 插图/附件前确保存在笔记（无 id 时先建占位，关闭未保存则回收） */
  const ensureNoteId = async (): Promise<string> => {
    const existing = note?.id ?? createdId;
    if (existing) return existing;
    const created = await notesApi.createNote({
      name: name.trim() || t('notes.untitled'),
      description,
      body: '',
    });
    setCreatedId(created.id);
    return created.id;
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
      const targetId = await ensureNoteId();
      const saved = await notesApi.uploadAsset(targetId, {
        filename: imageFilename(file),
        mime: file.type,
        dataBase64: await fileToBase64(file),
      });
      const ref = `![${file.name || saved.originalName}](assets/${saved.filename})`;
      editorRef.current?.insertText(ref);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  /** 粘贴/多选图片：顺序上传，单张失败不影响其余 */
  const pickImages = async (files: File[]) => {
    for (const file of files) {
      await pickImage(file);
    }
  };

  /** 插入附件：上传后以 Markdown 链接引用，链接文字为原始文件名 */
  const pickAttachments = async (files: File[]) => {
    setError(undefined);
    for (const file of files) {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        setError(t('notes.attachmentTooLarge'));
        continue;
      }
      try {
        const targetId = await ensureNoteId();
        const saved = await notesApi.uploadAsset(targetId, {
          filename: file.name,
          mime: file.type || '',
          dataBase64: await fileToBase64(file),
        });
        editorRef.current?.insertText(`[${saved.originalName}](assets/${saved.filename})`);
      } catch (e) {
        setError(t('notes.attachmentInsertFailed', { message: (e as Error).message }));
      }
    }
  };

  /** 全部可选实体：把勾选键（kind:id）解析回条目 */
  const allInsertEntries = useMemo(
    () => [
      ...tools.map((t) => ({
        kind: 'tool' as const,
        id: t.id,
        name: t.name,
        description: t.description,
        category: t.category,
      })),
      ...pipelines.map((p) => ({
        kind: 'pipeline' as const,
        id: p.id,
        name: p.name,
        description: p.description,
        category: p.category,
      })),
    ],
    [tools, pipelines],
  );

  const resolveInsertKeys = (keys: string[]) =>
    keys
      .map((key) => {
        const sep = key.indexOf(':');
        const kind = key.slice(0, sep) as 'tool' | 'pipeline';
        const id = key.slice(sep + 1);
        return allInsertEntries.find((entry) => entry.kind === kind && entry.id === id);
      })
      .filter((entry): entry is (typeof allInsertEntries)[number] => Boolean(entry));

  /**
   * 批量插入工具 / 流水线（可执行 / 普通笔记统一）：
   * 以引用态嵌入围栏（`wb-tool` / `wb-pipeline`）写入正文，预览侧直接渲染为卡片并带操作按钮；
   * 可执行笔记中这些围栏同样被 `parseNoteExecUnits` 识别为执行单元（无需另写 `wb-exec`）。
   * 插入位置经 `insertEmbeds` 做围栏保护（落点在既有块内时后移到块尾）。
   */
  const insertEntityBatch = async (
    items: Array<{ kind: 'tool' | 'pipeline'; id: string; name: string; description: string }>,
    atOffset?: number,
  ) => {
    if (items.length === 0) return;
    setInsertOpen(false);
    setInsertQuery('');
    setInsertSel([]);
    insertSearch.clear();
    editorRef.current?.insertEmbeds(
      items.map((item) => ({ kind: item.kind, id: item.id, name: item.name })),
      atOffset,
    );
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
    // 围栏来源的引用单元：同卡片「在笔记中调整」，先加载实体再开草稿编辑器（不进入文本执行块编辑器）
    if (unit.viaFence && !unit.local) {
      const unitKey = unit.unitKey ?? unit.id;
      void (async () => {
        if (unit.kind === 'code' || !unit.entityId) return;
        try {
          const entity = await embedLoader.loadEntityById(unit.kind, unit.entityId);
          const title = entity.kind === 'tool' ? entity.tool.name : entity.pipeline.name;
          setForkEdit({
            spec: {
              kind: unit.kind,
              id: unit.entityId,
              name: title,
              executable: true,
              collapsed: false,
              unit: unitKey,
            },
            activeEntity: entity,
            title,
            target: { type: 'fence', unitKey },
          });
        } catch {
          notify(t('notes.exec.editorMissing'), 'error');
        }
      })();
      return;
    }
    // 派生（fork）本地副本：不能用文本执行块编辑器改写（会丢快照），改开「在笔记中调整」草稿编辑器
    if (unit.local) {
      const unitKey = unit.unitKey ?? unit.id;
      const spec: EmbedSpec = {
        kind: unit.local.kind,
        id: unit.entityId ?? unit.origin ?? unit.id,
        name: unit.entityName ?? unit.originName ?? unit.id,
        executable: true,
        collapsed: false,
        mode: 'fork',
        unit: unitKey,
        ...(unit.origin ? { origin: unit.origin } : {}),
        ...(unit.originName ? { originName: unit.originName } : {}),
        snapshot: unit.local,
      };
      const activeEntity = localEntityOf(spec);
      if (!activeEntity) {
        notify(t('embed.localBroken'), 'error');
        return;
      }
      setForkEdit({
        spec,
        activeEntity,
        title: unit.entityName ?? unit.label ?? unit.id,
        target: { type: 'fence', unitKey },
      });
      return;
    }
    const merged = editorRef.current?.mergeBody() ?? effectiveBody;
    setExecUnitEdit({ unit, variants: listExecUnitVariants(merged, unit.id), isNew: false });
  };

  /** 执行块（wb-exec 实体块）→ 打开「在笔记中调整」草稿编辑器；保存时原地替换为本地副本围栏 */
  const openAdjustFromExecUnit = async (unit: NoteExecUnit) => {
    if (unit.kind === 'code' || !unit.entityId) return;
    try {
      const entity = await embedLoader.loadEntityById(unit.kind, unit.entityId);
      const title = entity.kind === 'tool' ? entity.tool.name : entity.pipeline.name;
      setExecUnitEdit(null);
      setForkEdit({
        spec: {
          kind: unit.kind,
          id: unit.entityId,
          name: title,
          executable: true,
          collapsed: false,
          unit: unit.id,
        },
        activeEntity: entity,
        title,
        target: { type: 'exec', unitId: unit.id },
      });
    } catch {
      notify(t('notes.exec.editorMissing'), 'error');
    }
  };

  /** 保存「在笔记中调整」：fork 单元原位更新快照；wb-exec 实体块原地转为 fork 围栏 */
  const saveForkEdit = (next: EmbedSpec) => {
    if (!forkEdit) return;
    const target = forkEdit.target;
    const merged = editorRef.current?.mergeBody() ?? effectiveBody;
    if (target.type === 'fence') {
      const blocks = scanEmbedFences(merged);
      const hit =
        blocks.find((block) => (block.spec.unit ?? block.spec.id ?? block.spec.name) === target.unitKey) ??
        blocks.find(
          (block) =>
            block.spec.kind === next.kind &&
            ((Boolean(next.origin) && (block.spec.origin === next.origin || block.spec.id === next.origin)) ||
              block.spec.id === next.id),
        );
      if (!hit) {
        notify(t('embed.localBroken'), 'error');
        setForkEdit(null);
        return;
      }
      const out = replaceEmbedSpec(merged, hit.language, hit.raw, next);
      if (out !== merged) editorRef.current?.applyBody(out);
      setForkEdit(null);
      return;
    }
    const { variants } = parseNoteExecVariants(merged);
    const group = variants
      .filter((variant) => variant.id === target.unitId)
      .sort((a, b) => a.startLine - b.startLine);
    if (group.length === 0) {
      notify(t('notes.exec.editorMissing'), 'error');
      setForkEdit(null);
      return;
    }
    const lines = merged.split('\n');
    const start = group[0].startLine;
    const end = group[group.length - 1].endLine;
    const fence = serializeEmbedFence({ ...next, mode: 'fork', unit: target.unitId }).split('\n');
    const out = [...lines.slice(0, start), ...fence, ...lines.slice(end)].join('\n');
    editorRef.current?.applyBody(out);
    setForkEdit(null);
    notify(t('notes.exec.forkConverted'), 'success');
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
      return tools.map((x) => ({ id: x.id, name: x.name, description: x.description, category: x.category }));
    }
    return pipelines.map((x) => ({
      id: x.id,
      name: x.name,
      description: x.description,
      category: x.category,
    }));
  };

  /** 按分类分组（未分类排最后） */
  const groupInsertEntries = (list: InsertEntry[]): Array<[string, InsertEntry[]]> => {
    const map = new Map<string, InsertEntry[]>();
    for (const entry of list) {
      const key = entry.category?.trim() ?? '';
      const bucket = map.get(key) ?? [];
      bucket.push(entry);
      map.set(key, bucket);
    }
    return [...map.entries()].sort(([a], [b]) =>
      a === '' ? 1 : b === '' ? -1 : a.localeCompare(b),
    );
  };

  const toggleInsertKey = (key: string) =>
    setInsertSel((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));

  const toggleInsertGroup = (keys: string[], select: boolean) =>
    setInsertSel((prev) => {
      const next = new Set(prev);
      for (const key of keys) {
        if (select) next.add(key);
        else next.delete(key);
      }
      return [...next];
    });

  const insertSelected = () => {
    const items = resolveInsertKeys(insertSel);
    if (items.length > 0) void insertEntityBatch(items);
  };

  const startInsertDrag = (e: React.DragEvent, keys: string[]) => {
    e.dataTransfer.setData(INSERT_DRAG_MIME, JSON.stringify(keys));
    e.dataTransfer.effectAllowed = 'copy';
  };

  /** 拖拽到正文：按落点偏移批量插入；落在面板 / 工具栏等非正文区域不插入 */
  const handleInsertDrop = (e: React.DragEvent) => {
    setInsertDropActive(false);
    const raw = e.dataTransfer.getData(INSERT_DRAG_MIME);
    if (!raw) return;
    e.preventDefault();
    const offset = editorRef.current?.offsetFromPoint(e.clientX, e.clientY) ?? null;
    if (offset === null) return;
    try {
      const keys = JSON.parse(raw) as string[];
      const items = resolveInsertKeys(keys);
      if (items.length > 0) void insertEntityBatch(items, offset);
    } catch {
      /* 非法拖拽数据忽略 */
    }
  };

  /** 插入面板：工具 / 流水线页签 + 搜索 + 分类折叠 + 多选 + 拖拽 */
  const renderInsertPanel = () => {
    const entries = insertEntries(insertTab);
    const groups = groupInsertEntries(entries);
    const emptyLabel = insertTab === 'tool' ? t('notes.insertEmptyTool') : t('notes.insertEmptyPipeline');
    const renderEntry = (entry: ReturnType<typeof insertEntries>[number]) => {
      const key = insertKey(insertTab, entry.id);
      const checked = insertMulti && insertSel.includes(key);
      const dragKeys = insertMulti && checked && insertSel.length > 1 ? insertSel : [key];
      return (
        <div
          key={key}
          className={`tool-panel-item ${checked ? 'selected' : ''}`}
          draggable
          onDragStart={(e) => startInsertDrag(e, dragKeys)}
          onClick={
            insertMulti
              ? () => toggleInsertKey(key)
              : () =>
                  void insertEntityBatch([
                    {
                      kind: insertTab,
                      id: entry.id,
                      name: entry.name,
                      description: entry.description,
                    },
                  ])
          }
          title={entry.name}
        >
          {insertMulti && (
            <input
              type="checkbox"
              className="panel-check"
              checked={checked}
              onChange={() => toggleInsertKey(key)}
              onClick={(e) => e.stopPropagation()}
              aria-label={entry.name}
            />
          )}
          <span className="insert-item-icon">
            {insertTab === 'tool' ? <IconTools size={14} /> : <IconPipelines size={14} />}
          </span>
          <span>{entry.name}</span>
        </div>
      );
    };

    const searching = insertQuery.trim().length > 0;
    if (!insertPos) return null;
    return createPortal(
      <>
        <div
          ref={insertPanelRef}
          className="dropdown-menu note-insert-panel"
          style={{
            position: 'fixed',
            top: insertPos.top,
            bottom: insertPos.bottom,
            right: insertPos.right,
            maxHeight: insertPos.maxHeight,
          }}
          onDragOver={(e) => e.stopPropagation()}
          onDrop={(e) => e.stopPropagation()}
        >
          <div className="note-insert-head">
            <span className="note-insert-title"><IconTools size={14} /> {t('notes.insertPanel')}</span>
            <button type="button" className="icon-btn" onClick={() => setInsertOpen(false)} title={t('common.close')}>
              <IconClose size={14} />
            </button>
          </div>
          <div className="note-insert-toolbar">
            <div className="mode-switch" role="tablist">
              <button
                type="button"
                className={`mode-btn ${insertTab === 'tool' ? 'active' : ''}`}
                onClick={() => setInsertTab('tool')}
              >
                {t('notes.insertTabTools')}
              </button>
              <button
                type="button"
                className={`mode-btn ${insertTab === 'pipeline' ? 'active' : ''}`}
                onClick={() => setInsertTab('pipeline')}
              >
                {t('notes.insertTabPipelines')}
              </button>
            </div>
            <button
              type="button"
              className={`panel-multi-btn ${insertMulti ? 'active' : ''}`}
              aria-pressed={insertMulti}
              onClick={() => {
                setInsertMulti(!insertMulti);
                if (insertMulti) setInsertSel([]);
              }}
            >
              {t('notes.insertMulti')}
            </button>
          </div>
          <div className="note-insert-search">
            <IconSearch size={15} />
            <input
              value={insertQuery}
              placeholder={insertTab === 'tool' ? t('notes.insertSearchTool') : t('notes.insertSearchPipeline')}
              onChange={(e) => {
                setInsertQuery(e.target.value);
                insertSearch.search(e.target.value);
              }}
            />
            {searching && (
              <button
                type="button"
                className="icon-btn"
                title={t('common.closeSearch')}
                onClick={() => {
                  setInsertQuery('');
                  insertSearch.clear();
                }}
              >
                <IconClose size={14} />
              </button>
            )}
          </div>
          <div className="note-insert-groups">
            {groups.length === 0 ? (
              <div className="field-hint">{emptyLabel}</div>
            ) : searching ? (
              groups.flatMap(([, list]) => list).map(renderEntry)
            ) : (
              groups.map(([cat, list]) => {
                const groupKey = `${insertTab}:${cat || '__none__'}`;
                const open = insertGroups[groupKey] ?? true;
                const keys = list.map((entry) => insertKey(insertTab, entry.id));
                const allSelected = insertMulti && keys.length > 0 && keys.every((k) => insertSel.includes(k));
                const someSelected =
                  insertMulti && !allSelected && keys.some((k) => insertSel.includes(k));
                return (
                  <div className="tool-panel-group" key={groupKey}>
                    <div className="tool-panel-group-head">
                      {insertMulti && (
                        <input
                          type="checkbox"
                          className="panel-check"
                          checked={allSelected}
                          ref={(el) => {
                            if (el) el.indeterminate = someSelected;
                          }}
                          onChange={(e) => toggleInsertGroup(keys, e.target.checked)}
                          aria-label={cat || t('item.uncategorized')}
                        />
                      )}
                      <button
                        type="button"
                        className="group-toggle"
                        onClick={() =>
                          setInsertGroups((prev) => ({ ...prev, [groupKey]: !open }))
                        }
                        aria-expanded={open}
                      >
                        <IconChevronDown size={14} className={`group-chevron ${open ? '' : 'collapsed'}`} />
                        <span className="tool-panel-group-title">
                          {cat || t('item.uncategorized')}
                        </span>
                        <span className="group-count">{list.length}</span>
                      </button>
                    </div>
                    {open && list.map(renderEntry)}
                  </div>
                );
              })
            )}
          </div>
          <div className="note-insert-foot">
            <span className="note-insert-hint">
              <IconGrip size={13} />
              {insertMulti
                ? t('notes.insertSelectedCount', { count: String(insertSel.length) })
                : t('notes.insertDragHint')}
            </span>
            {insertMulti && (
              <button
                type="button"
                className="btn small"
                disabled={insertSel.length === 0}
                onClick={insertSelected}
              >
                {t('notes.insertSelected')}
              </button>
            )}
          </div>
        </div>
      </>,
      document.body,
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
          <IconImage size={14} />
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
        <button
          type="button"
          className="note-md-btn"
          title={t('notes.insertAttachment')}
          aria-label={t('notes.insertAttachment')}
          onClick={() => attachmentInputRef.current?.click()}
        >
          <IconPaperclip size={14} />
        </button>
        <input
          ref={attachmentInputRef}
          type="file"
          multiple
          accept={ATTACHMENT_ACCEPT}
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.currentTarget.value = '';
            if (files.length > 0) void pickAttachments(files);
          }}
        />
      </div>
      <span className="note-md-sep" />
      <div className="note-md-group">
        <div className="menu-anchor">
          <button
            ref={insertBtnRef}
            type="button"
            className={`note-md-btn ${insertOpen ? 'active' : ''}`}
            title={t('notes.insertPanel')}
            aria-label={t('notes.insertPanel')}
            onClick={() => {
              setInsertOpen(!insertOpen);
              if (!insertOpen) {
                setInsertQuery('');
                insertSearch.clear();
              }
            }}
          >
            <IconTools size={14} />
          </button>
          {insertOpen && renderInsertPanel()}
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
          className={`exec-chip${unit.local || unit.viaFence ? ' exec-chip-fork' : ''}`}
          onClick={() => openExecUnit(unit)}
          title={unit.local || unit.viaFence ? t('embed.adjust') : t('notes.exec.editBlock')}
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

      {/* 正文编辑区（三模式 + 工具栏 + 预览，由公共组件承载）；支持把插入面板的勾选项拖拽到这里 */}
      <div
        className={`note-editor-dropzone ${insertDropActive ? 'drag-over' : ''}`}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes(INSERT_DRAG_MIME)) return;
          // 仅正文文本区接受拖放：拖回工具/流水线列表或工具栏时不插入
          if (!editorRef.current?.isBodyPoint(e.clientX, e.clientY)) {
            setInsertDropActive(false);
            return;
          }
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          setInsertDropActive(true);
        }}
        onDragLeave={() => setInsertDropActive(false)}
        onDrop={handleInsertDrop}
      >
        <MarkdownBodyEditor
          ref={editorRef}
          initialBody={initialBody}
          onBodyChange={setEffectiveBody}
          resolveUrl={resolveNoteAssetUrl}
          editableEmbeds
          toolbarExtra={toolbarExtra}
          beforeContent={execBar}
          onPasteImages={pickImages}
        />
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
          onAdjust={
            execUnitEdit.unit.kind === 'code'
              ? undefined
              : () => void openAdjustFromExecUnit(execUnitEdit.unit)
          }
          onClose={() => setExecUnitEdit(null)}
        />
      )}

      {forkEdit && (
        <ForkEditModal
          spec={forkEdit.spec}
          activeEntity={forkEdit.activeEntity}
          title={forkEdit.title}
          onSave={saveForkEdit}
          onClose={() => setForkEdit(null)}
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
