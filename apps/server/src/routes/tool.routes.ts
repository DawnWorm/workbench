import type { FastifyInstance } from 'fastify';
import type { ToolService } from '../services/tool.service.js';
import type { ToolExecutor } from '../services/tool.executor.js';
import type { ToolInput } from '../services/tool.service.js';

/** 工具路由 */
export function registerToolRoutes(
  app: FastifyInstance,
  toolService: ToolService,
  toolExecutor: ToolExecutor,
): void {
  app.get('/api/tools', async () => toolService.list());

  app.get<{ Params: { id: string } }>('/api/tools/:id', async (req) => {
    return toolService.get(req.params.id);
  });

  app.post<{ Body: ToolInput }>('/api/tools', async (req) => {
    return toolService.create(req.body);
  });

  app.put<{ Params: { id: string }; Body: Partial<ToolInput> }>('/api/tools/:id', async (req) => {
    return toolService.update(req.params.id, req.body);
  });

  app.delete<{ Params: { id: string } }>('/api/tools/:id', async (req, reply) => {
    await toolService.remove(req.params.id);
    return reply.status(204).send();
  });

  // 点击执行
  app.post<{ Params: { id: string } }>('/api/tools/:id/execute', async (req) => {
    const tool = toolService.get(req.params.id);
    return toolExecutor.execute(tool);
  });

  // 设置打开方式（文件无默认打开方式时）
  app.post<{ Params: { id: string }; Body: { openWith: string } }>(
    '/api/tools/:id/open-with',
    async (req) => {
      const tool = toolService.get(req.params.id);
      if (tool.type !== 'file' || !tool.file) {
        throw new Error('仅文件工具支持设置打开方式');
      }
      const updated = await toolService.update(tool.id, {
        file: { ...tool.file, openWith: req.body.openWith },
      });
      return updated;
    },
  );

  // 系统应用图标
  app.get<{ Params: { id: string } }>('/api/tools/:id/icon', async (req) => {
    const tool = toolService.get(req.params.id);
    if (tool.type !== 'app' || !tool.app) return { icon: undefined };
    const icon = await toolExecutor.resolveAppIcon(tool.app.appId);
    return { icon };
  });

  // 工具运行状态（app 类型检测进程；其它类型视为「无运行态」）
  app.get<{ Params: { id: string } }>('/api/tools/:id/running', async (req) => {
    const tool = toolService.get(req.params.id);
    if (tool.type !== 'app' || !tool.app) return { running: false, checkable: false };
    const running = await toolExecutor.isAppRunning(tool.app.appId);
    return { running, checkable: true };
  });

  // 批量查询运行状态（供前端列表轮询，减少请求数）
  app.get('/api/tools-running', async () => {
    const tools = toolService.list().filter((t) => t.type === 'app' && t.app);
    const entries = await Promise.all(
      tools.map(async (t) => [t.id, await toolExecutor.isAppRunning(t.app!.appId)] as const),
    );
    return { statuses: Object.fromEntries(entries) };
  });
}
