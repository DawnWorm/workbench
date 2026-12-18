import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import type { SettingsService } from '../services/settings.service.js';
import type { SearchProvider } from '../search/search.service.js';
import type { ModuleService } from '../services/module.service.js';
import type { ToolService } from '../services/tool.service.js';
import type { PipelineService } from '../services/pipeline.service.js';
import type { PlatformAdapter } from '../platform/adapter.js';
import type { Settings } from '@workbench/shared';
import type { ReorderPayload } from '@workbench/shared';

export function registerMiscRoutes(
  app: FastifyInstance,
  settingsService: SettingsService,
  searchProvider: SearchProvider,
  moduleService: ModuleService,
  toolService: ToolService,
  currentAdapter: PlatformAdapter,
  pipelineService: PipelineService,
): void {
  app.get('/api/settings', async () => settingsService.get());

  // 检测本机用户主目录：由平台适配器实现，业务层不感知 OS 差异
  app.post('/api/runtime/home', async () => ({ path: await currentAdapter.homeDir() }));

  // 导出 PDF 用的中文字体：优先返回本机可用的单字重 TTF（离线可用，避免外网依赖）
  app.get('/api/fonts/cjk', async (_req, reply) => {
    const candidates = [
      'C:\\Windows\\Fonts\\simhei.ttf',
      'C:\\Windows\\Fonts\\simkai.ttf',
      'C:\\Windows\\Fonts\\Deng.ttf',
      '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttf',
      '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttf',
      '/Library/Fonts/Arial Unicode.ttf',
    ];
    for (const file of candidates) {
      try {
        if (!fs.existsSync(file)) continue;
        const buf = await fs.promises.readFile(file);
        return reply
          .header('Content-Type', 'font/ttf')
          .header('Cache-Control', 'public, max-age=86400')
          .send(buf);
      } catch {
        // 单个候选失败不影响继续尝试
      }
    }
    reply.status(404).send({ code: 'NOT_FOUND', message: 'sys:pdfFontUnavailable' });
  });

  app.put<{ Body: Partial<Settings> }>('/api/settings', async (req) => {
    return settingsService.save(req.body);
  });

  app.get<{ Querystring: { q: string; scope?: string } }>('/api/search', async (req) => {
    const { q, scope } = req.query;
    // scope=pipeline 仅流水线；module / tool 保持原义；all / 未传 = 三者全量
    const modules = scope === 'tool' || scope === 'pipeline' ? [] : moduleService.list();
    const tools = scope === 'module' || scope === 'pipeline' ? [] : toolService.list();
    const pipelines = scope === 'module' || scope === 'tool' ? [] : pipelineService.list();
    return searchProvider.search(q ?? '', modules, tools, pipelines);
  });

  // 列出系统已安装应用（供「选择应用」使用），结果缓存 5 分钟
  let appsCache: { at: number; data: { appId: string; name: string; detail?: string }[] } | null = null;
  app.get<{ Querystring: { refresh?: string } }>('/api/apps', async (req) => {
    const force = req.query.refresh === '1';
    const now = Date.now();
    if (!force && appsCache && now - appsCache.at < 5 * 60 * 1000) {
      return { apps: appsCache.data, cached: true };
    }
    const apps = await currentAdapter.listInstalledApps();
    appsCache = { at: now, data: apps };
    return { apps, cached: false };
  });

  // 拖拽排序持久化：一次提交「分组顺序 + 组内条目顺序」
  app.post<{ Body: ReorderPayload }>('/api/reorder', async (req) => {
    const { kind, categoryOrder, order } = req.body ?? {};
    if (kind !== 'module' && kind !== 'tool' && kind !== 'pipeline') {
      throw new Error('kind 必须是 module / tool / pipeline');
    }

    // 1. 保存组内条目顺序
    if (order && typeof order === 'object') {
      if (kind === 'module') moduleService.reorder(order);
      else if (kind === 'tool') toolService.reorder(order);
      else pipelineService.reorder(order);
    }

    // 2. 保存分类显示顺序（写入 settings）
    if (Array.isArray(categoryOrder)) {
      const current = settingsService.get();
      const key =
        kind === 'module'
          ? 'moduleCategoryOrder'
          : kind === 'tool'
            ? 'toolCategoryOrder'
            : 'pipelineCategoryOrder';
      settingsService.save({ ...current, [key]: categoryOrder });
    }

    return { ok: true };
  });

  app.get('/health', async () => ({ ok: true }));
  app.get('/ready', async () => ({ ready: true }));

  // 探测某个 URL 是否已可访问（用于启动后等待 openUrl 就绪再打开 tab）
  // 安全：仅允许本机地址，避免被用作 SSRF 跳板
  app.post<{ Body: { url?: string } }>('/api/probe', async (req) => {
    const raw = req.body?.url;
    if (!raw) return { ok: false, reason: '缺少 url' };
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      return { ok: false, reason: 'URL 无效' };
    }
    if (!['http:', 'https:'].includes(u.protocol)) return { ok: false, reason: '仅支持 http/https' };
    const host = u.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
      return { ok: false, reason: '仅允许探测本机地址' };
    }
    try {
      const res = await fetch(u.toString(), {
        method: 'GET',
        signal: AbortSignal.timeout(3000),
      });
      return { ok: res.ok, status: res.status };
    } catch {
      return { ok: false, reason: '不可达' };
    }
  });
}
