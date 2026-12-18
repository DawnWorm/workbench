import Fastify from 'fastify';
import path from 'node:path';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { loadConfig } from './config.js';
import { AppError } from './errors.js';
import { Store } from './store/store.js';
import { ModuleService } from './services/module.service.js';
import { ToolService } from './services/tool.service.js';
import { ToolExecutor } from './services/tool.executor.js';
import { ToolExecutionGate } from './services/tool.gate.js';
import { ToolBatchService } from './services/tool.batch.js';
import { ToolRunRegistry } from './services/tool.run.registry.js';
import { SettingsService } from './services/settings.service.js';
import { PipelineService } from './services/pipeline.service.js';
import { PipelineRunService } from './services/pipeline.run.service.js';
import { PipelinePreviewService } from './services/pipeline.preview.service.js';
import { PipelineStepKindRegistry } from './pipeline/kinds/registry.js';
import { createScriptKindHandler } from './pipeline/kinds/script.kind.js';
import { PipelineScriptRunner } from './engine/pipeline.script.runner.js';
import { AgentService } from './services/agent.service.js';
import { AgentSessionHistoryService } from './services/agent-session.service.js';
import { AgentDetector } from './agents/detector.js';
import { AgentOptionsService } from './agents/options.js';
import { SessionManager } from './agents/session/session.manager.js';
import { ProcessManager } from './engine/process.manager.js';
import { LocalSearchProvider } from './search/search.service.js';
import { NoteFileService } from './services/note.file.service.js';
import { NoteAssetService } from './services/note.asset.service.js';
import { NotebookService } from './services/notebook.service.js';
import { NoteService } from './services/note.service.js';
import { NoteKernelService } from './services/note.kernel.service.js';
import { NoteExecService } from './services/note.exec.service.js';
import { createNoteExecOverride } from './services/note.exec.runtime.js';
import { createPlatformAdapter } from './platform/index.js';
import { registerModuleRoutes } from './routes/module.routes.js';
import { registerToolRoutes } from './routes/tool.routes.js';
import { registerNotebookRoutes } from './routes/notebook.routes.js';
import { registerNoteRoutes } from './routes/note.routes.js';
import { registerMiscRoutes } from './routes/misc.routes.js';
import { registerPipelineRoutes } from './routes/pipeline.routes.js';
import { registerPickerRoutes } from './routes/picker.routes.js';
import { registerAgentRoutes } from './routes/agent.routes.js';
import type {
  ModuleStatus,
  NoteExecEvent,
  PipelineRunProgress,
  ToolBatchProgress,
} from '@workbench/shared';

async function main(): Promise<void> {
  const config = loadConfig();

  const app = Fastify({
    logger: {
      level: config.logLevel,
      // 结构化 JSON 日志
      formatters: {
        level: (label) => ({ level: label }),
      },
    },
  });

  // CORS：显式来源
  await app.register(cors, {
    origin: config.corsOrigins,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  });

  await app.register(websocket);

  // 依赖组装（手动注入，无框架魔法）
  const store = new Store(config.dataDir);
  const platform = createPlatformAdapter();
  const moduleService = new ModuleService(store);
  const settingsService = new SettingsService(store);
  const toolService = new ToolService(store, settingsService);
  // 全局执行闸门：单点与批量共享同一并发上限
  const toolGate = new ToolExecutionGate(config.toolExecConcurrency);
  // 命令类工具运行记录：execute 返回 runId，前端轮询真实执行结果
  const toolRuns = new ToolRunRegistry();
  const toolExecutor = new ToolExecutor(
    platform,
    settingsService,
    path.join(config.dataDir, 'logs'),
    toolGate,
    toolRuns,
  );
  const toolBatch = new ToolBatchService(toolService, toolExecutor, {
    concurrency: config.toolExecConcurrency,
    queueMax: config.toolExecQueueMax,
    timeoutMs: config.toolExecBatchTimeoutMs,
  });
  const processManager = new ProcessManager(
    platform,
    path.join(config.dataDir, 'logs'),
    settingsService,
  );
  const searchProvider = new LocalSearchProvider();

  // 超级笔记：正文文件 + 图片资源 + 元数据（SQLite）
  const notesRoot = path.join(config.dataDir, 'notes');
  const noteFileService = new NoteFileService(notesRoot);
  const noteAssetService = new NoteAssetService(notesRoot);
  const notebookService = new NotebookService(store);
  const noteService = new NoteService(store, noteFileService, noteAssetService);

  // 流水线：步骤类型注册表 + 等待退出执行器 + 服务 + 异步编排（复用同一 toolGate）
  const pipelineLogRoot = path.join(config.dataDir, 'logs', 'pipeline-runs');
  const pipelineKinds = new PipelineStepKindRegistry();
  pipelineKinds.register(createScriptKindHandler());
  const pipelineScriptRunner = new PipelineScriptRunner(platform);
  const pipelineService = new PipelineService(store, toolService, pipelineKinds, settingsService, pipelineLogRoot);
  const pipelineRuns = new PipelineRunService({
    store,
    pipelines: pipelineService,
    tools: toolService,
    executor: toolExecutor,
    runner: pipelineScriptRunner,
    gate: toolGate,
    settings: settingsService,
    kinds: pipelineKinds,
    logRoot: pipelineLogRoot,
  });
  // 预执行：执行未保存的草稿，不落库、不产生执行记录（复用同一执行闸门）
  const pipelinePreview = new PipelinePreviewService({
    settings: settingsService,
    tools: toolService,
    executor: toolExecutor,
    runner: pipelineScriptRunner,
    gate: toolGate,
    kinds: pipelineKinds,
  });

  // 可执行笔记：共享内核 + 编排（复用工具/流水线执行链路）
  const noteKernel = new NoteKernelService({ limits: config.noteExec });
  const noteExec = new NoteExecService({
    store,
    notes: noteService,
    kernel: noteKernel,
    runner: pipelineScriptRunner,
    pipelines: pipelineService,
    pipelineRuns,
    tools: toolService,
    executor: toolExecutor,
    toolRuns,
    settings: settingsService,
    config: config.noteExec,
  });
  noteService.setExecDisposer((noteId) => noteExec.disposeNote(noteId));
  noteService.setLockResolver((language, interpreter) =>
    createNoteExecOverride(language, settingsService.get(), interpreter),
  );
  // 启动清理一次过期执行日志，之后每 24 小时一次
  noteExec.cleanupExpired();
  const execLogCleanup = setInterval(() => noteExec.cleanupExpired(), 24 * 60 * 60 * 1000);
  execLogCleanup.unref?.();

  // 智能体：探测 → 选项 → 会话
  const agentDetector = new AgentDetector();
  const agentOptions = new AgentOptionsService(agentDetector);
  const agentSessions = new SessionManager();
  const agentHistory = new AgentSessionHistoryService(store, config.dataDir);
  const agentService = new AgentService(store, agentDetector, agentOptions, agentSessions, agentHistory);

  // 全局错误处理：统一 JSON 错误结构，不泄露堆栈
  app.setErrorHandler((error, req, reply) => {
    if (error instanceof AppError) {
      reply.status(error.statusCode).send({
        code: error.code,
        message: error.message,
        details: error.details,
      });
      return;
    }
    // Fastify 校验错误
    if ((error as { validation?: unknown }).validation) {
      reply.status(400).send({
        code: 'VALIDATION_ERROR',
        message: 'sys:validationFailed',
        details: (error as { validation?: unknown }).validation,
      });
      return;
    }
    // Fastify 自带的客户端错误（如空 JSON body → 400）保留原始状态码
    const fastifyErr = error as { statusCode?: number; code?: string };
    if (fastifyErr.statusCode && fastifyErr.statusCode >= 400 && fastifyErr.statusCode < 500) {
      reply.status(fastifyErr.statusCode).send({
        code: fastifyErr.code ?? 'BAD_REQUEST',
        message: (error as Error).message,
      });
      return;
    }
    req.log.error({ err: error }, 'unhandled error');
    reply.status(500).send({ code: 'INTERNAL_ERROR', message: 'sys:internalError' });
  });

  // 路由
  registerModuleRoutes(app, moduleService, processManager);
  registerToolRoutes(app, toolService, toolExecutor, toolBatch, toolRuns);
  registerNotebookRoutes(app, notebookService);
  registerNoteRoutes(app, noteService, noteAssetService, notebookService, noteExec);
  registerPipelineRoutes(app, pipelineService, pipelineRuns, pipelinePreview);
  registerMiscRoutes(app, settingsService, searchProvider, moduleService, toolService, platform, pipelineService);
  registerPickerRoutes(app, platform);
  registerAgentRoutes(app, agentService, agentHistory, store);

  // WebSocket：状态推送
  app.register(async (wsApp) => {
    wsApp.get('/ws', { websocket: true }, (socket) => {
      socket.send(JSON.stringify({ type: 'hello', payload: { serverTime: Date.now() } }));

      // 连接建立时推送所有模块当前状态，确保新开页面/重连后绿点正确
      for (const mod of moduleService.list()) {
        socket.send(JSON.stringify({ type: 'status', payload: processManager.getStatus(mod.id) }));
      }

      const onStatus = (status: ModuleStatus) => {
        if (socket.readyState === socket.OPEN) {
          socket.send(JSON.stringify({ type: 'status', payload: status }));
        }
      };
      processManager.on('status', onStatus);

      // 批量执行进度：逐项推送，前端按 batchId 过滤
      const onBatch = (payload: ToolBatchProgress) => {
        if (socket.readyState === socket.OPEN) {
          socket.send(JSON.stringify({ type: 'tool.batch', payload }));
        }
      };
      toolBatch.on('progress', onBatch);

      // 流水线执行进度：状态/日志增量逐条推送
      const onPipeline = (payload: PipelineRunProgress) => {
        if (socket.readyState === socket.OPEN) {
          socket.send(JSON.stringify({ type: 'pipeline.run', payload }));
        }
      };
      pipelineRuns.on('progress', onPipeline);

      // 可执行笔记：单元/会话事件逐条推送，前端按 noteId + sessionId 过滤
      const onNoteExec = (payload: NoteExecEvent) => {
        if (socket.readyState === socket.OPEN) {
          socket.send(JSON.stringify({ type: 'note.exec', payload }));
        }
      };
      noteExec.on('progress', onNoteExec);

      socket.on('close', () => {
        processManager.off('status', onStatus);
        toolBatch.off('progress', onBatch);
        pipelineRuns.off('progress', onPipeline);
        noteExec.off('progress', onNoteExec);
      });
    });
  });

  // 优雅停机
  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'graceful shutdown');
    // 先终止所有智能体会话进程，避免留下僵尸
    agentSessions.cancelAll();
    // 回收笔记执行内核与定时清理
    clearInterval(execLogCleanup);
    noteKernel.disposeAll();
    await app.close();
    store.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: config.host, port: config.port });
  app.log.info({ host: config.host, port: config.port, platform: process.platform }, 'server started');

  // 启动后探测已配置健康检查的模块状态
  void processManager.probeAll(moduleService.list());
}

main().catch((err) => {
  // 快速失败：启动失败直接退出并打印
  console.error('[fatal] 启动失败:', err);
  process.exit(1);
});
