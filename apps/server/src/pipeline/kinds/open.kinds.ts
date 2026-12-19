import type {
  AppStepConfig,
  BookmarkStepConfig,
  OpenStepConfig,
  OpenTarget,
  PipelineStep,
} from '@workbench/shared';
import { ValidationError } from '../../errors.js';
import { resolveHomePath, substituteHome } from '../../services/home.variable.js';
import type { OpenRequestResult } from '../../services/open.service.js';
import type { KindDeps, PipelineAction, PipelineActionResult, StepKindHandler } from './registry.js';

/** 通用清洗：非脚本步骤固定单动作、无脚本 */
function cleanStep(step: PipelineStep, config: Record<string, unknown>): PipelineStep {
  return { ...step, mode: 'serial', scripts: [], config };
}

function pathRequired(step: PipelineStep): never {
  throw new ValidationError(`sys:stepPathRequired:${JSON.stringify({ p1: step.name || '' })}`);
}

function appRequired(step: PipelineStep): never {
  throw new ValidationError(`sys:stepAppRequired:${JSON.stringify({ p1: step.name || '' })}`);
}

function urlRequired(step: PipelineStep): never {
  throw new ValidationError(`sys:stepUrlRequired:${JSON.stringify({ p1: step.name || '' })}`);
}

function asResult(res: OpenRequestResult): PipelineActionResult {
  return { ok: res.ok, error: res.ok ? undefined : res.message };
}

/** 运行前替换 Home 变量（打开类步骤只做纯字符串替换） */
function resolvePath(path: string, deps: KindDeps): string {
  const home = resolveHomePath(deps.settings.get());
  return home ? substituteHome(path, home) : path;
}

function readOpenConfig(step: PipelineStep): OpenStepConfig {
  const cfg = (step.config ?? {}) as Partial<OpenStepConfig>;
  return {
    target: cfg.target === 'file' ? 'file' : 'folder',
    path: typeof cfg.path === 'string' ? cfg.path : '',
    openWith: typeof cfg.openWith === 'string' ? cfg.openWith : undefined,
    openWithOptions: Array.isArray(cfg.openWithOptions) ? cfg.openWithOptions : undefined,
    openPolicy: cfg.openPolicy === 'fail' ? 'fail' : 'ask',
  };
}

/** open 步骤：文件夹走系统文件管理器；文件走「打开方式」逻辑 */
export function createOpenKindHandler(): StepKindHandler {
  return {
    kind: 'open',
    labelKey: 'pipeline.kindOpen',

    normalize(step: PipelineStep): PipelineStep {
      const cfg = (step.config ?? {}) as Record<string, unknown>;
      const path = typeof cfg.path === 'string' ? cfg.path.trim() : '';
      if (!path) pathRequired(step);
      const target: OpenTarget = cfg.target === 'file' ? 'file' : 'folder';
      const next: OpenStepConfig = { target, path };
      if (target === 'file') {
        const openWith = typeof cfg.openWith === 'string' ? cfg.openWith.trim() : '';
        if (openWith) next.openWith = openWith;
        if (Array.isArray(cfg.openWithOptions)) {
          const options = (cfg.openWithOptions as unknown[]).filter(
            (o): o is { label: string; command: string } =>
              Boolean(o) &&
              typeof o === 'object' &&
              typeof (o as { label?: unknown }).label === 'string' &&
              typeof (o as { command?: unknown }).command === 'string',
          );
          if (options.length > 0) next.openWithOptions = options;
        }
        // 历史 auto 归一为 ask（RK-03）
        next.openPolicy = cfg.openPolicy === 'fail' ? 'fail' : 'ask';
      }
      return cleanStep(step, next as unknown as Record<string, unknown>);
    },

    describe(step: PipelineStep) {
      const cfg = readOpenConfig(step);
      const fallback = cfg.path || (cfg.target === 'folder' ? '打开文件夹' : '打开文件');
      return [{ scriptId: step.id, label: step.name?.trim() || fallback, virtual: true }];
    },

    async resolve(step: PipelineStep, deps: KindDeps): Promise<PipelineAction[]> {
      const cfg = readOpenConfig(step);
      const path = resolvePath(cfg.path, deps);
      const action: PipelineAction = {
        scriptId: step.id,
        label: step.name?.trim() || path || (cfg.target === 'folder' ? '打开文件夹' : '打开文件'),
        run: async (): Promise<PipelineActionResult> => {
          const res = await deps.open.openPath(path, { openWith: cfg.openWith });
          if (res.needsOpenWith && cfg.target === 'file') {
            if (cfg.openPolicy === 'fail') {
              return { ok: false, error: 'sys:noOpenWith' };
            }
            return {
              ok: false,
              needsInput: { type: 'openWith', options: res.openWithOptions ?? [] },
            };
          }
          return asResult(res);
        },
        onInput: async (choice): Promise<PipelineActionResult> => {
          return asResult(await deps.open.openPath(path, { openWith: choice }));
        },
      };
      return [action];
    },
  };
}

/** app 步骤：拉起本机应用 */
export function createAppKindHandler(): StepKindHandler {
  return {
    kind: 'app',
    labelKey: 'pipeline.kindApp',

    normalize(step: PipelineStep): PipelineStep {
      const cfg = (step.config ?? {}) as Record<string, unknown>;
      const appId = typeof cfg.appId === 'string' ? cfg.appId.trim() : '';
      if (!appId) appRequired(step);
      const next: AppStepConfig = { appId };
      if (typeof cfg.displayName === 'string' && cfg.displayName.trim()) {
        next.displayName = cfg.displayName.trim();
      }
      return cleanStep(step, next as unknown as Record<string, unknown>);
    },

    describe(step: PipelineStep) {
      const cfg = (step.config ?? {}) as Partial<AppStepConfig>;
      return [
        {
          scriptId: step.id,
          label: step.name?.trim() || cfg.displayName || cfg.appId || '打开应用',
          virtual: true,
        },
      ];
    },

    async resolve(step: PipelineStep, deps: KindDeps): Promise<PipelineAction[]> {
      const cfg = (step.config ?? {}) as Partial<AppStepConfig>;
      const appId = cfg.appId ?? '';
      return [
        {
          scriptId: step.id,
          label: step.name?.trim() || cfg.displayName || appId || '打开应用',
          run: async () => asResult(await deps.open.openApp(appId)),
        },
      ];
    },
  };
}

/** bookmark 步骤：默认浏览器打开 http(s) 地址 */
export function createBookmarkKindHandler(): StepKindHandler {
  return {
    kind: 'bookmark',
    labelKey: 'pipeline.kindBookmark',

    normalize(step: PipelineStep): PipelineStep {
      const cfg = (step.config ?? {}) as Record<string, unknown>;
      const url = typeof cfg.url === 'string' ? cfg.url.trim() : '';
      if (!url) urlRequired(step);
      if (!/^https?:\/\//i.test(url)) {
        throw new ValidationError(`sys:stepUrlInvalid:${JSON.stringify({ p1: url })}`);
      }
      const next: BookmarkStepConfig = { url };
      return cleanStep(step, next as unknown as Record<string, unknown>);
    },

    describe(step: PipelineStep) {
      const cfg = (step.config ?? {}) as Partial<BookmarkStepConfig>;
      return [{ scriptId: step.id, label: step.name?.trim() || cfg.url || '书签', virtual: true }];
    },

    async resolve(step: PipelineStep, deps: KindDeps): Promise<PipelineAction[]> {
      const cfg = (step.config ?? {}) as Partial<BookmarkStepConfig>;
      const url = cfg.url ?? '';
      return [
        {
          scriptId: step.id,
          label: step.name?.trim() || url || '书签',
          run: async () => asResult(await deps.open.openUrl(url)),
        },
      ];
    },
  };
}
