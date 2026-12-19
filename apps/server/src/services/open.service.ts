import { execFile } from 'node:child_process';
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

/**
 * 系统打开服务：文件 / 应用 / 书签。
 * 从 ToolExecutor 抽出，工具与流水线打开类步骤共用同一套行为。
 */
export class OpenService {
  /** 已安装应用列表会话缓存（60s），避免预执行 / 多次校验反复全量扫描 */
  private appsCache?: { at: number; data: InstalledApp[] };

  constructor(private readonly adapter: PlatformAdapter) {}

  /** 打开文件或文件夹；配置了 openWith 时优先使用，失效回落默认 */
  async openPath(path: string, opts?: { openWith?: string }): Promise<OpenRequestResult> {
    if (opts?.openWith) {
      try {
        await execFileP(opts.openWith, [path], { shell: true });
        return { ok: true, message: 'sys:opened' };
      } catch {
        // 打开方式失效，回落到默认
      }
    }
    try {
      await this.adapter.openPath(path);
      return { ok: true, message: 'sys:opened' };
    } catch {
      // 无默认打开方式：返回可选项，让上层弹「打开方式」选择
      const options = await this.adapter.listOpenWithOptions(path);
      return {
        ok: false,
        message: 'sys:noOpenWith',
        needsOpenWith: true,
        openWithOptions: options,
      };
    }
  }

  async openApp(appId: string): Promise<OpenRequestResult> {
    try {
      await this.adapter.openApp(appId);
      return { ok: true, message: 'sys:opened' };
    } catch (err) {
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

  /** 列出可打开某文件的关联程序（配置期预检 / 打开方式选择） */
  async listOpenWithOptions(path: string): Promise<{ label: string; command: string }[]> {
    return this.adapter.listOpenWithOptions(path);
  }

  /** 列出系统已安装应用（60s 缓存，refresh=true 强制刷新） */
  async listInstalledApps(refresh = false): Promise<InstalledApp[]> {
    const now = Date.now();
    if (!refresh && this.appsCache && now - this.appsCache.at < 60_000) {
      return this.appsCache.data;
    }
    const data = await this.adapter.listInstalledApps();
    this.appsCache = { at: now, data };
    return data;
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
