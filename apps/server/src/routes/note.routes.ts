import { createReadStream, statSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import {
  NOTE_COLOR_KEYS,
  type DependencyResolution,
  type EntityMap,
  type NoteColorKey,
  type NoteExecConfigInput,
  type NoteExecStartInput,
  type NoteInput,
  type NoteReorderPayload,
  type NoteTransferDependencies,
  type NoteTransferPackage,
} from '@workbench/shared';
import type { NoteService } from '../services/note.service.js';
import type { NoteDependencyService } from '../services/note.dependency.service.js';
import type { NoteAssetInput } from '../services/note.asset.service.js';
import { NoteAssetService } from '../services/note.asset.service.js';
import type { NoteExecService } from '../services/note.exec.service.js';
import type { NotebookService } from '../services/notebook.service.js';
import type { BackupService } from '../services/backup.service.js';
import { NotFoundError, ValidationError } from '../errors.js';

/** 上传 / 导入路由的请求体上限 */
const BODY_LIMIT = 20 * 1024 * 1024;
/** 资源上传请求体上限（50MB 附件经 base64 膨胀后约 70MB） */
const ASSET_BODY_LIMIT = 70 * 1024 * 1024;

/** 按扩展名兜底推断 mime */
function mimeByExt(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'application/octet-stream';
}

/** 读取响应的 Content-Disposition：内联白名单用 inline，其余用 attachment 并还原原名 */
function contentDisposition(originalName: string, mime: string): string {
  const encoded = encodeURIComponent(originalName);
  const dot = originalName.lastIndexOf('.');
  const ext = dot > 0 ? originalName.slice(dot) : '';
  const asciiFallback = /^[A-Za-z0-9._-]+$/.test(originalName) ? originalName : `download${ext}`;
  const type = NoteAssetService.isInlineMime(mime) ? 'inline' : 'attachment';
  return `${type}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function parseColor(raw: unknown): NoteColorKey | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (!NOTE_COLOR_KEYS.includes(raw as NoteColorKey)) {
    throw new ValidationError('sys:noteColorInvalid');
  }
  return raw as NoteColorKey;
}

/** 导出 ZIP 下载文件名：notes-export-YYYYMMDD-HHmm.zip（本地时间） */
function exportZipFilename(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `notes-export-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(
    now.getHours(),
  )}${pad(now.getMinutes())}.zip`;
}

/**
 * 笔记路由。静态段（search / export / assets / reorder / batch-* / import）
 * 必须先于 `/:id` 注册，避免被 `:id` 吞掉。
 */
export function registerNoteRoutes(
  app: FastifyInstance,
  noteService: NoteService,
  noteDependency: NoteDependencyService,
  noteAssetService: NoteAssetService,
  _notebookService: NotebookService,
  noteExec: NoteExecService,
  backups: BackupService,
): void {
  // ---------- 静态段（先于 :id） ----------

  app.get<{ Querystring: { q?: string; color?: string } }>('/api/notes/search', async (req) => {
    const q = req.query.q ?? '';
    const color = parseColor(req.query.color);
    return noteService.search(q, color);
  });

  app.get<{ Querystring: { ids?: string } }>('/api/notes/export', async (req) => {
    const ids = (req.query.ids ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return noteService.export(ids);
  });

  // 派生（fork）规模闸阈值（前端保存前提示用；只提示不拦截）
  app.get('/api/notes/fork-limits', async () => noteExec.forkLimits());

  app.get<{ Querystring: { ids?: string } }>('/api/notes/export/zip', async (req, reply) => {
    const ids = (req.query.ids ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const zip = noteService.exportZip(ids);
    reply.header('Content-Disposition', `attachment; filename="${exportZipFilename()}"`);
    reply.header('Content-Length', zip.length);
    return reply.type('application/zip').send(zip);
  });

  // 静态资源读取（三级 mime 兜底 + nosniff + 内联/下载语义）
  app.get<{ Params: { filename: string } }>('/api/notes/assets/:filename', async (req, reply) => {
    const abs = noteAssetService.resolve(req.params.filename);
    if (!abs) return reply.status(404).send();
    const meta = noteService.assetMeta(req.params.filename);
    const mime = meta?.mime ?? mimeByExt(req.params.filename);
    const originalName = meta?.originalName ?? req.params.filename;
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Content-Length', statSync(abs).size);
    reply.header('Content-Disposition', contentDisposition(originalName, mime));
    return reply.type(mime).send(createReadStream(abs));
  });

  app.post<{ Body: NoteReorderPayload }>('/api/notes/reorder', async (req) => {
    noteService.reorder(req.body?.order ?? {});
    return { ok: true };
  });

  app.post<{ Body: { ids?: string[]; notebookId?: string | null } }>(
    '/api/notes/batch-notebook',
    async (req) => {
      const updated = noteService.batchSetNotebook(req.body?.ids ?? [], req.body?.notebookId ?? null);
      return { updated };
    },
  );

  app.post<{ Body: { ids?: string[] } }>('/api/notes/batch-delete', async (req) => {
    const ids = req.body?.ids ?? [];
    let deleted = 0;
    for (const id of ids) {
      let note;
      try {
        note = noteService.get(id);
      } catch (err) {
        if (err instanceof NotFoundError) continue;
        throw err;
      }
      backups.save('note', note);
      noteService.remove(id);
      deleted += 1;
    }
    return { deleted };
  });

  // 导入解包：请求体为 ZIP 原始 Buffer（依赖 index.ts 注册的 content-type parser）
  app.post<{ Body: Buffer }>(
    '/api/notes/import/unpack',
    { bodyLimit: ASSET_BODY_LIMIT },
    async (req) => {
      if (!Buffer.isBuffer(req.body)) throw new ValidationError('sys:noteImportInvalid');
      return noteService.unpackImport(req.body);
    },
  );

  app.post<{ Body: { dependencies?: NoteTransferDependencies } }>(
    '/api/notes/import/conflicts',
    { bodyLimit: BODY_LIMIT },
    async (req) => ({
      conflicts: noteDependency.detectConflicts(req.body?.dependencies as NoteTransferDependencies),
    }),
  );

  app.post<{ Body: { dependencies?: NoteTransferDependencies; resolutions?: DependencyResolution[] } }>(
    '/api/notes/import/dependencies',
    { bodyLimit: BODY_LIMIT },
    async (req) =>
      noteDependency.apply(
        req.body?.dependencies as NoteTransferDependencies,
        req.body?.resolutions ?? [],
      ),
  );

  app.post<{ Body: NoteTransferPackage & { entityMap?: EntityMap } }>(
    '/api/notes/import/meta',
    { bodyLimit: BODY_LIMIT },
    async (req) => noteService.importMeta(req.body, req.body?.entityMap),
  );

  // ---------- 可执行笔记（静态段 runs 先于 :sessionId） ----------

  app.post<{ Params: { id: string }; Body: NoteExecStartInput }>(
    '/api/notes/:id/exec',
    async (req) => noteExec.start(req.params.id, req.body ?? {}),
  );

  // 静态段 `params` 必须先于 `/exec/:sessionId` 注册
  app.get<{ Params: { id: string }; Querystring: { unitIds?: string } }>(
    '/api/notes/:id/exec/params',
    async (req) => {
      const unitIds = (req.query.unitIds ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return noteExec.requiredParams(req.params.id, unitIds.length > 0 ? unitIds : undefined);
    },
  );

  // 静态段 `units` 必须先于 `/exec/:sessionId` 注册
  app.get<{ Params: { id: string } }>('/api/notes/:id/exec/units', async (req) => ({
    units: noteExec.listUnits(req.params.id),
  }));

  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>(
    '/api/notes/:id/exec/runs',
    async (req) => noteExec.listRuns(req.params.id, Number(req.query.limit ?? 20)),
  );

  app.get<{ Params: { id: string; runId: string } }>('/api/notes/:id/exec/runs/:runId', async (req) =>
    noteExec.getRun(req.params.id, req.params.runId),
  );

  app.get<{ Params: { id: string; sessionId: string } }>(
    '/api/notes/:id/exec/:sessionId',
    async (req) => noteExec.snapshot(req.params.id, req.params.sessionId),
  );

  app.post<{ Params: { id: string; sessionId: string } }>(
    '/api/notes/:id/exec/:sessionId/cancel',
    async (req) => noteExec.cancel(req.params.id, req.params.sessionId),
  );

  app.put<{ Params: { id: string }; Body: NoteExecConfigInput }>(
    '/api/notes/:id/exec/config',
    async (req) => noteService.setExecConfig(req.params.id, req.body ?? {}),
  );

  // ---------- 集合与单项 ----------

  app.get('/api/notes', async () => noteService.list());

  app.post<{ Body: NoteInput }>('/api/notes', async (req) => noteService.create(req.body));

  app.get<{ Params: { id: string } }>('/api/notes/:id', async (req) => noteService.get(req.params.id));

  app.put<{ Params: { id: string }; Body: Partial<NoteInput> }>(
    '/api/notes/:id',
    async (req) => noteService.update(req.params.id, req.body ?? {}),
  );

  app.delete<{ Params: { id: string } }>('/api/notes/:id', async (req, reply) => {
    const note = noteService.get(req.params.id);
    backups.save('note', note);
    noteService.remove(req.params.id);
    return reply.status(204).send();
  });

  // ---------- 资源上传 ----------

  app.post<{ Params: { id: string }; Body: NoteAssetInput }>(
    '/api/notes/:id/assets',
    { bodyLimit: ASSET_BODY_LIMIT },
    async (req) => {
      const noteId = req.params.id;
      // 先确认笔记存在（404），再落盘与登记
      noteService.get(noteId);
      const saved = noteAssetService.save(req.body);
      noteService.addAsset(noteId, saved);
      return saved;
    },
  );
}
