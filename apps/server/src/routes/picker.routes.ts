import type { FastifyInstance } from 'fastify';
import type { PlatformAdapter } from '../platform/adapter.js';
import { ValidationError } from '../errors.js';

/** 系统原生路径选择器路由 */
export function registerPickerRoutes(app: FastifyInstance, platform: PlatformAdapter): void {
  app.post<{ Body: { kind?: string } }>('/api/picker/pick', async (req, reply) => {
    const kind = req.body?.kind;
    if (kind !== 'file' && kind !== 'folder') {
      throw new ValidationError('kind 必须是 file 或 folder');
    }
    const result = await platform.pickPath(kind);
    return reply.send(result);
  });
}
