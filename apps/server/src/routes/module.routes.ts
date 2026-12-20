import type { FastifyInstance } from 'fastify';
import type { ModuleService } from '../services/module.service.js';
import type { ProcessManager } from '../engine/process.manager.js';
import type { ModuleInput } from '../services/module.service.js';
import type { BackupService } from '../services/backup.service.js';

/** 模块路由：控制器只解析请求、调用服务、格式化响应 */
export function registerModuleRoutes(
  app: FastifyInstance,
  moduleService: ModuleService,
  processManager: ProcessManager,
  backups: BackupService,
): void {
  app.get('/api/modules', async () => moduleService.list());

  app.get<{ Params: { id: string } }>('/api/modules/:id', async (req) => {
    return moduleService.get(req.params.id);
  });

  app.post<{ Body: ModuleInput }>('/api/modules', async (req) => {
    return moduleService.create(req.body);
  });

  app.put<{ Params: { id: string }; Body: Partial<ModuleInput> }>(
    '/api/modules/:id',
    async (req) => {
      return moduleService.update(req.params.id, req.body);
    },
  );

  app.delete<{ Params: { id: string } }>('/api/modules/:id', async (req, reply) => {
    const mod = moduleService.get(req.params.id);
    backups.save('module', mod);
    await moduleService.remove(req.params.id);
    return reply.status(204).send();
  });

  // 运行控制
  app.post<{ Params: { id: string } }>('/api/modules/:id/start', async (req) => {
    const mod = moduleService.get(req.params.id);
    const status = await processManager.start(mod);
    return { status, openUrl: mod.openUrl };
  });

  app.post<{ Params: { id: string } }>('/api/modules/:id/stop', async (req) => {
    const mod = moduleService.get(req.params.id);
    const status = await processManager.stop(mod);
    return { status };
  });

  app.get<{ Params: { id: string } }>('/api/modules/:id/status', async (req) => {
    return processManager.getStatus(req.params.id);
  });
}
