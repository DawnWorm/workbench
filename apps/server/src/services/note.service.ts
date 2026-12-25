import { v4 as uuid } from 'uuid';
import { createZip, readZip } from '@workbench/shared';
import type {
  EntityMap,
  ExecLanguage,
  Note,
  NoteAssetKind,
  NoteColorKey,
  NoteExecConfig,
  NoteExecConfigInput,
  NoteImportMetaResult,
  NoteInput,
  NoteSearchHit,
  NoteSummary,
  NoteTransferAsset,
  NoteTransferDependencies,
  NoteTransferPackage,
  Notebook,
  ToolRuntimeOverride,
} from '@workbench/shared';
import type { NoteDependencyService } from './note.dependency.service.js';
import { NoteAssetService, type NoteAssetSaved } from './note.asset.service.js';
import { NoteFileService } from './note.file.service.js';
import { NotebookService, normalizeNoteColor } from './notebook.service.js';
import { searchNotes } from './note.search.service.js';
import { Store, type NoteMeta } from '../store/store.js';
import { NotFoundError, ValidationError } from '../errors.js';

/** 正文长度上限（字符） */
const MAX_BODY = 524_288;
/** 检索分批大小 / 命中上限 */
const SEARCH_BATCH = 200;
const SEARCH_LIMIT = 200;

/** 元数据 → 列表摘要（不含正文） */
function toSummary(meta: NoteMeta): NoteSummary {
  const summary: NoteSummary = {
    id: meta.id,
    name: meta.name,
    description: meta.description,
    color: meta.color,
    favorite: meta.favorite,
    pinned: meta.pinned,
    notebookId: meta.notebookId,
    sortOrder: meta.sortOrder,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  };
  if (meta.executable) summary.executable = true;
  return summary;
}

const EXEC_LANG_SET = new Set<string>(['python', 'js', 'java', 'shell']);

/** 执行配置规范化：类型不符抛 sys:noteExecInvalid；未知语言键忽略 */
function normalizeExecConfig(input: NoteExecConfigInput): NoteExecConfig {
  if (!input || typeof input !== 'object') throw new ValidationError('sys:noteExecInvalid');
  const out: NoteExecConfig = {};

  if (input.runtimeOverrides !== undefined) {
    if (!input.runtimeOverrides || typeof input.runtimeOverrides !== 'object') {
      throw new ValidationError('sys:noteExecInvalid');
    }
    const overrides: NonNullable<NoteExecConfig['runtimeOverrides']> = {};
    for (const [lang, value] of Object.entries(input.runtimeOverrides)) {
      if (!EXEC_LANG_SET.has(lang) || !value || typeof value !== 'object') continue;
      overrides[lang as ExecLanguage] = value as NonNullable<NoteExecConfig['runtimeOverrides']>[ExecLanguage];
    }
    out.runtimeOverrides = overrides;
  }

  if (input.interpreters !== undefined) {
    if (!input.interpreters || typeof input.interpreters !== 'object' || Array.isArray(input.interpreters)) {
      throw new ValidationError('sys:noteExecInvalid');
    }
    const interpreters: NonNullable<NoteExecConfig['interpreters']> = {};
    for (const [lang, value] of Object.entries(input.interpreters)) {
      if (!EXEC_LANG_SET.has(lang)) continue;
      if (typeof value !== 'string') throw new ValidationError('sys:noteExecInvalid');
      if (value.trim()) interpreters[lang as ExecLanguage] = value.trim();
    }
    out.interpreters = interpreters;
  }

  if (input.javaHome !== undefined) {
    if (typeof input.javaHome !== 'string') throw new ValidationError('sys:noteExecInvalid');
    if (input.javaHome.trim()) out.javaHome = input.javaHome.trim();
  }

  if (input.env !== undefined) {
    if (!input.env || typeof input.env !== 'object' || Array.isArray(input.env)) {
      throw new ValidationError('sys:noteExecInvalid');
    }
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(input.env)) {
      if (typeof value !== 'string') throw new ValidationError('sys:noteExecInvalid');
      env[key] = value;
    }
    out.env = env;
  }

  if (input.programArgs !== undefined) {
    if (!Array.isArray(input.programArgs) || input.programArgs.some((x) => typeof x !== 'string')) {
      throw new ValidationError('sys:noteExecInvalid');
    }
    out.programArgs = [...input.programArgs];
  }

  if (input.cwd !== undefined) {
    if (typeof input.cwd !== 'string') throw new ValidationError('sys:noteExecInvalid');
    if (input.cwd.trim()) out.cwd = input.cwd.trim();
  }

  if (input.timeoutMs !== undefined) {
    if (typeof input.timeoutMs !== 'number' || !Number.isFinite(input.timeoutMs)) {
      throw new ValidationError('sys:noteExecInvalid');
    }
    out.timeoutMs = Math.max(0, Math.floor(input.timeoutMs));
  }

  return out;
}

function mimeFromExt(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'application/octet-stream';
}

/**
 * 笔记业务逻辑：元数据在 SQLite，正文在 `.md` 文件。
 * 校验集中在此；删除时按登记表引用计数清理独占图片。
 */
export class NoteService {
  private readonly notebooks: NotebookService;
  /** 笔记删除后的执行清理回调（由 index 注入 NoteExecService.disposeNote） */
  private execDisposer?: (noteId: string) => void;
  /** 按语言生成锁定快照（由 index 注入，避免本服务直接依赖运行时解析） */
  private lockResolver?: (language: ExecLanguage, interpreter?: string) => Promise<ToolRuntimeOverride>;
  /** 依赖收集与引用改写（由 index 注入 NoteDependencyService，避免本服务依赖工具/流水线服务） */
  private dependencyResolver?: Pick<NoteDependencyService, 'collect' | 'rewriteNoteRefs'>;

  constructor(
    private readonly store: Store,
    private readonly files: NoteFileService,
    private readonly assets: NoteAssetService,
  ) {
    this.notebooks = new NotebookService(store);
  }

  /** 列表只查元数据，不读任何文件 */
  list(): NoteSummary[] {
    return this.store.listNotes().map(toSummary);
  }

  get(id: string): Note {
    const meta = this.store.getNote(id);
    if (!meta) throw new NotFoundError('sys:noteNotFound');
    return this.toNote(meta);
  }

  create(input: NoteInput): Note {
    const name = this.validateName(input.name);
    const body = input.body ?? '';
    this.validateBody(body);
    const color = normalizeNoteColor(input.color);
    const notebookId = this.resolveNotebookId(input.notebookId);
    const executable = this.validateExecutable(input.executable);

    const now = Date.now();
    const id = uuid();
    const file = this.files.fileOf(name, id);
    const meta: NoteMeta = {
      id,
      name,
      description: input.description ?? '',
      file,
      favorite: input.favorite ?? false,
      pinned: input.pinned ?? false,
      sortOrder: this.nextSortOrder(),
      createdAt: now,
      updatedAt: now,
      executable,
    };
    if (color) meta.color = color;
    if (notebookId) meta.notebookId = notebookId;

    // 先写文件再写库；库失败时删除文件补偿
    this.files.write(file, body);
    try {
      this.store.createNote(meta);
    } catch (err) {
      this.files.remove(file);
      throw err;
    }
    return { ...toSummary(meta), body };
  }

  update(id: string, input: Partial<NoteInput>): Note {
    const meta = this.store.getNote(id);
    if (!meta) throw new NotFoundError('sys:noteNotFound');

    const name = input.name === undefined ? meta.name : this.validateName(input.name);
    if (input.body !== undefined) this.validateBody(input.body);
    const color = input.color === undefined ? meta.color : normalizeNoteColor(input.color);
    const notebookId =
      input.notebookId === undefined ? meta.notebookId : this.resolveNotebookId(input.notebookId);

    let file = meta.file;
    if (input.body !== undefined) {
      this.files.write(file, input.body);
    }
    if (name !== meta.name) {
      const nextFile = this.files.fileOf(name, id);
      if (nextFile !== file) {
        try {
          this.files.rename(file, nextFile);
          file = nextFile;
        } catch {
          // 重命名失败保留旧文件，不阻断保存
        }
      }
    }

    const next: NoteMeta = {
      ...meta,
      name,
      file,
      description: input.description ?? meta.description,
      favorite: input.favorite ?? meta.favorite,
      pinned: input.pinned ?? meta.pinned,
      executable:
        input.executable === undefined ? meta.executable : this.validateExecutable(input.executable),
      updatedAt: Date.now(),
    };
    if (color) next.color = color;
    else delete next.color;
    if (notebookId) next.notebookId = notebookId;
    else delete next.notebookId;
    this.store.updateNote(next);

    const body = input.body !== undefined ? input.body : this.files.read(file);
    const note: Note = { ...toSummary(next), body: body ?? '' };
    if (body === undefined) note.bodyMissing = true;
    return note;
  }

  /** 删除：资源登记行 → 正文文件 → 无引用的图片 → 执行会话与内核 */
  remove(id: string): void {
    const meta = this.store.getNote(id);
    if (!meta) throw new NotFoundError('sys:noteNotFound');
    const filenames = this.store.deleteAssetsByNote(id);
    this.files.remove(meta.file);
    for (const filename of filenames) {
      if (this.store.countAssetRefs(filename) === 0) this.assets.removeFile(filename);
    }
    this.execDisposer?.(id);
  }

  /** 注入执行清理回调（避免服务间循环依赖） */
  setExecDisposer(disposer: (noteId: string) => void): void {
    this.execDisposer = disposer;
  }

  /** 注入按语言的运行时锁定快照生成器（执行设置保存时使用） */
  setLockResolver(
    resolver: (language: ExecLanguage, interpreter?: string) => Promise<ToolRuntimeOverride>,
  ): void {
    this.lockResolver = resolver;
  }

  /** 注入依赖收集与引用改写器（导出收集依赖、导入按 entityMap 改写正文） */
  setDependencyResolver(resolver: Pick<NoteDependencyService, 'collect' | 'rewriteNoteRefs'>): void {
    this.dependencyResolver = resolver;
  }

  reorder(order: Record<string, number>): void {
    this.store.reorderNotes(order);
  }

  /** 登记上传的资源（图片 / 附件）；笔记不存在时 404 */
  addAsset(noteId: string, asset: NoteAssetSaved): void {
    if (!this.store.getNote(noteId)) throw new NotFoundError('sys:noteNotFound');
    this.store.createAsset({
      id: uuid(),
      noteId,
      filename: asset.filename,
      originalName: asset.originalName || asset.filename,
      mime: asset.mime,
      size: asset.size,
      kind: asset.kind,
      createdAt: Date.now(),
    });
  }

  /** 静态读取时反查登记信息（mime / 原名 / 类别）；未登记返回 undefined */
  assetMeta(
    filename: string,
  ): { mime: string; originalName: string; kind: NoteAssetKind } | undefined {
    const row = this.store.findAssetByFilename(filename);
    if (!row) return undefined;
    return { mime: row.mime, originalName: row.originalName, kind: row.kind };
  }

  /** 静态读取时反查登记 mime；未登记返回 undefined */
  assetMime(filename: string): string | undefined {
    return this.store.findAssetByFilename(filename)?.mime;
  }

  batchSetNotebook(ids: string[], notebookId: string | null): number {
    if (notebookId !== null) this.resolveNotebookId(notebookId);
    return this.store.batchSetNotebook(ids, notebookId);
  }

  /** 逐条删除；不存在的 id 跳过 */
  batchRemove(ids: string[]): number {
    let deleted = 0;
    for (const id of ids) {
      if (!this.store.getNote(id)) continue;
      this.remove(id);
      deleted += 1;
    }
    return deleted;
  }

  /** 导出：元数据 + 正文 + 正文引用的图片（缺失图片收集到 missingAssets） */
  export(ids: string[]): { payload: NoteTransferPackage; missingAssets: string[] } {
    const notes = ids.map((id) => this.get(id));
    const notebookIds = [
      ...new Set(notes.map((n) => n.notebookId).filter((v): v is string => Boolean(v))),
    ];
    const notebooks = notebookIds
      .map((id) => this.store.getNotebook(id))
      .filter((v): v is Notebook => Boolean(v));

    const filenames = new Set<string>();
    for (const note of notes) {
      for (const match of note.body.matchAll(/assets\/([A-Za-z0-9._-]+)/g)) {
        filenames.add(match[1]);
      }
    }

    const assets: NoteTransferAsset[] = [];
    const missingAssets: string[] = [];
    for (const filename of filenames) {
      const dataBase64 = this.assets.readBase64(filename);
      if (dataBase64 === undefined) {
        missingAssets.push(filename);
        continue;
      }
      const registered = this.store.findAssetByFilename(filename);
      assets.push({
        filename,
        mime: registered?.mime ?? mimeFromExt(filename),
        size: registered?.size ?? Buffer.from(dataBase64, 'base64').length,
        dataBase64,
        originalName: registered?.originalName ?? filename,
        kind: registered?.kind ?? 'image',
      });
    }

    const dependencies: NoteTransferDependencies = this.dependencyResolver
      ? this.dependencyResolver.collect(notes)
      : { tools: [], pipelines: [], refs: [] };

    return {
      payload: {
        version: 1,
        exportedAt: new Date().toISOString(),
        notebooks,
        notes,
        assets,
        dependencies,
      },
      missingAssets,
    };
  }

  /** 导出 ZIP：manifest.json（assets 仅元数据）+ assets/* 二进制（store 无压缩） */
  exportZip(ids: string[]): Buffer {
    const { payload } = this.export(ids);
    const manifest = {
      format: 'workbench-note-package',
      ...payload,
      assets: payload.assets.map((asset) => {
        const meta: Omit<NoteTransferAsset, 'dataBase64'> = {
          filename: asset.filename,
          mime: asset.mime,
          size: asset.size,
        };
        if (asset.originalName !== undefined) meta.originalName = asset.originalName;
        if (asset.kind !== undefined) meta.kind = asset.kind;
        return meta;
      }),
    };
    const encoder = new TextEncoder();
    const entries = [
      { name: 'manifest.json', data: encoder.encode(JSON.stringify(manifest)) },
      ...payload.assets.map((asset) => ({
        name: `assets/${asset.filename}`,
        data: new Uint8Array(Buffer.from(asset.dataBase64, 'base64')),
      })),
    ];
    return Buffer.from(createZip(entries));
  }

  /**
   * 导入解包：ZIP → NoteTransferPackage。
   * 读取 manifest.json，按 filename 合并清单 assets 元数据与 assets/* 二进制；
   * 损坏、缺清单、版本不符、清单与条目不一致（缺条目/多余条目/非法条目）一律 sys:noteImportInvalid。
   */
  unpackImport(zipBytes: Buffer): NoteTransferPackage {
    let entries: ReturnType<typeof readZip>;
    try {
      entries = readZip(zipBytes);
    } catch {
      throw new ValidationError('sys:noteImportInvalid');
    }

    let manifestEntry: (typeof entries)[number] | undefined;
    const assetEntries = new Map<string, Uint8Array>();
    for (const entry of entries) {
      if (entry.name === 'manifest.json') {
        if (manifestEntry) throw new ValidationError('sys:noteImportInvalid');
        manifestEntry = entry;
        continue;
      }
      const prefix = 'assets/';
      const filename = entry.name.startsWith(prefix) ? entry.name.slice(prefix.length) : '';
      if (!filename || filename.includes('/') || filename.includes('\\')) {
        throw new ValidationError('sys:noteImportInvalid');
      }
      if (assetEntries.has(filename)) throw new ValidationError('sys:noteImportInvalid');
      assetEntries.set(filename, entry.data);
    }
    if (!manifestEntry) throw new ValidationError('sys:noteImportInvalid');

    let manifest: Partial<NoteTransferPackage>;
    try {
      manifest = JSON.parse(new TextDecoder('utf-8').decode(manifestEntry.data));
    } catch {
      throw new ValidationError('sys:noteImportInvalid');
    }
    if (
      !manifest ||
      manifest.version !== 1 ||
      !Array.isArray(manifest.notes) ||
      !Array.isArray(manifest.notebooks) ||
      !Array.isArray(manifest.assets)
    ) {
      throw new ValidationError('sys:noteImportInvalid');
    }

    const manifestNames = new Set<string>();
    for (const meta of manifest.assets) {
      if (!meta || typeof meta !== 'object' || typeof meta.filename !== 'string' || !meta.filename) {
        throw new ValidationError('sys:noteImportInvalid');
      }
      if (manifestNames.has(meta.filename)) throw new ValidationError('sys:noteImportInvalid');
      manifestNames.add(meta.filename);
    }
    if (manifestNames.size !== assetEntries.size) throw new ValidationError('sys:noteImportInvalid');
    for (const filename of manifestNames) {
      if (!assetEntries.has(filename)) throw new ValidationError('sys:noteImportInvalid');
    }

    const assets: NoteTransferAsset[] = manifest.assets.map((meta) => ({
      ...meta,
      dataBase64: Buffer.from(assetEntries.get(meta.filename)!).toString('base64'),
    }));
    // manifest.format 仅用于标识清单格式，不进入转移包出参
    const { format: _format, ...rest } = manifest as Partial<NoteTransferPackage> & {
      format?: unknown;
    };
    return { ...(rest as NoteTransferPackage), assets };
  }

  /**
   * 导入阶段一：建笔记本映射 + 逐篇建笔记与正文文件。
   * 单事务提交本批元数据；事务失败清理本批新写文件。
   */
  importMeta(batch: NoteTransferPackage, entityMap?: EntityMap): NoteImportMetaResult {
    if (
      !batch ||
      batch.version !== 1 ||
      !Array.isArray(batch.notes) ||
      !Array.isArray(batch.notebooks)
    ) {
      throw new ValidationError('sys:noteImportInvalid');
    }

    // 笔记本按名称复用或新建
    const notebookMap = new Map<string, string>();
    let createdNotebooks = 0;
    for (const pkg of batch.notebooks) {
      const name = (pkg?.name ?? '').trim();
      if (!name) continue;
      const existing = this.store.findNotebookByName(name);
      if (existing) {
        if (pkg.id) notebookMap.set(pkg.id, existing.id);
        continue;
      }
      let color: NoteColorKey | undefined;
      try {
        color = normalizeNoteColor(pkg.color ?? undefined);
      } catch {
        color = undefined;
      }
      const created = this.notebooks.create({ name, color });
      createdNotebooks += 1;
      if (pkg.id) notebookMap.set(pkg.id, created.id);
    }

    const takenNames = new Set(this.store.listNotes().map((n) => n.name));
    const now = Date.now();
    let sortOrder = this.nextSortOrder();
    const metas: NoteMeta[] = [];
    const writtenFiles: string[] = [];
    const noteIdMap: Record<string, string> = {};

    for (const pkg of batch.notes) {
      const baseName = (pkg?.name ?? '').trim() || 'untitled';
      const name = this.uniqueName(baseName, takenNames);
      const id = uuid();
      const file = this.files.fileOf(name, id);
      const rawBody = typeof pkg?.body === 'string' ? pkg.body : '';
      const body =
        entityMap && this.dependencyResolver
          ? this.dependencyResolver.rewriteNoteRefs(rawBody, entityMap)
          : rawBody;

      this.files.write(file, body);
      writtenFiles.push(file);

      const meta: NoteMeta = {
        id,
        name,
        description: pkg?.description ?? '',
        file,
        favorite: Boolean(pkg?.favorite),
        pinned: Boolean(pkg?.pinned),
        sortOrder: sortOrder++,
        createdAt: typeof pkg?.createdAt === 'number' ? pkg.createdAt : now,
        updatedAt: now,
      };
      try {
        const color = normalizeNoteColor(pkg?.color ?? undefined);
        if (color) meta.color = color;
      } catch {
        /* 包内非法颜色按无标识处理，不阻断导入 */
      }
      // 可执行标记随包迁移：导入后的可执行笔记需保持可执行（执行配置不迁移，按本机默认）
      if (pkg?.executable === true) meta.executable = true;
      if (pkg?.notebookId) {
        const mapped = notebookMap.get(pkg.notebookId) ?? (this.store.getNotebook(pkg.notebookId) ? pkg.notebookId : undefined);
        if (mapped) meta.notebookId = mapped;
      }
      metas.push(meta);
      if (pkg?.id) noteIdMap[pkg.id] = id;
    }

    try {
      this.store.createNotesBatch(metas);
    } catch (err) {
      for (const file of writtenFiles) this.files.remove(file);
      throw err;
    }

    return { importedNotes: metas.length, createdNotebooks, noteIdMap };
  }

  /** 检索：空关键词短路；按批读正文，命中达上限提前结束 */
  search(q: string, color?: NoteColorKey): NoteSearchHit[] {
    if (!q.trim()) return [];
    const hits: NoteSearchHit[] = [];
    let cursor: { createdAt: number; id: string } | null = null;
    while (hits.length < SEARCH_LIMIT) {
      const batch = this.store.iterateNotesMeta(cursor, SEARCH_BATCH);
      if (batch.length === 0) break;
      const docs = batch.map((meta) => ({ meta, body: this.files.read(meta.file) ?? '' }));
      hits.push(...searchNotes(docs, q, color, SEARCH_LIMIT - hits.length));
      const last = batch[batch.length - 1];
      cursor = { createdAt: last.createdAt, id: last.id };
      if (batch.length < SEARCH_BATCH) break;
    }
    return hits.slice(0, SEARCH_LIMIT);
  }

  private toNote(meta: NoteMeta): Note {
    const body = this.files.read(meta.file);
    const note: Note = { ...toSummary(meta), body: body ?? '' };
    if (body === undefined) note.bodyMissing = true;
    if (meta.execConfig) note.execConfig = meta.execConfig;
    return note;
  }

  // ---------- 可执行笔记 ----------

  /** 执行目标：元数据 + 正文 + 执行配置；不存在抛 404 */
  getExecTarget(id: string): { note: Note; config?: NoteExecConfig } {
    const meta = this.store.getNote(id);
    if (!meta) throw new NotFoundError('sys:noteNotFound');
    return { note: this.toNote(meta), config: meta.execConfig };
  }

  /** 切换可执行开关（仅改该列，不动其他字段与配置） */
  setExecutable(id: string, flag: boolean): Note {
    const meta = this.store.getNote(id);
    if (!meta) throw new NotFoundError('sys:noteNotFound');
    const next: NoteMeta = { ...meta, executable: this.validateExecutable(flag), updatedAt: Date.now() };
    this.store.updateNote(next);
    return this.toNote(next);
  }

  /** 写入执行配置（专用端点调用；编辑保存不会覆盖） */
  async setExecConfig(id: string, input: NoteExecConfigInput): Promise<NoteExecConfig> {
    const meta = this.store.getNote(id);
    if (!meta) throw new NotFoundError('sys:noteNotFound');
    const config = normalizeExecConfig(input);
    // 前端只提交 locked:true，这里生成完整快照（锁定后不再随系统默认漂移）
    if (config.runtimeOverrides && this.lockResolver) {
      for (const language of Object.keys(config.runtimeOverrides) as ExecLanguage[]) {
        const override = config.runtimeOverrides[language];
        if (!override?.locked || override.resolved) continue;
        config.runtimeOverrides[language] = await this.lockResolver(
          language,
          config.interpreters?.[language],
        );
      }
    }
    const next: NoteMeta = { ...meta, execConfig: config, updatedAt: Date.now() };
    this.store.updateNote(next);
    return config;
  }

  private validateExecutable(value: unknown): boolean {
    if (value === undefined) return false;
    if (typeof value !== 'boolean') throw new ValidationError('sys:noteExecInvalid');
    return value;
  }

  private validateName(name: string): string {
    const trimmed = (name ?? '').trim();
    if (!trimmed) throw new ValidationError('sys:noteNameRequired');
    return trimmed;
  }

  private validateBody(body: string): void {
    if (body.length > MAX_BODY) throw new ValidationError('sys:noteBodyTooLarge');
  }

  /** undefined = 保持（由调用方处理）；null = 未归属；非空必须存在 */
  private resolveNotebookId(value: string | null | undefined): string | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    if (!this.store.getNotebook(value)) throw new ValidationError('sys:notebookNotFound');
    return value;
  }

  private nextSortOrder(): number {
    return this.store.listNotes().reduce((max, n) => Math.max(max, n.sortOrder ?? 0), 0) + 1;
  }

  /** 同名冲突追加 ` (2)`、` (3)`… */
  private uniqueName(base: string, taken: Set<string>): string {
    if (!taken.has(base)) {
      taken.add(base);
      return base;
    }
    let index = 2;
    while (taken.has(`${base} (${index})`)) index += 1;
    const name = `${base} (${index})`;
    taken.add(name);
    return name;
  }
}
