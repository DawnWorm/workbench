import { execFile, exec, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import type { ResolvedRuntime, Step } from '@workbench/shared';
import { buildLanguageArgs, type PlatformAdapter, type InstalledApp } from './adapter.js';
import { which } from '../services/runtime.detector.js';

const execFileP = promisify(execFile);
const execP = promisify(exec);

/**
 * 中文 Windows 下 PowerShell 5.1 重定向输出默认是 GBK（代码页 936），
 * Node 按 UTF-8 解码会把中文名解成 U+FFFD 替换符（界面显示为 ♥/◆ 乱码）。
 * 所有需要返回文本给 Node 的 PowerShell 调用，脚本开头必须强制 UTF-8 输出。
 */
const PS_UTF8 = '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8';

/**
 * Windows 现代文件夹选择器：IFileOpenDialog + FOS_PICKFOLDERS。
 * 替代老式 FolderBrowserDialog（图一），外观与 OpenFileDialog 一致（图二）。
 */
const MODERN_FOLDER_PICKER = String.raw`try {
  Add-Type -ErrorAction Stop -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class ModernFolderPicker
{
    [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileDialog
    {
        [PreserveSig] int Show(IntPtr parent);
        void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
        void SetFileTypeIndex(uint iFileType);
        void GetFileTypeIndex(out uint piFileType);
        void Advise(IntPtr pfde, out uint pdwCookie);
        void Unadvise(uint dwCookie);
        void SetOptions(uint fos);
        void GetOptions(out uint pfos);
        void SetDefaultFolder(IShellItem psi);
        void SetFolder(IShellItem psi);
        void GetFolder(out IShellItem ppsi);
        void GetCurrentSelection(out IShellItem ppsi);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
        void GetResult(out IShellItem ppsi);
        void AddPlace(IShellItem psi, int fdap);
        void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);
        void Close(int hr);
        void SetClientGuid(ref Guid guid);
        void ClearClientData();
        void SetFilter(IntPtr pFilter);
    }

    [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem
    {
        void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
        void GetParent(out IShellItem ppsi);
        void GetDisplayName(uint sigdnName, out IntPtr ppszName);
        void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
        void Compare(IShellItem psi, uint hint, out int piOrder);
    }

    [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
    private class FileOpenDialogRCW
    {
    }

    public static string Pick(string title)
    {
        const uint FOS_PICKFOLDERS = 0x00000020;
        const uint FOS_FORCEFILESYSTEM = 0x00000040;
        const uint FOS_PATHMUSTEXIST = 0x00000800;
        const uint SIGDN_FILESYSPATH = 0x80058000;
        var dialog = (IFileDialog)new FileOpenDialogRCW();
        dialog.SetOptions(FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);
        dialog.SetTitle(title);
        if (dialog.Show(IntPtr.Zero) != 0) return null;
        IShellItem item;
        dialog.GetResult(out item);
        IntPtr pszPath;
        item.GetDisplayName(SIGDN_FILESYSPATH, out pszPath);
        string path = Marshal.PtrToStringUni(pszPath);
        Marshal.FreeCoTaskMem(pszPath);
        return path;
    }
}
'@
  $p = [ModernFolderPicker]::Pick('选择文件夹')
  if ($p) { Write-Output $p }
} catch {
  Add-Type -AssemblyName System.Windows.Forms
  $d = New-Object System.Windows.Forms.FolderBrowserDialog
  $d.Description = '选择文件夹'
  if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }
}`;

/** Windows 平台适配 */
export class WinAdapter implements PlatformAdapter {
  readonly name = 'win' as const;

  /** detached 启动：spawn 成功即返回，不等待目标应用退出 */
  private spawnDetached(command: string, args: string[], shell = false): Promise<void> {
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

  /** 去掉尾部多余分隔符（`C:\` 根保留） */
  private normalizeWinPath(target: string): string {
    if (/^[A-Za-z]:[\\/]$/.test(target)) return target;
    return target.replace(/[\\/]+$/, '');
  }

  async openPath(path: string): Promise<void> {
    // explorer 按系统关联打开文件/文件夹；参数数组直接传递，规避 cmd 对 & % 尾部反斜杠的二次解析
    await this.spawnDetached('explorer.exe', [this.normalizeWinPath(path)]);
  }

  async revealInFolder(path: string): Promise<void> {
    // explorer /select 在成功时也常返回非 0 退出码：detached 启动后立即返回，不等待退出
    await new Promise<void>((resolve) => {
      const child = spawn('explorer.exe', [`/select,${path}`], { detached: true, stdio: 'ignore' });
      child.on('error', () => resolve());
      child.unref();
      resolve();
    });
  }

  async openUrl(url: string): Promise<void> {
    // 用 rundll32 调 ShellExecute 打开 URL，避免 cmd start 对 & % 等字符解析异常
    await execFileP('rundll32', ['url.dll,FileProtocolHandler', url]);
  }

  async homeDir(): Promise<string> {
    // Windows：USERPROFILE 与 os.homedir() 均可，后者由 Node 统一处理
    return os.homedir();
  }

  async openApp(appId: string): Promise<void> {
    // appId 为 exe 路径时直接启动；否则交给 cmd start 解析已注册应用名
    if (/\.exe$/i.test(appId)) {
      await this.spawnDetached(appId, []);
      return;
    }
    await this.spawnDetached('cmd', ['/c', 'start', '', appId]);
  }

  async resolveAppIcon(appId: string): Promise<string | undefined> {
    // Windows 图标提取需要 PowerShell，初版返回 undefined 走占位
    try {
      const script = `Add-Type -AssemblyName System.Drawing; $i=[System.Drawing.Icon]::ExtractAssociatedIcon("${appId}"); if($i){ $b=$i.ToBitmap(); $ms=New-Object IO.MemoryStream; $b.Save($ms,[System.Drawing.Imaging.ImageFormat]::Png); [Convert]::ToBase64String($ms.ToArray()) }`;
      const { stdout } = await execP(`powershell -NoProfile -Command "${script}"`);
      if (stdout.trim()) return `data:image/png;base64,${stdout.trim()}`;
    } catch {
      // ignore
    }
    return undefined;
  }

  async listOpenWithOptions(path: string): Promise<{ label: string; command: string }[]> {
    try {
      const { stdout } = await execP(
        `powershell -NoProfile -Command "${PS_UTF8}; (Get-ItemProperty 'HKLM:\\SOFTWARE\\Classes\\Applications\\*' -ErrorAction SilentlyContinue) | ForEach-Object { $_.PSChildName } | Select-Object -First 20"`,
      );
      return stdout
        .split('\n')
        .map((p) => p.trim())
        .filter((p) => p.endsWith('.exe'))
        .map((p) => ({ label: p.replace(/\.exe$/i, ''), command: p }));
    } catch {
      return [];
    }
  }

  async pickPath(kind: 'file' | 'folder'): Promise<{ canceled: boolean; paths: string[] }> {
    const script =
      kind === 'folder'
        ? `${PS_UTF8}; ${MODERN_FOLDER_PICKER}`
        : `${PS_UTF8}; Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.OpenFileDialog; $d.Title = '选择文件'; if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.FileName }`;
    try {
      const { stdout } = await execFileP(
        'powershell',
        ['-NoProfile', '-STA', '-Command', script],
        { timeout: 300000 },
      );
      const path = stdout.trim();
      return path ? { canceled: false, paths: [path] } : { canceled: true, paths: [] };
    } catch {
      return { canceled: true, paths: [] };
    }
  }

  /**
   * Windows 执行参数：
   * - 脚本文件按扩展名选择解释器（.ps1→powershell -File，.bat/.cmd→cmd /c，其它→交给 cmd /c）
   * - 内联命令按 step.shell 选择 cmd /c 或 powershell -Command
   */
  /**
   * 列出已安装应用：枚举开始菜单快捷方式（.lnk），解析指向的 .exe。
   * 返回的 appId 为 exe 绝对路径，`cmd /c start "" <exe>` 可直接打开。
   */
  async listInstalledApps(): Promise<InstalledApp[]> {
    const script = `
${PS_UTF8}
$ErrorActionPreference='SilentlyContinue'
$shell = New-Object -ComObject WScript.Shell
$roots = @(
  "$env:ProgramData\\Microsoft\\Windows\\Start Menu\\Programs",
  "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs",
  "$env:PUBLIC\\Desktop"
)
$seen = @{}
$out = @()
foreach ($r in $roots) {
  Get-ChildItem -Path $r -Filter *.lnk -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
    $target = $shell.CreateShortcut($_.FullName).TargetPath
    if ($target -and $target.ToLower().EndsWith('.exe') -and (Test-Path $target)) {
      if (-not $seen.ContainsKey($target)) {
        $seen[$target] = $true
        $out += [pscustomobject]@{ name = $_.BaseName; appId = $target; detail = $target }
      }
    }
  }
}
$out | Sort-Object name | ConvertTo-Json -Compress
`;
    try {
      const { stdout } = await execFileP(
        'powershell',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
      );
      const text = stdout.trim();
      if (!text) return [];
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      return list
        .filter((a: InstalledApp) => a?.name && a?.appId)
        .map((a: InstalledApp) => ({ appId: a.appId, name: a.name, detail: a.detail }));
    } catch {
      return [];
    }
  }

  /**
   * 检测应用是否运行。
   * 用 PowerShell 输出 JSON（避免 tasklist 在中文系统下的 GBK 编码问题），
   * 按 exe 文件名精确比对；UWP 应用（AppUserModelID）走 AppUserModelID 匹配。
   */
  async isAppRunning(appId: string): Promise<boolean> {
    const isExe = /\.exe$/i.test(appId);
    // 转义单引号，防止命令注入
    const safeId = appId.replace(/'/g, "''");

    // exe：按 ProcessName 精确比对（不区分大小写）
    // UWP：AppUserModelID 是 appId 的前缀（如 Microsoft.WindowsCalculator_xxx!App）
    const script = isExe
      ? `$n=[System.IO.Path]::GetFileNameWithoutExtension('${safeId}'); ` +
        `@(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -ieq $n }).Count`
      : `@(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.AppUserModelID -and '${safeId}' -like ($_.AppUserModelID + '*') }).Count`;

    try {
      const { stdout } = await execFileP(
        'powershell',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { timeout: 6000 },
      );
      const count = Number(stdout.trim());
      return Number.isFinite(count) && count > 0;
    } catch {
      return false;
    }
  }

  buildSpawnArgs(step: Step, runtime?: ResolvedRuntime, programArgs: string[] = []): { cmd: string; args: string[] } {
    const language = buildLanguageArgs(runtime, programArgs);
    if (language) return language;
    const cmdText = step.command;

    if (step.type === 'script-file') {
      const lower = cmdText.toLowerCase();
      if (lower.endsWith('.ps1')) {
        const ps = which('pwsh') ?? 'powershell';
        return { cmd: ps, args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', cmdText] };
      }
      if (lower.endsWith('.bat') || lower.endsWith('.cmd')) {
        return { cmd: 'cmd', args: ['/c', cmdText] };
      }
      // .sh：必须有 bash（Git Bash / WSL）。缺失时由启动前预检给出明确错误，不在 UI 层静默改写。
      if (lower.endsWith('.sh')) {
        return { cmd: 'bash', args: [cmdText] };
      }
      // 其它（.exe 等）直接执行
      return { cmd: cmdText, args: [] };
    }

    // 内联命令：bash 语法在有 bash 时按 bash 执行，否则交给 cmd（预检已提前拦截）
    if (step.shell === 'powershell') {
      const ps = which('pwsh') ?? 'powershell';
      return { cmd: ps, args: ['-NoProfile', '-Command', cmdText] };
    }
    if (step.shell === 'bash' || step.shell === 'zsh' || step.shell === 'sh') {
      if (which('bash')) return { cmd: 'bash', args: ['-c', cmdText] };
    }
    return { cmd: 'cmd', args: ['/c', cmdText] };
  }
}
