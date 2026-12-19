import type { Step } from '@workbench/shared';
import { which } from './runtime.detector.js';

const BASH_SHELLS = new Set(['bash', 'zsh', 'sh']);

/**
 * 启动前预检：确认当前平台能真正执行这些步骤，而不是让 spawn 抛 ENOENT。
 * 返回 `sys:` 错误串；undefined 表示通过。
 */
export function preflightSteps(
  steps: Step[],
  platform: NodeJS.Platform = process.platform,
  lookup: (cmd: string) => string | undefined = which,
): string | undefined {
  const isWin = platform === 'win32';
  for (const step of steps) {
    // 语言运行时的解释器存在性由 resolveRuntime 保证，不做 shell 预检
    if ((step.runtime?.kind ?? 'shell') !== 'shell') continue;
    const lower = (step.command ?? '').toLowerCase();
    const isScript = step.type === 'script-file';

    if (isScript && lower.endsWith('.sh')) {
      // POSIX 天然有 shell；只有 Windows 需要额外确认 bash 存在
      if (isWin && !lookup('bash')) return 'sys:needBash';
      continue;
    }
    if (isScript && lower.endsWith('.ps1')) {
      if (!lookup('pwsh') && !lookup('powershell')) return 'sys:needPowershell';
      continue;
    }
    if (isScript && (lower.endsWith('.bat') || lower.endsWith('.cmd'))) {
      if (!isWin) return 'sys:needWindowsForBatch';
      continue;
    }

    if (!isScript) {
      if (BASH_SHELLS.has(step.shell)) {
        // Windows 上 bash 语法需要 bash 才能跑；POSIX 天然可用
        if (isWin && !lookup('bash')) return 'sys:needBash';
      } else if (step.shell === 'powershell') {
        if (!lookup('pwsh') && !lookup('powershell')) return 'sys:needPowershell';
      } else if (step.shell === 'cmd') {
        if (!isWin) return 'sys:needWindowsForBatch';
      }
    }
  }
  return undefined;
}
