import { createReadStream, statSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import {
  NOTE_COLOR_KEYS,
  type NoteColorKey,
  type NoteExecConfigInput,
  type NoteExecStartInput,
  type NoteInput,
  type NoteReorderPayload,
  type NoteTransferPackage,
} from '@workbench/shared';
import type { NoteService } from '../services/note.service.js';
import type { NoteAssetService, NoteAssetInput } from '../services/note.asset.service.js';
import type { NoteExecService } from '../services/note.exec.service.js';
import type { NotebookService } from '../services/notebook.service.js';
import type { BackupService } from '../services/backup.service.js';
import { NotFoundError, ValidationError } from '../errors.js';

/** 上传 / 导入路由的请求体上限 */
const BODY_LIMIT = 20 * 1024 * 1024;

/** 按扩展名兜底推断 mime */
function mimeByExt(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'application/octet-stream';
}

function parseColor(raw: unknown): NoteColorKey | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (!NOTE_COLOR_KEYS.includes(raw as NoteColorKey)) {
    throw new ValidationError('sys:noteColorInvalid');
  }
  return raw as NoteColorKey;
}

/**
 * 笔记路由。静态段（search / export / assets / reorder / batch-* / import）
 * 必须先于 `/:id` 注册，避免被 `:id` 吞掉。
 */
export function registerNoteRoutes(
  app: FastifyInstance,
  noteService: NoteService,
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

  // 静态图片读取（三级 mime 兜底 + nosniff）
  app.get<{ Params: { filename: string } }>('/api/notes/assets/:filename', async (req, reply) => {
    const abs = noteAssetService.resolve(req.params.filename);
    if (!abs) return reply.status(404).send();
    const mime = noteService.assetMime(req.params.filename) ?? mimeByExt(req.params.filename);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Content-Length', statSync(abs).size);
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

  app.post<{ Body: NoteTransferPackage }>(
    '/api/notes/import/meta',
    { bodyLimit: BODY_LIMIT },
    async (req) => noteService.importMeta(req.body),
  );

  // ---------- 可执行笔记（静态段 runs 先于 :sessionId） ----------

  app.post<{ Params: { id: string }; Body: NoteExecStartInput }>(
    '/api/notes/:id/exec',
    async (req) => noteExec.start(req.params.id, req.body ?? {}),
  );

  // 静态段 `params` 必须先于 `/exec/:sessionId` 注册
  app.get<{ Params: { id: string } }>('/api/notes/:id/exec/params', async (req) =>
    noteExec.requiredParams(req.params.id),
  );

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
    { bodyLimit: BODY_LIMIT },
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
