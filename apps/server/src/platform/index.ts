import type { PlatformAdapter } from './adapter.js';
import { MacAdapter } from './mac.adapter.js';
import { WinAdapter } from './win.adapter.js';
import { LinuxAdapter } from './linux.adapter.js';

/** 根据当前操作系统选择平台适配器 */
export function createPlatformAdapter(): PlatformAdapter {
  switch (process.platform) {
    case 'darwin':
      return new MacAdapter();
    case 'win32':
      return new WinAdapter();
    default:
      return new LinuxAdapter();
  }
}
