import { execFile, exec } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ResolvedRuntime, Step } from '@workbench/shared';
import { buildLanguageArgs, type PlatformAdapter, type InstalledApp } from './adapter.js';
import { which } from '../services/runtime.detector.js';

const execFileP = promisify(execFile);
const execP = promisify(exec);

/** macOS 平台适配 */
export class MacAdapter implements PlatformAdapter {
  readonly name = 'mac' as const;

  async openPath(path: string): Promise<void> {
    await execFileP('open', [path]);
  }

  async revealInFolder(path: string): Promise<void> {
    // `open -R` 在 Finder 中定位并选中该文件
    await execFileP('open', ['-R', path]);
  }

  async openUrl(url: string): Promise<void> {
    await execFileP('open', [url]);
  }

  async homeDir(): Promise<string> {
    return os.homedir();
  }

  async openApp(appId: string): Promise<void> {
    // appId 可以是 bundleId 或 .app 路径
    if (appId.endsWith('.app')) {
      await execFileP('open', [appId]);
    } else {
      await execFileP('open', ['-b', appId]);
    }
  }

  async resolveAppIcon(appId: string): Promise<string | undefined> {
    try {
      // 先定位 .app 路径
      let appPath = appId;
      if (!appId.endsWith('.app')) {
        const { stdout } = await execP(
          `osascript -e 'id of app "${appId}"' 2>/dev/null || echo ''`,
        );
        // 用 mdfind 反查路径
        const { stdout: pathOut } = await execP(
          `mdfind "kMDItemCFBundleIdentifier == '${appId}'" | head -n 1`,
        );
        appPath = pathOut.trim();
        if (!appPath) return undefined;
      }
      // 取 icon 文件
      const { stdout: iconOut } = await execP(
        `defaults read "${appPath}/Contents/Info" CFBundleIconFile 2>/dev/null || echo AppIcon`,
      );
      const iconName = iconOut.trim();
      const iconPath = `${appPath}/Contents/Resources/${iconName}${
        iconName.endsWith('.icns') ? '' : '.icns'
      }`;
      const { stdout } = await execP(
        `sips -s format png "${iconPath}" --out /tmp/wb_icon_$$.png >/dev/null 2>&1 && base64 -i /tmp/wb_icon_$$.png`,
      );
      if (stdout.trim()) return `data:image/png;base64,${stdout.trim()}`;
    } catch {
      // 图标取不到，走占位
    }
    return undefined;
  }

  async listOpenWithOptions(path: string): Promise<{ label: string; command: string }[]> {
    try {
      const { stdout } = await execP(
        `mdls -name kMDItemContentType "${path}" | awk -F'"' '{print $2}'`,
      );
      const uti = stdout.trim();
      if (!uti) return [];
      // 通过 LaunchServices 反查可打开的应用
      const { stdout: apps } = await execP(
        `lsappinfo 2>/dev/null | head -0; mdfind "kMDItemContentType == '${uti}'" -onlyin /Applications -onlyin /System/Applications | head -n 20`,
      );
      return apps
        .split('\n')
        .map((p) => p.trim())
        .filter((p) => p.endsWith('.app'))
        .map((p) => ({ label: p.split('/').pop()!.replace('.app', ''), command: `open -a "${p}"` }));
    } catch {
      return [];
    }
  }

  async pickPath(kind: 'file' | 'folder'): Promise<{ canceled: boolean; paths: string[] }> {
    // 用 AppleScript 弹出系统原生文件/文件夹选择框
    const script =
      kind === 'folder'
        ? 'set p to choose folder with prompt "选择文件夹"\nreturn POSIX path of p'
        : 'set p to choose file with prompt "选择文件"\nreturn POSIX path of p';
    try {
      const { stdout } = await execFileP('osascript', ['-e', script], { timeout: 300000 });
      const path = stdout.trim();
      return path ? { canceled: false, paths: [path] } : { canceled: true, paths: [] };
    } catch (err) {
      // 用户点「取消」时 AppleScript 抛出 -128
      if (String((err as Error).message).includes('-128')) {
        return { canceled: true, paths: [] };
      }
      throw err;
    }
  }

  /** 列出已安装应用：扫描标准 .app 目录，appId 直接用 .app 路径（open 可直接打开） */
  async listInstalledApps(): Promise<InstalledApp[]> {
    const roots = [
      '/Applications',
      '/Applications/Utilities',
      '/System/Applications',
      '/System/Applications/Utilities',
      path.join(os.homedir(), 'Applications'),
    ];
    const seen = new Set<string>();
    const apps: InstalledApp[] = [];

    const scan = (dir: string, depth: number) => {
      if (depth > 2) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const full = path.join(dir, entry.name);
        if (entry.name.endsWith('.app')) {
          if (seen.has(full)) continue;
          seen.add(full);
          apps.push({
            appId: full,
            name: entry.name.replace(/\.app$/, ''),
            detail: full,
          });
        } else if (!entry.name.startsWith('.')) {
          // 继续向下找（如 /Applications/Utilities/*.app）
          scan(full, depth + 1);
        }
      }
    };

    for (const r of roots) scan(r, 0);
    apps.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
    return apps;
  }

  /**
   * 检测应用是否运行。
   * - .app 路径：读 Info.plist 的 CFBundleExecutable，用 pgrep -x 精确匹配
   * - bundleId：lsappinfo info -only pid 查询
   * 有任何异常一律视为「未运行」，避免误判导致按钮被禁用。
   */
  /**
   * Wine 加载的系统级 exe：这些不代表用户应用在运行。
   * 注意：不能按「整行是否含 preloader」过滤——所有 Wine 进程都由 preloader 启动，
   * 那样会把真实应用（如 C:\app.exe）一起误杀。必须看被加载的 exe 名。
   */
  private static readonly WINE_INFRA_EXE = new Set([
    'winedevice.exe',
    'services.exe',
    'plugplay.exe',
    'explorer.exe',
    'rpcss.exe',
    'conhost.exe',
    'tabtip.exe',
    'winemenubuilder.exe',
    'start.exe',
    'wineboot.exe',
    'svchost.exe',
    'iexplore.exe',
    'rundll32.exe',
  ]);

  /**
   * 检测应用是否运行。
   * 判定顺序（任一命中即视为运行）：
   *  1. pgrep -x <CFBundleExecutable>   精确主进程名（最准）
   *  2. pgrep -ifl <app>/Contents/      包内进程，按「被加载的 Windows exe」过滤基础设施
   *  3. pgrep -i -x <exe>               忽略大小写兜底
   */
  async isAppRunning(appId: string): Promise<boolean> {
    try {
      if (appId.endsWith('.app')) {
        const exe = await this.bundleExecutable(appId);
        if (exe) {
          try {
            await execFileP('pgrep', ['-x', exe], { timeout: 3000 });
            return true;
          } catch {
            /* 继续尝试 */
          }
        }

        // 包内进程：识别 Wine 加载的 exe，剔除系统级基础设施后仍有真实进程才算运行
        try {
          const { stdout } = await execFileP(
            'pgrep',
            ['-ifl', `${appId}/Contents/`],
            { timeout: 3000 },
          );
          const lines = stdout
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean);
          const meaningful = lines.filter((line) => {
            const lower = line.toLowerCase();
            // 提取 Wine 加载的 Windows exe 路径（如 C:\windows\system32\winedevice.exe）
            const m = line.match(/[a-zA-Z]:\\[^\s]*?\.exe/i);
            if (m) {
              const winExe = m[0].split('\\').pop()!.toLowerCase();
              return !MacAdapter.WINE_INFRA_EXE.has(winExe);
            }
            // 没有加载 exe 的裸进程（wineserver / wineboot / preloader 本身）视为基础设施
            return !/\b(wineserver|wineboot|wine(32|64)?(on64)?-preloader)\b/.test(lower);
          });
          if (meaningful.length > 0) return true;
        } catch {
          /* 无进程 → 未运行 */
        }

        // 忽略大小写兜底
        if (exe) {
          try {
            await execFileP('pgrep', ['-i', '-x', exe], { timeout: 3000 });
            return true;
          } catch {
            /* 未运行 */
          }
        }
        return false;
      }
      // bundleId 形式
      const { stdout } = await execFileP('lsappinfo', ['info', '-only', 'pid', appId], {
        timeout: 3000,
      });
      return /"pid"=\d+/.test(stdout);
    } catch {
      // 所有检测手段均无匹配，视为未运行
      return false;
    }
  }

  /** 读 .app 的 CFBundleExecutable（缓存以避免重复读盘） */
  private readonly exeCache = new Map<string, string | null>();

  private async bundleExecutable(appPath: string): Promise<string | null> {
    if (this.exeCache.has(appPath)) return this.exeCache.get(appPath) ?? null;
    let result: string | null = null;
    try {
      const plistPath = path.join(appPath, 'Contents', 'Info.plist');
      const buf = fs.readFileSync(plistPath);
      // 优先用 plutil 转成文本再解析，兼容二进制 plist
      const { stdout } = await execFileP('plutil', ['-convert', 'xml1', '-o', '-', plistPath], {
        timeout: 3000,
        maxBuffer: 1024 * 1024,
      });
      const m = stdout.match(
        /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/,
      );
      result = m ? m[1].trim() : null;
      // 兜底：plist 二进制解析失败时，用 .app 目录名去掉后缀作为可执行名
      if (!result) {
        result = path.basename(appPath, '.app');
      }
      void buf;
    } catch {
      result = path.basename(appPath, '.app');
    }
    this.exeCache.set(appPath, result);
    return result;
  }

  buildSpawnArgs(step: Step, runtime?: ResolvedRuntime, programArgs: string[] = []): { cmd: string; args: string[] } {
    const language = buildLanguageArgs(runtime, programArgs);
    if (language) return language;
    // PowerShell Core 若已安装，可直接执行 .ps1 / powershell 内联
    const pwsh = which('pwsh') ?? which('powershell');
    if (pwsh) {
      if (step.type === 'script-file' && step.command.toLowerCase().endsWith('.ps1')) {
        return { cmd: pwsh, args: ['-NoProfile', '-File', step.command] };
      }
      if (step.type === 'inline' && step.shell === 'powershell') {
        return { cmd: pwsh, args: ['-NoProfile', '-Command', step.command] };
      }
    }
    // macOS 上 cmd/powershell 不可用，回落 bash；shell 缺失默认 bash
    const shell =
      step.shell === 'cmd' || step.shell === 'powershell' ? 'bash' : step.shell || 'bash';
    const command = step.command;
    if (step.type === 'script-file') {
      return { cmd: shell, args: [command] };
    }
    return { cmd: shell, args: ['-c', command] };
  }
}
