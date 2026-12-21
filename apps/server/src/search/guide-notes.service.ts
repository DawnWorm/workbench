import { v4 as uuid } from 'uuid';
import type { NoteFileService } from '../services/note.file.service.js';
import type { NoteMeta, Store } from '../store/store.js';

/**
 * 内置攻略笔记（§10.5）：在「workbench 环境准备」笔记本中按平台幂等创建 OCR / PDF 安装攻略。
 * 只创建当前平台需要的攻略；其它平台的历史内置笔记会被清理，避免随包堆积、被用户误删。
 * 不覆盖用户改动；正文为普通可执行笔记（复用 wb-exec 条件块）。
 */

const NOTEBOOK_KEY = 'env-setup';
const NOTEBOOK_NAME = 'workbench环境准备';

/** 攻略所属平台；只在对应平台随包创建 */
type GuidePlatform = 'win' | 'mac' | 'linux';

interface GuideDef {
  key: string;
  platform: GuidePlatform;
  title: string;
  description: string;
  body: string;
}

const line = (...parts: string[]): string => parts.join('\n');

/**
 * Everything 安装攻略脚本：外层自提权 + 日志回读；内层检查 Everything / es.exe，
 * 缺失时下载官方安装包与 ES 压缩包并安装到 Everything 安装目录。
 */
const EVERYTHING_GUIDE_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$log = Join-Path $env:TEMP 'workbench-everything-install.log'
$inner = @'
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$log = Join-Path $env:TEMP 'workbench-everything-install.log'
function Write-Step([string]$message) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $message
  Write-Host $line
  Add-Content -LiteralPath $log -Value $line -Encoding UTF8
}
function Find-Everything {
  $candidates = @()
  $candidates += Join-Path $env:ProgramFiles 'Everything\Everything.exe'
  $x86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
  if ($x86) { $candidates += Join-Path $x86 'Everything\Everything.exe' }
  if ($env:LOCALAPPDATA) { $candidates += Join-Path $env:LOCALAPPDATA 'Programs\Everything\Everything.exe' }
  foreach ($path in $candidates) {
    if (Test-Path -LiteralPath $path) { return $path }
  }
  $roots = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
  )
  foreach ($root in $roots) {
    $item = Get-ItemProperty -Path $root -ErrorAction SilentlyContinue |
      Where-Object { $_.DisplayName -like 'Everything*' } | Select-Object -First 1
    if ($item -and $item.DisplayIcon) {
      $icon = ($item.DisplayIcon -split ',')[0].Trim('"')
      if (Test-Path -LiteralPath $icon) { return $icon }
    }
  }
  return $null
}
try {
  if (Test-Path -LiteralPath $log) { Remove-Item -LiteralPath $log -Force }
  Write-Step '检查 Everything 是否已安装...'
  $everything = Find-Everything
  if (-not $everything) {
    Write-Step '未检测到 Everything，开始下载安装包...'
    $installer = Join-Path $env:TEMP 'Everything-Setup.exe'
    Invoke-WebRequest -Uri 'https://www.voidtools.com/Everything-1.4.1.1032.x64-Setup.exe' -OutFile $installer
    Write-Step '静默安装 Everything（需要管理员权限）...'
    $p = Start-Process -FilePath $installer -ArgumentList '/S' -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "Everything 安装程序退出码 $($p.ExitCode)" }
    Start-Sleep -Seconds 2
    $everything = Find-Everything
    if (-not $everything) { throw '安装后仍未检测到 Everything.exe' }
  }
  Write-Step "Everything 已安装：$everything"
  $installDir = Split-Path -Parent $everything
  $es = Join-Path $installDir 'es.exe'
  if (-not (Test-Path -LiteralPath $es)) {
    $cmd = Get-Command es -ErrorAction SilentlyContinue
    if ($cmd) { $es = $cmd.Source }
  }
  if (-not (Test-Path -LiteralPath $es)) {
    Write-Step '未检测到 es.exe，开始下载 Everything 命令行接口...'
    $zip = Join-Path $env:TEMP 'ES-x64.zip'
    Invoke-WebRequest -Uri 'https://www.voidtools.com/ES-1.1.1.40.x64.zip' -OutFile $zip
    Write-Step "解压 es.exe 到 $installDir ..."
    Expand-Archive -LiteralPath $zip -DestinationPath $installDir -Force
    $es = Join-Path $installDir 'es.exe'
    if (-not (Test-Path -LiteralPath $es)) { throw '解压后仍未找到 es.exe' }
  }
  $version = & $es -version
  if ($LASTEXITCODE -ne 0) { throw "es.exe 运行失败，退出码 $LASTEXITCODE" }
  Write-Step "es.exe 已就绪：$es"
  Write-Step "版本：$version"
  Write-Step '请回到工作台：设置 → 查找与索引 → Everything 程序关联，填入上面的 es.exe 路径并点击「保存并检测」。'
  exit 0
} catch {
  Write-Step ("失败：" + $_.Exception.Message)
  exit 1
}
'@
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Remove-Item -LiteralPath $log -ErrorAction SilentlyContinue
  $tmp = Join-Path $env:TEMP 'workbench-everything-install.ps1'
  Set-Content -LiteralPath $tmp -Value $inner -Encoding UTF8
  try {
    $p = Start-Process powershell -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',$tmp
  } catch {
    Write-Error "已取消管理员授权：$($_.Exception.Message)"
    exit 1
  }
  if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log }
  exit $p.ExitCode
}
Invoke-Expression $inner`;

const EVERYTHING_GUIDE_BODY = [
  '# 安装 Everything 与命令行接口（Windows）',
  '',
  '工作台的「原生文件名搜索」使用 Everything 的命令行接口 `es.exe`。如果能力检测提示不可用，按下面步骤修复。',
  '',
  '脚本会自动完成：',
  '1. 检查 Everything 是否已安装；未安装则下载并静默安装。',
  '2. 检查 `es.exe` 是否存在；不存在则下载并解压到 Everything 安装目录。',
  '3. 输出 `es.exe` 的最终路径与版本。',
  '',
  '**权限与注意事项**',
  '- 安装到 `C:\\Program Files` 需要管理员权限，脚本会弹出 UAC 授权窗口，请选择「是」。',
  '- 如果公司安全策略拦截下载或安装，请手动从 voidtools 官网下载安装包与 ES 压缩包。',
  '- `es.exe` 依赖 Everything 正在运行（或 Everything 服务已启动），否则查询会失败。',
  '- 安装完成后回到「设置 → 查找与索引」点击「重新检测」；如仍未识别，把上面输出的 `es.exe` 路径填入「Everything 程序关联」并保存。',
  '',
  '<!-- wb-exec id=win-everything condition=platform:win lang=shell -->',
  '```powershell',
  EVERYTHING_GUIDE_SCRIPT,
  '```',
  '',
  '手动下载地址：',
  '- Everything：https://www.voidtools.com/Everything-1.4.1.1032.x64-Setup.exe',
  '- ES：https://www.voidtools.com/ES-1.1.1.40.x64.zip',
].join('\n');

const GUIDES: GuideDef[] = [
  {
    key: 'ocr.linux-tesseract',
    platform: 'linux',
    title: '安装 Tesseract OCR（Linux）',
    description: '扫描版 PDF 与图片文字识别依赖本机 tesseract 中文语言包与 pdftoppm。',
    body: line(
      '# 安装 Tesseract OCR（Linux）',
      '',
      '扫描版 PDF 与图片文字识别依赖本机的 `tesseract` 中文语言包 `chi_sim` 与 `pdftoppm`。',
      '未安装不影响基础检索与文件名搜索，只是扫描件暂时搜不到正文。执行需要 sudo 权限与网络。',
      '',
      '<!-- wb-exec id=linux-ocr condition=platform:linux lang=shell -->',
      '```shell',
      'if command -v apt-get >/dev/null 2>&1; then',
      '  sudo apt-get update && sudo apt-get install -y tesseract-ocr tesseract-ocr-chi-sim poppler-utils',
      'elif command -v dnf >/dev/null 2>&1; then',
      '  sudo dnf install -y tesseract tesseract-langpack-chi_sim poppler-utils',
      'elif command -v pacman >/dev/null 2>&1; then',
      '  sudo pacman -S --noconfirm tesseract tesseract-data-chi_sim poppler',
      'fi',
      '```',
      '',
      '安装完成后回到「设置 → 查找与索引」点击「重新检测」。',
    ),
  },
  {
    key: 'ocr.linux-pdftoppm',
    platform: 'linux',
    title: '安装 PDF 渲染工具（Linux）',
    description: 'OCR 前需要把 PDF 页面渲染为图片，依赖 poppler-utils 提供的 pdftoppm。',
    body: line(
      '# 安装 PDF 渲染工具（Linux）',
      '',
      'OCR 前需要把 PDF 页面渲染为图片，依赖 `poppler-utils` 提供的 `pdftoppm`。',
      '',
      '<!-- wb-exec id=linux-pdftoppm condition=platform:linux lang=shell -->',
      '```shell',
      'if command -v apt-get >/dev/null 2>&1; then',
      '  sudo apt-get install -y poppler-utils',
      'elif command -v dnf >/dev/null 2>&1; then',
      '  sudo dnf install -y poppler-utils',
      'elif command -v pacman >/dev/null 2>&1; then',
      '  sudo pacman -S --noconfirm poppler',
      'fi',
      '```',
      '',
      '安装完成后回到「设置 → 查找与索引」点击「重新检测」。',
    ),
  },
  {
    key: 'ocr.win-zh',
    platform: 'win',
    title: '安装中文 OCR 语言包（Windows）',
    description: 'Windows OCR 需要系统已安装中文识别语言包。',
    body: line(
      '# 安装中文 OCR 语言包（Windows）',
      '',
      'Windows OCR 依赖系统语言包中的「光学字符识别」能力。',
      '也可以打开：设置 → 时间和语言 → 语言和区域 → 中文 → 勾选「光学字符识别」。',
      '',
      '<!-- wb-exec id=win-ocr condition=platform:win lang=shell -->',
      '```powershell',
      '$ErrorActionPreference = \'Stop\'',
      '$cap = \'Language.OCR~~~zh-CN~0.0.1.0\'',
      '$log = Join-Path $env:TEMP \'workbench-ocr-install.log\'',
      '$inner = "`$ErrorActionPreference=\'Stop\'; try { Add-WindowsCapability -Online -Name \'$cap\' | Out-String | Out-File -FilePath \'$log\' -Encoding utf8; exit 0 } catch { `$_ | Out-String | Out-File -FilePath \'$log\' -Encoding utf8; exit 1 }"',
      'try {',
      '  $p = Start-Process powershell -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList \'-NoProfile\', \'-Command\', $inner',
      '  if (Test-Path $log) { Get-Content $log }',
      '  exit $p.ExitCode',
      '} catch {',
      '  Write-Error $_',
      '  exit 1',
      '}',
      '```',
      '',
      '执行时会弹出 UAC 授权窗口，请选择「是」。已安装时会直接返回成功。安装完成后回到「设置 → 查找与索引」点击「重新检测」。',
    ),
  },
  {
    key: 'native.everything',
    platform: 'win',
    title: '安装 Everything 与命令行接口（Windows）',
    description: 'Windows 原生文件名搜索依赖 Everything 命令行 es.exe；未安装时按本攻略修复。',
    body: EVERYTHING_GUIDE_BODY,
  },
  {
    key: 'ocr.mac-version',
    platform: 'mac',
    title: '启用 Vision OCR（macOS）',
    description: 'macOS 的 Vision 文字识别需要 macOS 11 及以上。',
    body: line(
      '# 启用 Vision OCR（macOS）',
      '',
      'macOS 使用系统内置的 Vision 文字识别能力，无需额外安装。',
      '中文识别建议 macOS 11 及以上，macOS 13 及以上准确度更好。',
      '',
      '升级方式：系统设置 → 通用 → 软件更新。',
      '',
      '> 本条仅作说明，不提供自动执行命令。',
    ),
  },
];

export class GuideNoteService {
  constructor(
    private readonly deps: {
      store: Store;
      files: NoteFileService;
      platform: GuidePlatform;
    },
  ) {}

  /** 幂等种子：只创建当前平台的攻略；清理其它平台的历史内置笔记，不覆盖用户改动 */
  ensure(): void {
    const notebook = this.ensureNotebook();
    for (const guide of GUIDES) {
      if (guide.platform !== this.deps.platform) {
        this.removeBuiltin(guide.key);
        continue;
      }
      if (this.deps.store.findNoteByBuiltinKey(guide.key)) continue;
      const id = uuid();
      const now = Date.now();
      const file = this.deps.files.fileOf(guide.title, id);
      this.deps.files.write(file, guide.body);
      const meta: NoteMeta = {
        id,
        name: guide.title,
        description: guide.description,
        file,
        favorite: false,
        pinned: false,
        notebookId: notebook?.id,
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
        executable: true,
      };
      this.deps.store.createBuiltinNote(meta, guide.key);
    }
  }

  /** 删除某内置键下的全部笔记（含正文文件），仅用于清理其它平台的历史种子 */
  private removeBuiltin(key: string): void {
    for (const note of this.deps.store.listNotesByBuiltinKey(key)) {
      this.deps.files.remove(note.file);
      this.deps.store.deleteNote(note.id);
    }
  }

  private ensureNotebook(): { id: string } | undefined {
    const builtin = this.deps.store.findNotebookByBuiltinKey(NOTEBOOK_KEY);
    if (builtin) {
      // 内置笔记本随版本更名（旧名「环境准备」→「workbench环境准备」）
      if (builtin.name !== NOTEBOOK_NAME) {
        this.deps.store.updateNotebook({ ...builtin, name: NOTEBOOK_NAME, updatedAt: Date.now() });
      }
      return builtin;
    }
    const sameName = this.deps.store.findNotebookByName(NOTEBOOK_NAME);
    if (sameName) return sameName;
    const now = Date.now();
    const notebook = {
      id: uuid(),
      name: NOTEBOOK_NAME,
      sortOrder: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.deps.store.createBuiltinNotebook(notebook, NOTEBOOK_KEY);
    return notebook;
  }

  noteId(key: string): string | undefined {
    return this.deps.store.findNoteByBuiltinKey(key)?.id;
  }

  guideNoteIds(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const guide of GUIDES) {
      const id = this.noteId(guide.key);
      if (id) out[guide.key] = id;
    }
    return out;
  }
}
