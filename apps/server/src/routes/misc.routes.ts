import type { FastifyInstance } from 'fastify';
import type { SettingsService } from '../services/settings.service.js';
import type { SearchProvider } from '../search/search.service.js';
import type { ModuleService } from '../services/module.service.js';
import type { ToolService } from '../services/tool.service.js';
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
): void {
  app.get('/api/settings', async () => settingsService.get());

  // 检测本机用户主目录：由平台适配器实现，业务层不感知 OS 差异
  app.post('/api/runtime/home', async () => ({ path: await currentAdapter.homeDir() }));

  app.put<{ Body: Partial<Settings> }>('/api/settings', async (req) => {
    return settingsService.save(req.body);
  });

  app.get<{ Querystring: { q: string; scope?: string } }>('/api/search', async (req) => {
    const { q, scope } = req.query;
    const modules = scope === 'tool' ? [] : moduleService.list();
    const tools = scope === 'module' ? [] : toolService.list();
    return searchProvider.search(q ?? '', modules, tools);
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
    if (kind !== 'module' && kind !== 'tool') {
      throw new Error('kind 必须是 module 或 tool');
    }

    // 1. 保存组内条目顺序
    if (order && typeof order === 'object') {
      if (kind === 'module') moduleService.reorder(order);
      else toolService.reorder(order);
    }

    // 2. 保存分类显示顺序（写入 settings）
    if (Array.isArray(categoryOrder)) {
      const current = settingsService.get();
      const key = kind === 'module' ? 'moduleCategoryOrder' : 'toolCategoryOrder';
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
