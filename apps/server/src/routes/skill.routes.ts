import type { FastifyInstance } from 'fastify';
import type { AgentId, SkillSyncScope } from '@workbench/shared';
import type { SkillSyncService } from '../services/skill-sync.service.js';

/** 技能同步路由 */
export function registerSkillRoutes(app: FastifyInstance, skillSync: SkillSyncService): void {
  // 列出当前智能体已同步的技能（供智能体页 / 菜单调用）
  app.get<{ Params: { id: string }; Querystring: { scope?: string; projectRoot?: string } }>(
    '/api/agents/:id/skills',
    async (req) => {
      const scope = req.query.scope;
      const allowed = scope === 'project' || scope === 'user' || scope === 'both' ? scope : 'both';
      return {
        skills: skillSync.listSkills(req.params.id as AgentId, {
          scope: allowed,
          projectRoot: req.query.projectRoot,
        }),
      };
    },
  );

  // 同步技能到目标 CLI 技能目录（幂等；冲突不覆盖，覆盖需显式 overwrite）
  app.post<{
    Body: {
      agentId?: AgentId;
      scope?: SkillSyncScope;
      projectRoot?: string;
      overwrite?: string[];
      saveAs?: Record<string, string>;
    };
  }>('/api/skills/sync', async (req) => {
    const body = req.body ?? {};
    return skillSync.sync({
      agentId: body.agentId as AgentId,
      scope: body.scope ?? 'project',
      projectRoot: body.projectRoot,
      overwrite: Array.isArray(body.overwrite) ? body.overwrite : undefined,
      saveAs: body.saveAs,
    });
  });
}
