import { createReadStream } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { ExternalFileWriteInput } from '@workbench/shared';
import type { ExternalMdService } from '../services/external-md.service.js';

/**
 * 外部 md 工作区路由：就地读写用户磁盘上的 md 文件夹，永不写入工作台数据库。
 *
 * 静态段 `recent` 先于 `/:sid/*` 注册，避免被参数段吞掉。
 */
export function registerExternalNoteRoutes(
  app: FastifyInstance,
  service: ExternalMdService,
): void {
  // ---------- 静态段（先于 :sid） ----------

  // 最近文件夹（仅 path / openedAt）
  app.get('/api/external-notes/recent', async () => ({ folders: service.recentFolders() }));

  // 打开外部文件夹 → 建立会话
  app.post<{ Body: { path?: string } }>('/api/external-notes/open', async (req) =>
    service.open(req.body?.path),
  );

  // ---------- 会话级 ----------

  // 刷新清单
  app.get<{ Params: { sid: string } }>('/api/external-notes/:sid/files', async (req) =>
    service.listFiles(req.params.sid),
  );

  // 读取正文
  app.get<{ Params: { sid: string }; Querystring: { path?: string } }>(
    '/api/external-notes/:sid/file',
    async (req) => service.readFile(req.params.sid, req.query.path),
  );

  // 就地写回
  app.put<{ Params: { sid: string }; Body: ExternalFileWriteInput }>(
    '/api/external-notes/:sid/file',
    async (req) => service.writeFile(req.params.sid, req.body),
  );

  // 关闭会话
  app.post<{ Params: { sid: string } }>('/api/external-notes/:sid/close', async (req) => {
    service.close(req.params.sid);
    return { ok: true };
  });

  // 只读资源（图片按 mime、附件流式）
  app.get<{ Params: { sid: string }; Querystring: { path?: string } }>(
    '/api/external-notes/:sid/resource',
    async (req, reply) => {
      const resource = service.readResource(req.params.sid, req.query.path);
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Content-Length', resource.size);
      return reply.type(resource.mime).send(createReadStream(resource.abs));
    },
  );
}
