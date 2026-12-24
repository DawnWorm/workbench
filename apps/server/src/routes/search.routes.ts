import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  contentAvailable,
  hasQuotedPhrase,
  parseSearchQuery,
  SEARCH_TYPE_GROUPS,
  type IndexStatus,
  type SearchSettings,
  type SearchTypeGroup,
} from '@workbench/shared';
import type { SettingsService } from '../services/settings.service.js';
import type { WorkbenchSearchService } from '../search/workbench.service.js';
import type { SearchOrchestrator, ContentProviderLike } from '../search/orchestrator.js';
import { normalizeExts, normalizeSearchLimit } from '../search/orchestrator.js';
import type { AppProvider } from '../search/app.provider.js';
import type { SearchLogger } from '../search/logger.js';
import type { IndexManager } from '../search/index/manager.js';
import type { CapabilitiesService } from '../search/capabilities.service.js';
import type { PlatformAdapter } from '../platform/adapter.js';
import type { OpenService } from '../services/open.service.js';
import { deriveIndexStatus } from '../search/index-status.js';
import { isWithin, resolveAllowedPath } from '../search/paths.js';
import { ValidationError } from '../errors.js';

const execFileP = promisify(execFile);

function asArray(value: string | string[] | undefined): string[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

/** 内容检索门禁原因（§9.1）：请求了内容但当前不可用时回给前端展示 */
function contentGateReason(search: SearchSettings | undefined, status: IndexStatus): string {
  if (!search?.contentEnabled) return '本机内容检索已关闭，当前仅按文件名检索';
  if (status.state === 'unconfigured') return '未配置检索范围，当前仅按文件名检索';
  if (status.state === 'not_built' || status.state === 'building') {
    return '内容索引尚未建立，当前仅显示文件名命中';
  }
  if (status.state === 'rebuilding' || status.state === 'paused') {
    return '索引重建中，当前仅显示文件名命中';
  }
  if (status.state === 'failed') return '索引异常，当前仅显示文件名命中';
  return '内容检索当前不可用，仅按文件名检索';
}

/** 路径校验 + path 阶段耗时记录（打开/显示/打开方式共用） */
async function resolveWithTiming(open: OpenService, input: string, dirs: string[]): Promise<string> {
  const started = Date.now();
  try {
    const target = await resolveAllowedPath(input, dirs);
    open.emit({ phase: 'path', ms: Date.now() - started, result: 'ok' });
    return target;
  } catch (err) {
    open.emit({ phase: 'path', ms: Date.now() - started, result: 'rejected' });
    throw err;
  }
}

/** 高级选项收窄校验：目录必须是默认目录或其子目录；类型必须是已启用类型 */
export function resolveScope(
  settings: ReturnType<SettingsService['get']>,
  rawDirs: string[],
  rawTypes: string[],
): { dirs: string[]; types: SearchTypeGroup[] } {
  const defaults = settings.search?.defaultDirs ?? [];
  const enabledTypes = settings.search?.index.typeGroups ?? [];
  const dirs =
    rawDirs.length > 0
      ? rawDirs.map((dir) => {
          if (!path.isAbsolute(dir)) throw new ValidationError(`目录必须是绝对路径: ${dir}`);
          let real: string;
          try {
            real = fs.realpathSync(dir);
          } catch {
            throw new ValidationError(`目录不存在: ${dir}`);
          }
          const allowed = defaults.some((base) => {
            try {
              return isWithin(real, fs.realpathSync(base));
            } catch {
              return false;
            }
          });
          if (!allowed) throw new ValidationError(`目录不在检索范围内: ${dir}`);
          return real;
        })
      : defaults;

  const types: SearchTypeGroup[] = [];
  for (const raw of rawTypes) {
    if (!(SEARCH_TYPE_GROUPS as readonly string[]).includes(raw)) {
      throw new ValidationError(`未知的文件类型: ${raw}`);
    }
    if (!enabledTypes.includes(raw as SearchTypeGroup)) {
      throw new ValidationError(`文件类型未启用: ${raw}`);
    }
    types.push(raw as SearchTypeGroup);
  }
  // 未显式传类型 = 不按类型筛选：这样未归类的扩展名（.doc/.xls/.zip 等）也能按文件名命中，
  // 而不是因为不属于任何类型组被静默丢弃（用户勾选「全部类型」时应当看到所有匹配文件）
  return { dirs, types };
}

export function registerSearchRoutes(
  app: FastifyInstance,
  deps: {
    settings: SettingsService;
    workbench: WorkbenchSearchService;
    orchestrator: SearchOrchestrator;
    apps: AppProvider;
    platform: PlatformAdapter;
    logger: SearchLogger;
    /** 索引生命周期（S6）；未提供时状态回落到设置派生 */
    indexManager?: IndexManager;
    /** 内容 Provider 与门禁（S7 接入；未接入时强制仅文件名） */
    content?: ContentProviderLike;
    /** 平台能力检测（S10） */
    capabilities?: CapabilitiesService;
    /** 打开服务（缓存候选 / 免全量枚举 / 启动即返回） */
    open: OpenService;
  },
): void {
  const statusOf = () => (deps.indexManager ? deps.indexManager.getStatus() : deriveIndexStatus(deps.settings.get()));

  // 平台能力检测（§10.5）：30s 缓存，`?force=1` 强制重探
  app.get<{ Querystring: { force?: string } }>('/api/search/capabilities', async (req, reply) => {
    if (!deps.capabilities) throw new ValidationError('能力检测未启用');
    return reply.send(await deps.capabilities.get(req.query.force === '1'));
  });

  app.get('/api/search/index/status', async (_req, reply) => {
    return reply.send(statusOf());
  });

  // 索引建立 / 重建（§9.2）：预扫描 → 确认后建立
  app.post('/api/search/index/prescan', async (_req, reply) => {
    if (!deps.indexManager) throw new ValidationError('索引服务未启用');
    return reply.send(await deps.indexManager.prescan());
  });

  app.post('/api/search/index/build', async (_req, reply) => {
    if (!deps.indexManager) throw new ValidationError('索引服务未启用');
    return reply.send(await deps.indexManager.startBuild());
  });

  app.post('/api/search/index/pause', async (_req, reply) => {
    if (!deps.indexManager) throw new ValidationError('索引服务未启用');
    return reply.send(deps.indexManager.pause());
  });

  app.post('/api/search/index/resume', async (_req, reply) => {
    if (!deps.indexManager) throw new ValidationError('索引服务未启用');
    return reply.send(await deps.indexManager.resume());
  });

  app.post('/api/search/index/cancel', async (_req, reply) => {
    if (!deps.indexManager) throw new ValidationError('索引服务未启用');
    return reply.send(await deps.indexManager.cancel());
  });

  app.post('/api/search/index/clear', async (_req, reply) => {
    if (!deps.indexManager) throw new ValidationError('索引服务未启用');
    return reply.send(await deps.indexManager.clear());
  });

  // 增量更新（§9.3）：只返回增量结果，OCR 改为后台启动，不再等待排空（D16）
  app.post('/api/search/index/refresh', async (_req, reply) => {
    if (!deps.indexManager) throw new ValidationError('索引服务未启用');
    const result = await deps.indexManager.refresh();
    deps.indexManager.startOcrDrain();
    return reply.send(result);
  });

  // 手动触发 OCR 后台排空（D16）：立即返回 { started, running, pending }
  app.post('/api/search/index/ocr', async (_req, reply) => {
    if (!deps.indexManager) throw new ValidationError('索引服务未启用');
    return reply.send(deps.indexManager.startOcrDrain());
  });

  // 取消 OCR 排空（D19）：当前批次结束后停止，已处理结果保留
  app.post('/api/search/index/ocr/cancel', async (_req, reply) => {
    if (!deps.indexManager) throw new ValidationError('索引服务未启用');
    return reply.send(deps.indexManager.cancelOcr());
  });

  // 高级选项的目录树：只允许在默认检索目录范围内逐层展开（§4.2）
  app.get<{ Querystring: { path?: string } }>('/api/search/dirs', async (req, reply) => {
    const defaults = deps.settings.get().search?.defaultDirs ?? [];
    if (!req.query.path) return reply.send({ dirs: defaults });
    const base = await resolveAllowedPath(req.query.path, defaults);
    const stat = await fs.promises.stat(base);
    if (!stat.isDirectory()) throw new ValidationError('不是文件夹');
    const entries = await fs.promises.readdir(base, { withFileTypes: true });
    const dirs = entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => path.join(base, e.name))
      .sort((a, b) => a.localeCompare(b))
      .slice(0, 200);
    return reply.send({ dirs });
  });

  app.get<{ Querystring: { q?: string; entities?: string } }>('/api/search/workbench', async (req, reply) => {
    const entities = (req.query.entities ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return reply.send({ hits: deps.workbench.search(req.query.q ?? '', entities) });
  });

  app.get<{
    Querystring: {
      q?: string;
      dirs?: string | string[];
      types?: string | string[];
      /** 文件后缀收窄（可重复传参，值可含点或逗号分隔） */
      exts?: string | string[];
      mode?: string;
      /** fast=1：只返回原生索引 / 应用等快结果，不等遍历兜底（前端两段式渲染的第一段） */
      fast?: string;
      /** 结果上限（默认 30，上限 300）：前端「加载更多」按页放大 */
      limit?: string;
    };
  }>('/api/search/local', async (req, reply) => {
    const q = req.query.q ?? '';
    const terms = parseSearchQuery(q);
    const settings = deps.settings.get();
    if (terms.length === 0) {
      return reply.send({
        apps: [],
        files: [],
        content: { enabled: false },
        name: {},
        limit: normalizeSearchLimit(req.query.limit),
        hasMore: false,
      });
    }
    const { dirs, types } = resolveScope(settings, asArray(req.query.dirs), asArray(req.query.types));
    const exts = normalizeExts(asArray(req.query.exts));
    const limit = normalizeSearchLimit(req.query.limit);
    const rawMode = req.query.mode ?? 'name';
    const contentOnly = rawMode === 'content';
    const requestedContent = rawMode === 'name+content' || contentOnly;
    const status = statusOf();
    // 门禁与服务端共用同一判定：开关开 + 有可服务索引
    const available = Boolean(deps.content) && contentAvailable(settings.search?.contentEnabled ?? false, status);
    const contentEnabled = requestedContent && available;

    const controller = new AbortController();
    // 遍历兜底允许较长时间完成（大范围目录首次扫描）；与 orchestrator 的 30s 预算匹配
    const timer = setTimeout(() => controller.abort(), 35_000);
    try {
      const result = await deps.orchestrator.search({
        terms,
        dirs,
        types,
        exts,
        mode: contentEnabled ? (contentOnly ? 'content' : 'name+content') : 'name',
        fast: req.query.fast === '1',
        limit,
        signal: controller.signal,
      });
      if (requestedContent && !contentEnabled) {
        result.content = { enabled: false, reason: contentGateReason(settings.search, status) };
      }
      // 登记已下发的应用：后续「打开应用」直接校验该集合，免全量枚举
      deps.open.noteDeliveredApps(result.apps);
      const filesName = result.files.filter((f) => f.matchedBy === 'name').length;
      const filesContent = result.files.filter((f) => f.matchedBy === 'content').length;
      const ocr = result.files.filter((f) => f.matchedBy === 'ocr').length;
      deps.logger.log({
        q,
        quoted: hasQuotedPhrase(q),
        advanced:
          asArray(req.query.dirs).length > 0 ||
          asArray(req.query.types).length > 0 ||
          exts.length > 0,
        hits: {
          workbench: 0,
          apps: result.apps.length,
          filesName,
          filesContent,
          ocr,
        },
        flags: {
          degradedNameOnly: requestedContent && !contentEnabled,
          timedOut: Boolean(result.name.timedOut),
          indexError: false,
          truncated: Boolean(result.name.truncated),
        },
        total: result.apps.length + result.files.length,
      });
      return reply.send(result);
    } finally {
      clearTimeout(timer);
    }
  });

  app.post<{ Body: { path?: string } }>('/api/search/files/open', async (req, reply) => {
    const dirs = deps.settings.get().search?.defaultDirs ?? [];
    const target = await resolveWithTiming(deps.open, req.body?.path ?? '', dirs);
    await deps.open.openPath(target);
    return reply.send({ ok: true });
  });

  app.post<{ Body: { path?: string } }>('/api/search/files/reveal', async (req, reply) => {
    const dirs = deps.settings.get().search?.defaultDirs ?? [];
    const target = await resolveWithTiming(deps.open, req.body?.path ?? '', dirs);
    await deps.platform.revealInFolder(target);
    return reply.send({ ok: true });
  });

  app.get<{ Querystring: { path?: string } }>('/api/search/files/open-with', async (req, reply) => {
    const dirs = deps.settings.get().search?.defaultDirs ?? [];
    const target = await resolveWithTiming(deps.open, req.query.path ?? '', dirs);
    const options = await deps.open.listOpenWithOptions(target);
    return reply.send({
      options: options.map((o) => ({ id: o.command, label: o.label, command: o.command })),
    });
  });

  app.post<{ Body: { path?: string; optionId?: string } }>('/api/search/files/open-with', async (req, reply) => {
    const dirs = deps.settings.get().search?.defaultDirs ?? [];
    const target = await resolveWithTiming(deps.open, req.body?.path ?? '', dirs);
    const optionId = req.body?.optionId ?? '';
    // 安全：回查候选集，只接受服务端下发过的命令，拒绝客户端自由 command（§11.2）
    const options = await deps.open.listOpenWithOptions(target);
    const picked = options.find((o) => o.command === optionId);
    if (!picked) throw new ValidationError('sys:openWithNotInCandidates');
    // 目标路径可能含空格 / 引号 / 分号，走 shell 时必须整体转义（mac/linux 的候选是命令行）
    if (deps.platform.name === 'win') {
      await execFileP(picked.command, [target]);
    } else {
      const quoted = `'${target.replace(/'/g, `'\\''`)}'`;
      await execFileP('/bin/sh', ['-c', `${picked.command} ${quoted}`]);
    }
    return reply.send({ ok: true });
  });

  app.post<{ Body: { appId?: string } }>('/api/search/apps/open', async (req, reply) => {
    const appId = req.body?.appId ?? '';
    // 只接受此前下发给前端的 appId，避免打开未知/伪造应用（免全量枚举）
    if (!deps.open.isKnownApp(appId)) throw new ValidationError('sys:appNotAllowed');
    await deps.open.openApp(appId);
    return reply.send({ ok: true });
  });

  app.post('/api/search/apps/refresh', async (_req, reply) => {
    const apps = await deps.apps.list(true);
    return reply.send({ count: apps.length });
  });
}
