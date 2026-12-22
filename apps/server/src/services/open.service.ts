import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import type { InstalledApp, PlatformAdapter } from '../platform/adapter.js';

const execFileP = promisify(execFile);

/** 打开动作结果（与 ToolExecutor.OpenResult 的打开相关字段一致） */
export interface OpenRequestResult {
  ok: boolean;
  message: string;
  /** 是否触发「打开方式」选择（无默认打开方式时） */
  needsOpenWith?: boolean;
  openWithOptions?: { label: string; command: string }[];
}

/** 打开链路耗时事件（不记录完整路径，仅扩展名） */
export interface OpenTimingEvent {
  phase: 'path' | 'open' | 'openWith' | 'app';
  ms: number;
  result: 'ok' | 'rejected' | 'cached' | 'failed';
  /** 仅扩展名，不含完整路径 */
  ext?: string;
}

export interface OpenServiceOptions {
  /** 耗时事件回调（由装配层注入日志器） */
  timing?: (e: OpenTimingEvent) => void;
  /** 打开方式候选缓存 TTL（win），默认 5 分钟；传 0 关闭 */
  openWithTtlMs?: number;
  /** 已安装应用列表缓存 TTL，默认 5 分钟 */
  appsTtlMs?: number;
}

const DEFAULT_OPEN_WITH_TTL = 5 * 60 * 1000;
const DEFAULT_APPS_TTL = 5 * 60 * 1000;

/** detached 启动：spawn 成功即返回，不等待目标应用退出 */
function spawnDetached(command: string, args: string[], shell = false): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      shell,
    });
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
    child.once('error', reject);
  });
}

/** 路径扩展名（小写，含点）；无扩展名返回 undefined */
function extOf(target: string): string | undefined {
  const ext = path.extname(target).toLowerCase();
  return ext || undefined;
}

/**
 * 系统打开服务：文件 / 应用 / 书签。
 * 从 ToolExecutor 抽出，工具与流水线打开类步骤共用同一套行为。
 * Windows 下打开动作「启动即返回」，并缓存候选、免全量枚举。
 */
export class OpenService {
  /** 打开方式候选缓存（win，按扩展名） */
  private readonly openWithCache = new Map<
    string,
    { at: number; options: { label: string; command: string }[] }
  >();
  /** 已安装应用列表缓存 */
  private appsCache?: { at: number; data: InstalledApp[] };
  /** 已下发（用户可见）的 appId 集合：打开应用时以此校验，不再全量枚举 */
  private readonly knownApps = new Set<string>();
  private readonly timing?: (e: OpenTimingEvent) => void;
  private readonly openWithTtlMs: number;
  private readonly appsTtlMs: number;

  constructor(
    private readonly adapter: PlatformAdapter,
    options: OpenServiceOptions = {},
  ) {
    this.timing = options.timing;
    this.openWithTtlMs = options.openWithTtlMs ?? DEFAULT_OPEN_WITH_TTL;
    this.appsTtlMs = options.appsTtlMs ?? DEFAULT_APPS_TTL;
  }

  /** 记录一条耗时事件（供路由记录 path 阶段） */
  emit(event: OpenTimingEvent): void {
    try {
      this.timing?.(event);
    } catch {
      /* 日志失败不影响主流程 */
    }
  }

  /** 打开文件或文件夹；配置了 openWith 时优先使用，失效回落默认 */
  async openPath(path: string, opts?: { openWith?: string }): Promise<OpenRequestResult> {
    const started = Date.now();
    const ext = extOf(path);
    if (opts?.openWith) {
      try {
        if (this.adapter.name === 'win') {
          // 启动即返回，避免前台应用未关闭导致请求挂起
          await spawnDetached(opts.openWith, [path], true);
        } else {
          await execFileP(opts.openWith, [path], { shell: true });
        }
        this.emit({ phase: 'openWith', ms: Date.now() - started, result: 'ok', ext });
        return { ok: true, message: 'sys:opened' };
      } catch {
        // 打开方式失效，回落到默认
      }
    }
    try {
      await this.adapter.openPath(path);
      this.emit({ phase: 'open', ms: Date.now() - started, result: 'ok', ext });
      return { ok: true, message: 'sys:opened' };
    } catch {
      // 无默认打开方式：返回可选项，让上层弹「打开方式」选择
      const options = await this.listOpenWithOptions(path);
      this.emit({ phase: 'open', ms: Date.now() - started, result: 'failed', ext });
      return {
        ok: false,
        message: 'sys:noOpenWith',
        needsOpenWith: true,
        openWithOptions: options,
      };
    }
  }

  async openApp(appId: string): Promise<OpenRequestResult> {
    const started = Date.now();
    try {
      await this.adapter.openApp(appId);
      this.emit({ phase: 'app', ms: Date.now() - started, result: 'ok' });
      return { ok: true, message: 'sys:opened' };
    } catch (err) {
      this.emit({ phase: 'app', ms: Date.now() - started, result: 'failed' });
      return { ok: false, message: (err as Error).message };
    }
  }

  /** 打开书签：用系统默认浏览器打开 URL */
  async openUrl(url: string): Promise<OpenRequestResult> {
    if (!url) return { ok: false, message: '书签缺少 URL 配置' };
    try {
      await this.adapter.openUrl(url);
      return { ok: true, message: 'sys:opened' };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }

  /** 列出可打开某文件的关联程序（win 按扩展名缓存；非 win 直通） */
  async listOpenWithOptions(path: string): Promise<{ label: string; command: string }[]> {
    const ext = extOf(path);
    const started = Date.now();
    if (this.adapter.name === 'win' && this.openWithTtlMs > 0 && ext) {
      const hit = this.openWithCache.get(ext);
      if (hit && Date.now() - hit.at < this.openWithTtlMs) {
        this.emit({ phase: 'openWith', ms: Date.now() - started, result: 'cached', ext });
        return hit.options;
      }
    }
    const options = await this.adapter.listOpenWithOptions(path);
    if (this.adapter.name === 'win' && this.openWithTtlMs > 0 && ext) {
      this.openWithCache.set(ext, { at: Date.now(), options });
    }
    this.emit({ phase: 'openWith', ms: Date.now() - started, result: 'ok', ext });
    return options;
  }

  /** 只读候选缓存：未命中返回 undefined，不触发枚举（预览等轻量校验用） */
  peekOpenWithOptions(path: string): { label: string; command: string }[] | undefined {
    const ext = extOf(path);
    if (!ext) return undefined;
    const hit = this.openWithCache.get(ext);
    if (!hit) return undefined;
    if (this.openWithTtlMs > 0 && Date.now() - hit.at >= this.openWithTtlMs) return undefined;
    return hit.options;
  }

  /** 列出系统已安装应用（TTL 缓存，refresh=true 强制刷新） */
  async listInstalledApps(refresh = false): Promise<InstalledApp[]> {
    const { apps } = await this.listInstalledAppsWithMeta(refresh);
    return apps;
  }

  /** 列出已安装应用并返回是否命中缓存；结果会登记为「已下发」 */
  async listInstalledAppsWithMeta(refresh = false): Promise<{ apps: InstalledApp[]; cached: boolean }> {
    const now = Date.now();
    if (!refresh && this.appsCache && now - this.appsCache.at < this.appsTtlMs) {
      this.noteDeliveredApps(this.appsCache.data);
      return { apps: this.appsCache.data, cached: true };
    }
    const data = await this.adapter.listInstalledApps();
    this.appsCache = { at: now, data };
    this.noteDeliveredApps(data);
    return { apps: data, cached: false };
  }

  /** 登记已下发给前端的应用（打开时以该集合校验） */
  noteDeliveredApps(apps: { appId: string }[]): void {
    for (const app of apps) {
      if (app?.appId) this.knownApps.add(app.appId);
    }
  }

  /** 是否为本进程已下发给前端的应用 */
  isKnownApp(appId: string): boolean {
    return Boolean(appId) && this.knownApps.has(appId);
  }

  /** 列出可用于「打开方式」的已安装应用（带平台化命令），供选择应用打开文件 */
  async listAppOpenWithOptions(): Promise<{ label: string; command: string }[]> {
    const apps = await this.listInstalledApps();
    if (this.adapter.name === 'mac') {
      return apps.map((a) => ({ label: a.name, command: `open -a "${a.appId}"` }));
    }
    if (this.adapter.name === 'win') {
      return apps.map((a) => ({ label: a.name, command: `"${a.appId}"` }));
    }
    // linux：桌面条目无法以简单命令表达「指定应用打开文件」，交由关联程序候选兜底
    return [];
  }

  async resolveAppIcon(appId: string): Promise<string | undefined> {
    return this.adapter.resolveAppIcon(appId);
  }

  async isAppRunning(appId: string): Promise<boolean> {
    return this.adapter.isAppRunning(appId);
  }
}
