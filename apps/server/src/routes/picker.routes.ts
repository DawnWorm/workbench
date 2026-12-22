import type { FastifyInstance } from 'fastify';
import type { PlatformAdapter } from '../platform/adapter.js';
import type { OpenService } from '../services/open.service.js';
import { ValidationError } from '../errors.js';

/** 系统原生路径选择器路由 */
export function registerPickerRoutes(
  app: FastifyInstance,
  platform: PlatformAdapter,
  open: OpenService,
): void {
  app.post<{ Body: { kind?: string } }>('/api/picker/pick', async (req, reply) => {
    const kind = req.body?.kind;
    if (kind !== 'file' && kind !== 'folder') {
      throw new ValidationError('kind 必须是 file 或 folder');
    }
    const result = await platform.pickPath(kind);
    return reply.send(result);
  });

  // 配置期预检：列出可打开某文件的关联程序（用于「打开方式」选择；win 走缓存）
  app.post<{ Body: { path?: string } }>('/api/picker/open-with-options', async (req, reply) => {
    const path = req.body?.path?.trim();
    if (!path) throw new ValidationError('path 不能为空');
    const options = await open.listOpenWithOptions(path);
    return reply.send({ options });
  });

  // 「打开方式」选择：列出已安装应用（带平台化命令），供用户像系统弹窗一样选应用
  app.get('/api/picker/open-with-apps', async (_req, reply) => {
    const apps = await open.listAppOpenWithOptions();
    return reply.send({ apps });
  });
}
