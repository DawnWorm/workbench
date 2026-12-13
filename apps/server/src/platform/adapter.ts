import { execFile, spawn } from 'node:child_process';
import type { Step } from '@workbeach/shared';

/**
 * 平台适配接口：所有「调用操作系统」的动作收敛于此，三平台各一实现。
 * 业务层只依赖此接口，不碰 OS 细节。
 */
export interface PlatformAdapter {
  readonly name: 'mac' | 'win' | 'linux';

  /** 打开文件或文件夹（文件夹→文件管理器，文件→默认应用） */
  openPath(path: string): Promise<void>;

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

  /** 根据 Step 的 shell 与 display 生成启动命令与参数 */
  buildSpawnArgs(step: Step): { cmd: string; args: string[] };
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
