/** 前端平台感知：用于占位提示等文案，仅影响展示 */

export type ClientPlatform = 'mac' | 'win' | 'linux';

export function detectPlatform(): ClientPlatform {
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('mac')) return 'mac';
  if (ua.includes('win')) return 'win';
  return 'linux';
}

/** 系统应用标识的示例文案（按平台） */
export function appIdPlaceholder(): string {
  switch (detectPlatform()) {
    case 'mac':
      return 'com.apple.Terminal 或 /Applications/xxx.app';
    case 'win':
      return 'C:\\Program Files\\App\\app.exe 或 notepad.exe';
    default:
      return '/usr/bin/gnome-terminal 或 org.gnome.Terminal';
  }
}

/** shell 选项按平台裁剪：Windows 只保留 cmd/powershell，其它保留 bash/zsh/sh */
export function shellsForPlatform(base: string[]): string[] {
  const p = detectPlatform();
  if (p === 'win') return base.filter((s) => s === 'cmd' || s === 'powershell');
  return base.filter((s) => s !== 'cmd' && s !== 'powershell');
}
