import type {
  ApiError,
  DependencyApplyResult,
  DependencyConflict,
  DependencyResolution,
  EntityMap,
  ExternalFileRead,
  ExternalFileWriteInput,
  ExternalRecentFolder,
  ExternalWorkspaceFiles,
  Note,
  NoteAssetKind,
  NoteColorKey,
  NoteExecConfig,
  NoteExecConfigInput,
  NoteExecRequiredParam,
  NoteExecRunDetail,
  NoteExecRunSummary,
  NoteExecSession,
  NoteExecStartInput,
  NoteExecUnit,
  NoteImportMetaResult,
  NoteInput,
  NoteReorderPayload,
  NoteSearchHit,
  NoteSummary,
  NoteTransferDependencies,
  NoteTransferPackage,
  Notebook,
  NotebookInput,
} from '@workbench/shared';
import { gt, translateSys } from '../i18n';
import { api } from './client';

/** 二进制方法（ZIP 导出/导入）使用的 Base URL，与 client.ts 一致 */
const RAW_BASE = import.meta.env?.VITE_API_BASE ?? '';

/** raw fetch 错误响应处理：按 JSON 错误体翻译 sys: 消息并保留状态码 */
async function throwRawError(res: Response): Promise<never> {
  const body = (await res.json().catch(() => null)) as ApiError | null;
  const error = new Error(
    translateSys(body?.message) || gt('sys.requestFailed', { p1: res.status }),
  ) as Error & { status?: number };
  error.status = res.status;
  throw error;
}

export interface NoteAssetUpload {
  /** 原始文件名（可含非 ASCII） */
  filename: string;
  /** 可空；空时服务端按扩展名兜底 */
  mime: string;
  dataBase64: string;
  /** 导入链路：按原文件名落盘 */
  preserveName?: boolean;
  /** 导入链路透传原名 */
  originalName?: string;
  /** 前端预校验提示用；服务端重新判定，不信任该值 */
  kind?: NoteAssetKind;
}

export interface NoteExportResult {
  payload: NoteTransferPackage;
  missingAssets: string[];
}

/** 笔记相关请求封装：路径与 contracts §2 一一对应 */
export const notesApi = {
  // ---------- 笔记本 ----------
  listNotebooks: () => api.get<Notebook[]>('/api/notebooks'),
  createNotebook: (input: NotebookInput) => api.post<Notebook>('/api/notebooks', input),
  updateNotebook: (id: string, input: Partial<NotebookInput>) =>
    api.put<Notebook>(`/api/notebooks/${id}`, input),
  deleteNotebook: (id: string) => api.del<void>(`/api/notebooks/${id}`),
  reorderNotebooks: (order: Record<string, number>) =>
    api.post<{ ok: true }>('/api/notebooks/reorder', { order }),

  // ---------- 笔记 ----------
  listNotes: () => api.get<NoteSummary[]>('/api/notes'),
  getNote: (id: string) => api.get<Note>(`/api/notes/${id}`),
  createNote: (input: NoteInput) => api.post<Note>('/api/notes', input),
  updateNote: (id: string, input: Partial<NoteInput>) => api.put<Note>(`/api/notes/${id}`, input),
  deleteNote: (id: string) => api.del<void>(`/api/notes/${id}`),
  reorderNotes: (payload: NoteReorderPayload) =>
    api.post<{ ok: true }>('/api/notes/reorder', payload),
  batchSetNotebook: (ids: string[], notebookId: string | null) =>
    api.post<{ updated: number }>('/api/notes/batch-notebook', { ids, notebookId }),
  batchDeleteNotes: (ids: string[]) =>
    api.post<{ deleted: number }>('/api/notes/batch-delete', { ids }),
  searchNotes: (q: string, color?: NoteColorKey) => {
    const query = new URLSearchParams({ q });
    if (color) query.set('color', color);
    return api.get<NoteSearchHit[]>(`/api/notes/search?${query.toString()}`);
  },
  exportNotes: (ids: string[]) =>
    api.get<NoteExportResult>(`/api/notes/export?ids=${encodeURIComponent(ids.join(','))}`),
  /** 导出 ZIP：raw fetch 取二进制 Blob（不走 api 的 JSON 封装） */
  exportNotesZip: async (ids: string[]): Promise<Blob> => {
    let res: Response;
    try {
      res = await fetch(
        `${RAW_BASE}/api/notes/export/zip?ids=${encodeURIComponent(ids.join(','))}`,
      );
    } catch {
      throw new Error(gt('sys.networkDown'));
    }
    if (!res.ok) await throwRawError(res);
    return res.blob();
  },
  /** 导入解包：发送 ZIP 原始二进制（raw fetch），返回重组后的转移包 */
  unpackImport: async (file: Blob): Promise<NoteTransferPackage> => {
    let res: Response;
    try {
      res = await fetch(`${RAW_BASE}/api/notes/import/unpack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip' },
        body: file,
      });
    } catch {
      throw new Error(gt('sys.networkDown'));
    }
    if (!res.ok) await throwRawError(res);
    return (await res.json()) as NoteTransferPackage;
  },
  detectConflicts: (dependencies: NoteTransferDependencies) =>
    api.post<{ conflicts: DependencyConflict[] }>('/api/notes/import/conflicts', { dependencies }),
  applyDependencies: (dependencies: NoteTransferDependencies, resolutions: DependencyResolution[]) =>
    api.post<DependencyApplyResult>('/api/notes/import/dependencies', {
      dependencies,
      resolutions,
    }),
  importNotes: (payload: NoteTransferPackage, entityMap?: EntityMap) =>
    api.post<NoteImportMetaResult>(
      '/api/notes/import/meta',
      entityMap ? { ...payload, entityMap } : payload,
    ),
  uploadAsset: (noteId: string, input: NoteAssetUpload) =>
    api.post<{
      filename: string;
      originalName: string;
      size: number;
      mime: string;
      kind: NoteAssetKind;
    }>(`/api/notes/${noteId}/assets`, input),

  // ---------- 可执行笔记 ----------
  startExec: (noteId: string, input: NoteExecStartInput) =>
    api.post<{ sessionId: string }>(`/api/notes/${noteId}/exec`, input, { noRetry: true }),
  cancelExec: (noteId: string, sessionId: string) =>
    api.post<{ ok: boolean }>(`/api/notes/${noteId}/exec/${sessionId}/cancel`, undefined, {
      noRetry: true,
    }),
  getExecSession: (noteId: string, sessionId: string) =>
    api.get<NoteExecSession>(`/api/notes/${noteId}/exec/${sessionId}`, { noRetry: true }),
  getExecUnits: (noteId: string) =>
    api.get<{ units: NoteExecUnit[] }>(`/api/notes/${noteId}/exec/units`),
  getExecParams: (noteId: string, unitIds?: string[]) => {
    const query =
      unitIds && unitIds.length > 0
        ? `?unitIds=${encodeURIComponent(unitIds.join(','))}`
        : '';
    return api.get<NoteExecRequiredParam[]>(`/api/notes/${noteId}/exec/params${query}`);
  },
  saveExecConfig: (noteId: string, config: NoteExecConfigInput) =>
    api.put<NoteExecConfig>(`/api/notes/${noteId}/exec/config`, config),
  listExecRuns: (noteId: string, limit?: number) =>
    api.get<NoteExecRunSummary[]>(
      `/api/notes/${noteId}/exec/runs${limit ? `?limit=${limit}` : ''}`,
    ),
  getExecRun: (noteId: string, runId: string) =>
    api.get<NoteExecRunDetail>(`/api/notes/${noteId}/exec/runs/${runId}`),
};

/** 外部 md 工作区会话打开结果 */
export interface ExternalWorkspaceOpen extends ExternalWorkspaceFiles {
  sessionId: string;
}

const EXTERNAL_BASE = import.meta.env?.VITE_API_BASE ?? '';

/**
 * 外部 md 工作区请求封装：就地读写磁盘上的 md，永不写入工作台数据库。
 * 所有会话级请求用 noRetry，避免写回被自动重试。
 */
export const externalNotesApi = {
  open: (path: string) =>
    api.post<ExternalWorkspaceOpen>('/api/external-notes/open', { path }, { noRetry: true }),
  listFiles: (sid: string) =>
    api.get<ExternalWorkspaceFiles>(`/api/external-notes/${sid}/files`, { noRetry: true }),
  readFile: (sid: string, path: string) =>
    api.get<ExternalFileRead>(
      `/api/external-notes/${sid}/file?path=${encodeURIComponent(path)}`,
      { noRetry: true },
    ),
  writeFile: (sid: string, input: ExternalFileWriteInput) =>
    api.put<{ mtimeMs: number }>(`/api/external-notes/${sid}/file`, input),
  close: (sid: string) =>
    api.post<{ ok: true }>(`/api/external-notes/${sid}/close`, {}, { noRetry: true }),
  recent: () => api.get<{ folders: ExternalRecentFolder[] }>('/api/external-notes/recent'),
  /** 只读资源绝对 URL（供 Markdown 预览解析相对引用） */
  resourceUrl: (sid: string, path: string) =>
    `${EXTERNAL_BASE}/api/external-notes/${sid}/resource?path=${encodeURIComponent(path)}`,
};

