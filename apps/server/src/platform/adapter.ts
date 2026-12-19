import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import type { ResolvedRuntime, Step } from '@workbench/shared';

/**
 * 平台适配接口：所有「调用操作系统」的动作收敛于此，三平台各一实现。
 * 业务层只依赖此接口，不碰 OS 细节。
 */
export interface PlatformAdapter {
  readonly name: 'mac' | 'win' | 'linux';

  /** 打开文件或文件夹（文件夹→文件管理器，文件→默认应用） */
  openPath(path: string): Promise<void>;

  /** 打开文件所在位置（在文件管理器中选中该文件） */
  revealInFolder(path: string): Promise<void>;

  /** 用系统默认浏览器打开 URL（书签用） */
  openUrl(url: string): Promise<void>;

  /** 检测本机用户主目录（跨平台：各 OS 适配器自行实现） */
  homeDir(): Promise<string>;

  /** 打开系统应用 */
  openApp(appId: string): Promise<void>;

  /** 获取应用图标（base64），取不到返回 undefined */
  resolveAppIcon(appId: string): Promise<string | undefined>;

  /** 列出可打开某文件的关联程序（用于「打开方式」选择） */
  listOpenWithOptions(path: string): Promise<{ label: string; command: string }[]>;

  /** 弹出系统原生对话框，选择文件/文件夹，返回绝对路径；用户取消返回 canceled=true */
  pickPath(kind: 'file' | 'folder'): Promise<{ canceled: boolean; paths: string[] }>;

  /** 列出系统已安装应用（供「选择应用」使用） */
  listInstalledApps(): Promise<InstalledApp[]>;

  /** 检测系统应用是否正在运行（用于绿点状态与防重复打开） */
  isAppRunning(appId: string): Promise<boolean>;

  /** 根据 Step 与解析后的运行时生成启动命令与参数 */
  buildSpawnArgs(step: Step, runtime?: ResolvedRuntime, programArgs?: string[]): { cmd: string; args: string[] };
}

/** 系统已安装应用条目 */
export interface InstalledApp {
  /** 传给 openApp 的标识：mac=bundleId 或 .app 路径，win=exe 路径，linux=.desktop 名 */
  appId: string;
  /** 显示名 */
  name: string;
  /** 附加信息（路径 / 包名），用于辅助识别 */
  detail?: string;
}

/** 生成后台/前台终端启动包装（macOS 用 open -a 或直接 spawn） */
export function shellFor(step: Step): string {
  return step.shell || 'bash';
}

/**
 * 非 shell 运行时的四段式拼装：解释器 / VM 参数 / 入口 / 程序参数。
 * 顺序敏感：Java 的 VM 参数必须在入口之前，程序参数必须在入口之后。
 * shell 运行时返回 null，由各平台保留原有逻辑。
 */
export function buildLanguageArgs(
  runtime: ResolvedRuntime | undefined,
  programArgs: string[],
): { cmd: string; args: string[] } | null {
  if (!runtime || runtime.kind === 'shell') return null;
  const r = runtime;
  if (r.kind === 'java') {
    const prefix = [...r.vmArgs];
    if (r.modulePath.length) prefix.push('-p', r.modulePath.join(path.delimiter));
    if (r.classpath.length) prefix.push('-cp', r.classpath.join(path.delimiter));
    let entryArgs: string[];
    switch (r.entryKind) {
      case 'jar':
        entryArgs = ['-jar', r.entry];
        break;
      case 'module':
        entryArgs = ['-m', r.entry];
        break;
      case 'class':
        entryArgs = [r.entry];
        break;
      case 'source':
      default:
        entryArgs = [r.entry];
        break;
    }
    return { cmd: r.interpreter, args: [...prefix, ...entryArgs, ...programArgs] };
  }
  const vmArgs = [...r.vmArgs];
  // TypeScript 入口：Node 22.6+ 内置类型剥离，无需额外依赖
  if (r.kind === 'node' && /\.[cm]?ts$/.test(r.entry) && !vmArgs.includes('--experimental-strip-types')) {
    vmArgs.unshift('--experimental-strip-types');
  }
  return { cmd: r.interpreter, args: [...vmArgs, r.entry, ...programArgs] };
}
