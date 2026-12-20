import type { FastifyInstance } from 'fastify';
import type { RuntimeKind, ToolBatchItem } from '@workbench/shared';
import type { ToolService } from '../services/tool.service.js';
import type { ToolExecutor } from '../services/tool.executor.js';
import type { ToolBatchService } from '../services/tool.batch.js';
import type { ToolRunRegistry } from '../services/tool.run.registry.js';
import type { RuntimeSyncSelections, ToolInput } from '../services/tool.service.js';
import type { BackupService } from '../services/backup.service.js';
import { AppError } from '../errors.js';
import { detectInterpreter, listInterpreters, clearWhichCache, clearDetectCache } from '../services/runtime.detector.js';
import { inspectParams } from '../services/param.inspector.js';
import { probeHelp } from '../services/param.help.js';

/** 工具路由 */
export function registerToolRoutes(
  app: FastifyInstance,
  toolService: ToolService,
  toolExecutor: ToolExecutor,
  toolBatch: ToolBatchService,
  toolRuns: ToolRunRegistry,
  backups: BackupService,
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
    const tool = toolService.get(req.params.id);
    backups.save('tool', tool);
    await toolService.remove(req.params.id);
    return reply.status(204).send();
  });

  // 点击执行（body 携带用户输入的参数值，服务端二次校验）
  app.post<{
    Params: { id: string };
    Body?: { args?: Record<string, unknown> };
  }>('/api/tools/:id/execute', async (req) => {
    const tool = toolService.get(req.params.id);
    return toolExecutor.execute(tool, { args: req.body?.args });
  });

  // 命令类工具的真实执行状态（execute 返回 runId 后轮询）
  app.get<{ Params: { runId: string } }>('/api/tools/runs/:runId', async (req) => {
    const run = toolRuns.get(req.params.runId);
    if (!run) throw new AppError('RUN_NOT_FOUND', 'sys:notFound', 404);
    return run;
  });

  // 某工具的历史执行记录（预览页「执行记录」明细）
  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>(
    '/api/tools/:id/runs',
    async (req) => {
      const limit = Number(req.query.limit ?? 20);
      return toolRuns.listByTool(req.params.id, Number.isFinite(limit) && limit > 0 ? limit : 20);
    },
  );

  // 某次运行的完整输出日志（执行记录明细中查看）
  app.get<{ Params: { runId: string } }>('/api/tools/runs/:runId/log', async (req) => {
    return toolRuns.readOutput(req.params.runId);
  });

  // 批量执行：入队后按全局并发上限执行，进度经 /ws 推送
  app.post<{ Body: { items?: ToolBatchItem[] } }>('/api/tools/batch-execute', async (req) => {
    const items = req.body?.items;
    if (!Array.isArray(items) || items.length === 0) {
      throw new AppError('EMPTY_BATCH', 'sys:emptyBatch', 400);
    }
    return toolBatch.start(items);
  });

  // 取消批次：仅取消尚未开始的项，已启动进程不杀
  app.post<{ Params: { batchId: string } }>(
    '/api/tools/batch-execute/:batchId/cancel',
    async (req) => {
      return { cancelled: toolBatch.cancel(req.params.batchId) };
    },
  );

  // 运行时预览：当前生效值 vs 按系统默认重新解析的值
  app.post<{ Params: { id: string } }>('/api/tools/:id/runtime/preview', async (req) => {
    return toolService.runtimePreview(req.params.id);
  });

  // 逐项差异（供同步弹窗）
  app.post<{ Params: { id: string } }>('/api/tools/:id/runtime/diff', async (req) => {
    return { items: await toolService.runtimeDiff(req.params.id) };
  });

  // 应用所选差异，保持锁定
  app.post<{
    Params: { id: string };
    Body: { selections: RuntimeSyncSelections };
  }>('/api/tools/:id/runtime/sync', async (req) => {
    return toolService.runtimeSync(req.params.id, req.body?.selections ?? {});
  });

  // 只读识别脚本参数声明，绝不执行脚本。限定脚本扩展名，避免被当作任意文件读取器。
  app.post<{ Body: { path?: string } }>('/api/tools/inspect-params', async (req) => {
    const p = req.body?.path?.trim();
    if (!p) return { params: [], source: 'none' as const };
    const ext = p.split('.').pop()?.toLowerCase() ?? '';
    if (!['sh', 'bash', 'zsh', 'bat', 'cmd', 'ps1', 'py', 'js', 'mjs', 'cjs', 'ts', 'java'].includes(ext)) {
      return { params: [], source: 'none' as const };
    }
    return inspectParams(p);
  });

  // 本机可用的多个环境（供工具步骤选择某个版本；默认项保持自动探测）
  app.post<{ Body: { kind?: RuntimeKind } }>('/api/runtime/candidates', async (req) => {
    const kind = req.body?.kind;
    if (!kind || !['python', 'node', 'java'].includes(kind)) return { candidates: [] };
    return { candidates: await listInterpreters(kind) };
  });

  // 显式触发的 --help 沙箱探测（3s 超时 + 临时目录 + 最小环境）
  app.post<{
    Body: {
      kind?: RuntimeKind;
      interpreter?: string;
      entry?: string;
      entryKind?: string;
    };
  }>('/api/runtime/help-probe', async (req) => {
    const { kind = 'shell', interpreter, entry, entryKind } = req.body ?? {};
    if (!interpreter || !entry) return { output: '', params: [] };
    return probeHelp({ kind, interpreter, entry, entryKind });
  });

  // 探测解释器（设置页与工具表单共用）
  app.post<{
    Body: { kind: RuntimeKind; preferred?: string; scriptPath?: string; desiredVersion?: string };
  }>('/api/runtime/detect', async (req) => {
    const { kind, preferred, scriptPath, desiredVersion } = req.body ?? {};
    if (!['shell', 'python', 'node', 'java'].includes(kind)) {
      return { detected: undefined };
    }
    // 该接口同时是「重新探测」入口：探测前清空缓存，确保识别新安装/切换的运行时
    clearWhichCache();
    clearDetectCache();
    return { detected: await detectInterpreter(kind, { preferred, scriptPath, desiredVersion }) };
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

  // 工具运行状态（仅 app 类型可检测进程；其它类型无运行态）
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
