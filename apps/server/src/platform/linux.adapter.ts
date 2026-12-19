import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ResolvedRuntime, Step } from '@workbench/shared';
import { buildLanguageArgs, type PlatformAdapter, type InstalledApp } from './adapter.js';
import { which } from '../services/runtime.detector.js';

const execFileP = promisify(execFile);

/** Linux 平台适配 */
export class LinuxAdapter implements PlatformAdapter {
  readonly name = 'linux' as const;

  async openPath(path: string): Promise<void> {
    await execFileP('xdg-open', [path]);
  }

  async revealInFolder(target: string): Promise<void> {
    // 优先 D-Bus FileManager1（在文件管理器中选中）；失败回落打开父目录
    try {
      const uri = `file://${encodeURI(target)}`;
      await execFileP('dbus-send', [
        '--session',
        '--print-reply',
        '--dest=org.freedesktop.FileManager1',
        '--type=method_call',
        '/org/freedesktop/FileManager1',
        'org.freedesktop.FileManager1.ShowItems',
        `array:string:${uri}`,
        'string:',
      ]);
      return;
    } catch {
      /* 回落 */
    }
    await execFileP('xdg-open', [path.dirname(target)]);
  }

  async openUrl(url: string): Promise<void> {
    await execFileP('xdg-open', [url]);
  }

  async homeDir(): Promise<string> {
    return os.homedir();
  }

  async openApp(appId: string): Promise<void> {
    // .desktop 文件路径
    if (appId.endsWith('.desktop')) {
      await execFileP('gtk-launch', [path.basename(appId, '.desktop')]);
      return;
    }
    // 绝对路径（可执行文件/文件）
    if (appId.includes('/')) {
      await execFileP('xdg-open', [appId]);
      return;
    }
    // desktop 文件名（如 org.gnome.Terminal）：优先 gtk-launch，失败回落 xdg-open
    try {
      await execFileP('gtk-launch', [appId]);
    } catch {
      await execFileP('xdg-open', [appId]);
    }
  }

  async resolveAppIcon(appId: string): Promise<string | undefined> {
    try {
      // 在标准图标目录查找同名 png/svg
      const name = appId.replace(/\.desktop$/, '').toLowerCase();
      const dirs = [
        '/usr/share/icons/hicolor/128x128/apps',
        '/usr/share/icons/hicolor/64x64/apps',
        '/usr/share/pixmaps',
        `${process.env.HOME}/.local/share/icons/hicolor/128x128/apps`,
      ];
      const { stdout } = await execFileP(
        'bash',
        [
          '-c',
          `for d in ${dirs.map((d) => `"${d}"`).join(' ')}; do for ext in png svg xpm; do f="$d/${name}.$ext"; [ -f "$f" ] && echo "$f" && exit 0; done; done`,
        ],
        { timeout: 3000 },
      );
      const iconPath = stdout.trim();
      if (!iconPath) return undefined;
      if (iconPath.endsWith('.png') || iconPath.endsWith('.xpm')) {
        const { stdout: b64 } = await execFileP('base64', ['-w', '0', iconPath], { timeout: 3000 });
        return `data:image/png;base64,${b64.trim()}`;
      }
      // svg 直接以 data URI 返回
      const { stdout: svg } = await execFileP('cat', [iconPath], { timeout: 3000 });
      return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
    } catch {
      return undefined;
    }
  }

  async listOpenWithOptions(path: string): Promise<{ label: string; command: string }[]> {
    try {
      // 用 xdg-mime 查询该 MIME 类型可用的桌面应用
      const { stdout: mime } = await execFileP('xdg-mime', ['query', 'filetype', path], {
        timeout: 3000,
      });
      const mimeType = mime.trim();
      if (!mimeType) return [];

      // 扫描 .desktop 文件，筛选支持该 MIME 的条目
      const { stdout } = await execFileP(
        'bash',
        [
          '-c',
          `grep -l "MimeType=.*${mimeType}" /usr/share/applications/*.desktop ${process.env.HOME}/.local/share/applications/*.desktop 2>/dev/null | head -n 15`,
        ],
        { timeout: 5000 },
      );

      const files = stdout.split('\n').map((s) => s.trim()).filter(Boolean);
      const options: { label: string; command: string }[] = [];
      for (const f of files) {
        try {
          const { stdout: name } = await execFileP('bash', [
            '-c',
            `grep -m1 '^Name=' "${f}" | cut -d= -f2-`,
          ]);
          if (name.trim()) {
            options.push({ label: name.trim(), command: `gtk-launch "$(basename "${f}" .desktop)"` });
          }
        } catch {
          /* 跳过解析失败的条目 */
        }
      }
      return options;
    } catch {
      return [];
    }
  }

  async pickPath(kind: 'file' | 'folder'): Promise<{ canceled: boolean; paths: string[] }> {
    const args = kind === 'folder' ? ['--file-selection', '--directory'] : ['--file-selection'];
    try {
      const { stdout } = await execFileP('zenity', [...args, '--title=选择路径'], {
        timeout: 300000,
      });
      const path = stdout.trim();
      return path ? { canceled: false, paths: [path] } : { canceled: true, paths: [] };
    } catch {
      return { canceled: true, paths: [] };
    }
  }

  /** 列出已安装应用：扫描 .desktop 文件，appId 用 desktop 文件名（gtk-launch 可直接用） */
  async listInstalledApps(): Promise<InstalledApp[]> {
    const roots = [
      '/usr/share/applications',
      '/usr/local/share/applications',
      path.join(os.homedir(), '.local/share/applications'),
      '/var/lib/flatpak/exports/share/applications',
      '/var/lib/snapd/desktop/applications',
    ];
    const apps: InstalledApp[] = [];
    const seen = new Set<string>();

    for (const dir of roots) {
      let files: string[];
      try {
        files = fs.readdirSync(dir).filter((f) => f.endsWith('.desktop'));
      } catch {
        continue;
      }
      for (const file of files) {
        if (seen.has(file)) continue;
        try {
          const content = fs.readFileSync(path.join(dir, file), 'utf8');
          // 跳过不显示的条目与已隐藏项
          if (/^NoDisplay\s*=\s*true/mi.test(content) || /^Hidden\s*=\s*true/mi.test(content)) {
            continue;
          }
          const nameMatch = content.match(/^Name\s*=\s*(.+)$/m);
          if (!nameMatch) continue;
          // TryExec 存在但不可执行时跳过（应用已卸载的残留）
          const tryExec = content.match(/^TryExec\s*=\s*(.+)$/m);
          if (tryExec && !this.whichSync(tryExec[1].trim())) continue;

          seen.add(file);
          apps.push({
            appId: file.replace(/\.desktop$/, ''),
            name: nameMatch[1].trim(),
            detail: `/${file}`,
          });
        } catch {
          /* 跳过解析失败的条目 */
        }
      }
    }

    apps.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
    return apps;
  }

  /** 同步检查命令是否存在于 PATH */
  private whichSync(cmd: string): boolean {
    if (!cmd) return false;
    if (cmd.startsWith('/')) {
      try {
        fs.accessSync(cmd, fs.constants.X_OK);
        return true;
      } catch {
        return false;
      }
    }
    const dirs = (process.env.PATH ?? '').split(':');
    for (const d of dirs) {
      if (!d) continue;
      try {
        fs.accessSync(path.join(d, cmd), fs.constants.X_OK);
        return true;
      } catch {
        /* 继续找 */
      }
    }
    return false;
  }

  /**
   * 检测应用是否运行。Linux 的进程名与 desktop 名往往不一致
   * （org.gnome.Terminal → gnome-terminal-server，libreoffice-writer → soffice.bin），
   * 因此优先从 .desktop 的 Exec= 解析真实可执行名，再做 pgrep。
   */
  async isAppRunning(appId: string): Promise<boolean> {
    try {
      // 路径形式：直接匹配命令行
      if (appId.includes('/')) {
        try {
          await execFileP('pgrep', ['-f', appId], { timeout: 3000 });
          return true;
        } catch {
          /* 继续用可执行名尝试 */
        }
      }

      const execName = await this.resolveExecName(appId);
      if (execName) {
        try {
          await execFileP('pgrep', ['-x', execName], { timeout: 3000 });
          return true;
        } catch {
          /* 继续 */
        }
        // 进程名可能带后缀（gnome-terminal → gnome-terminal-server）或被截断，按前缀+边界匹配
        try {
          const safe = execName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          await execFileP(
            'pgrep',
            ['-f', `(^|/)${safe}([^a-zA-Z0-9]|$)`],
            { timeout: 3000 },
          );
          return true;
        } catch {
          /* 继续 */
        }
      }

      // 最后兜底：desktop id 全文匹配（flatpak 的进程命令行通常含完整 id）
      if (!appId.includes('/')) {
        try {
          await execFileP('pgrep', ['-f', appId], { timeout: 3000 });
          return true;
        } catch {
          /* 全部失败 → 未运行 */
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  /** 解析 .desktop 的 Exec= 得到真实可执行名（结果缓存） */
  private readonly execNameCache = new Map<string, string | null>();

  private async resolveExecName(appId: string): Promise<string | null> {
    if (this.execNameCache.has(appId)) return this.execNameCache.get(appId) ?? null;

    const dirs = [
      path.join(os.homedir(), '.local/share/applications'),
      '/usr/share/applications',
      '/usr/local/share/applications',
      '/var/lib/flatpak/exports/share/applications',
      '/var/lib/snapd/desktop/applications',
    ];
    const file = `${appId}.desktop`;
    let execLine: string | null = null;

    for (const d of dirs) {
      try {
        const content = fs.readFileSync(path.join(d, file), 'utf8');
        const m = content.match(/^Exec\s*=\s*(.+)$/m);
        if (m) {
          execLine = m[1].trim();
          break;
        }
      } catch {
        /* 该目录没有此文件 */
      }
    }

    let name: string | null = null;
    if (execLine) {
      // flatpak: Exec=/usr/bin/flatpak run --command=gnome-calculator org.gnome.Calculator
      const cmdFlag = execLine.match(/--command[= ]([^\s]+)/);
      if (cmdFlag) {
        name = path.basename(cmdFlag[1]);
      } else {
        let tokens = execLine.split(/\s+/).filter(Boolean);
        // 去掉开头的 env 及其选项 / VAR=VAL 赋值
        // 例：`env GDK_BACKEND=x11 /usr/bin/code`、`env -u DISPLAY /usr/bin/app`
        if (tokens[0] === 'env') {
          tokens = tokens.slice(1);
          const optsWithArg = new Set(['-u', '-C', '-S', '--unset', '--chdir', '--split-string']);
          while (tokens.length) {
            const t = tokens[0];
            if (!t.startsWith('-') && t.includes('=')) {
              tokens.shift(); // VAR=VAL
              continue;
            }
            if (t.startsWith('-')) {
              tokens.shift();
              const optName = t.split('=')[0];
              if (!t.includes('=') && optsWithArg.has(optName)) tokens.shift(); // 该选项带参数
              continue;
            }
            break;
          }
        }
        const first = tokens[0] ?? '';
        name = first ? path.basename(first.replace(/^["']|["']$/g, '')) : null;
      }
    }
    if (!name) {
      // 无 desktop 文件时退回 desktop id 末段
      name = appId.split('.').pop() ?? null;
    }
    this.execNameCache.set(appId, name);
    return name;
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
    // Windows 专用 shell 在 Linux 上回落 bash；shell 缺失时默认 bash
    const shell =
      step.shell === 'cmd' || step.shell === 'powershell' ? 'bash' : step.shell || 'bash';
    if (step.type === 'script-file') {
      return { cmd: shell, args: [step.command] };
    }
    return { cmd: shell, args: ['-c', step.command] };
  }
}
