import type { FastifyInstance } from 'fastify';
import type { NotebookInput } from '@workbench/shared';
import type { NotebookService } from '../services/notebook.service.js';

/** 笔记本路由：5 个端点；`/reorder` 必须先于 `/:id` 注册 */
export function registerNotebookRoutes(app: FastifyInstance, notebookService: NotebookService): void {
  app.get('/api/notebooks', async () => notebookService.list());

  app.post<{ Body: NotebookInput }>('/api/notebooks', async (req) => notebookService.create(req.body));

  // 静态段先于 :id
  app.post<{ Body: { order?: Record<string, number> } }>(
    '/api/notebooks/reorder',
    async (req) => {
      notebookService.reorder(req.body?.order ?? {});
      return { ok: true };
    },
  );

  app.put<{ Params: { id: string }; Body: Partial<NotebookInput> }>(
    '/api/notebooks/:id',
    async (req) => notebookService.update(req.params.id, req.body ?? {}),
  );

  app.delete<{ Params: { id: string } }>('/api/notebooks/:id', async (req, reply) => {
    notebookService.remove(req.params.id);
    return reply.status(204).send();
  });
}
