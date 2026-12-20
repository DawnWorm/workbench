import type { FastifyInstance } from 'fastify';
import type { PipelineStep } from '@workbench/shared';
import type { PipelineService, PipelineInput } from '../services/pipeline.service.js';
import type { PipelineRunService } from '../services/pipeline.run.service.js';
import type { PipelinePreviewService } from '../services/pipeline.preview.service.js';
import type { BackupService } from '../services/backup.service.js';
import { ValidationError } from '../errors.js';

/**
 * 流水线路由（A1-A15）。仅做参数转换与委托（对齐 registerToolRoutes）。
 * 注意：`step-kinds`、`preview` 与 `runs/*` 必须先于 `:id` 注册，避免被 `:id` 吞掉。
 */
export function registerPipelineRoutes(
  app: FastifyInstance,
  pipelineService: PipelineService,
  pipelineRunService: PipelineRunService,
  previewService: PipelinePreviewService,
  backups: BackupService,
): void {
  // A1 列表
  app.get('/api/pipelines', async () => pipelineService.list());

  // A2 可用步骤类型
  app.get('/api/pipelines/step-kinds', async () => pipelineService.stepKinds());

  // A15 预执行草稿（不落库、不产生执行记录，同步返回结果）
  app.post<{ Body: { steps?: PipelineStep[] } }>('/api/pipelines/preview', async (req) => {
    const steps = Array.isArray(req.body?.steps) ? req.body.steps.slice(0, 50) : [];
    if (steps.length === 0) throw new ValidationError('sys:pipelineNoSteps');
    return previewService.run(steps);
  });

  // A12 历史执行记录列表（静态 runs 段，先于 :id）
  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>(
    '/api/pipelines/:id/runs',
    async (req) => {
      const raw = req.query.limit ? Number(req.query.limit) : 50;
      const limit = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 50;
      return pipelineRunService.listRuns(req.params.id, limit);
    },
  );

  // A13 某次执行记录详情
  app.get<{ Params: { runId: string } }>('/api/pipelines/runs/:runId', async (req) => {
    return pipelineRunService.getRun(req.params.runId);
  });

  // A14 步骤日志
  app.get<{ Params: { runId: string; stepId: string } }>(
    '/api/pipelines/runs/:runId/steps/:stepId/logs',
    async (req) => pipelineRunService.getStepLogs(req.params.runId, req.params.stepId),
  );

  // A11 取消执行（客户端带 {} body，避免 Fastify 空 JSON 415）
  app.post<{ Params: { runId: string } }>(
    '/api/pipelines/runs/:runId/cancel',
    async (req) => pipelineRunService.cancel(req.params.runId),
  );

  // 执行期挂起输入（打开方式选择）：恢复等待中的动作
  app.post<{ Params: { runId: string }; Body: { scriptId?: string; choice?: string } }>(
    '/api/pipelines/runs/:runId/input',
    async (req) => {
      const scriptId = req.body?.scriptId?.trim();
      const choice = req.body?.choice?.trim();
      if (!scriptId || !choice) throw new ValidationError('sys:openWithInputRequired');
      return pipelineRunService.provideInput(req.params.runId, scriptId, choice);
    },
  );

  // 页面重连后补拉当前挂起请求
  app.get<{ Params: { runId: string } }>(
    '/api/pipelines/runs/:runId/pending-input',
    async (req) => pipelineRunService.getPendingInput(req.params.runId),
  );

  // A3 详情（带可用性标记）
  app.get<{ Params: { id: string } }>('/api/pipelines/:id', async (req) => {
    return pipelineService.getView(req.params.id);
  });

  // A4 创建
  app.post<{ Body: PipelineInput }>('/api/pipelines', async (req) => {
    return pipelineService.create(req.body);
  });

  // A5 更新
  app.put<{ Params: { id: string }; Body: Partial<PipelineInput> }>(
    '/api/pipelines/:id',
    async (req) => pipelineService.update(req.params.id, req.body),
  );

  // A6 删除
  app.delete<{ Params: { id: string } }>('/api/pipelines/:id', async (req, reply) => {
    const pipeline = pipelineService.get(req.params.id);
    backups.save('pipeline', pipeline);
    pipelineService.remove(req.params.id);
    return reply.status(204).send();
  });

  // A7 复制
  app.post<{ Params: { id: string }; Body?: { name?: string } }>(
    '/api/pipelines/:id/duplicate',
    async (req) => pipelineService.duplicate(req.params.id, req.body?.name),
  );

  // A8 内联脚本另存为工具
  app.post<{ Params: { id: string; scriptId: string } }>(
    '/api/pipelines/:id/scripts/:scriptId/save-as-tool',
    async (req) => pipelineService.saveScriptAsTool(req.params.id, req.params.scriptId),
  );

  // A9 执行前需填参数
  app.get<{ Params: { id: string } }>('/api/pipelines/:id/params', async (req) => {
    return pipelineService.requiredParams(req.params.id);
  });

  // A10 执行（异步，立即返回 runId）
  app.post<{ Params: { id: string }; Body?: { args?: Record<string, string> } }>(
    '/api/pipelines/:id/execute',
    async (req) => pipelineRunService.start(req.params.id, req.body?.args),
  );
}
