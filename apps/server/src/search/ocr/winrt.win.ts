import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { which } from '../../services/runtime.detector.js';
import type { OcrEngine, OcrOptions, OcrPage } from './types.js';

const execFileP = promisify(execFile);

/**
 * Windows OCR 辅助脚本：Windows.Data.Pdf 渲染 + Windows.Media.Ocr 识别。
 * 固定用 Windows PowerShell 5.1 执行（WinRT 投影在 pwsh 中不稳定）。
 * 每页输出一行 JSON：{"page":1,"text":"..."}。
 */
const WIN_OCR_SCRIPT = String.raw`param([switch]$Check, [string]$Path, [int]$MaxPages = 30)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime

[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.FileAccessMode,Windows.Storage,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null
[Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime] | Out-Null
[Windows.Data.Pdf.PdfPageRenderOptions,Windows.Data.Pdf,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapTransform,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapPixelFormat,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapAlphaMode,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.ExifOrientationMode,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.ColorManagementMode,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
[Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime] | Out-Null

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*'
})[0]
$asTaskAction = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'
})[0]

function Await($operation, [Type]$type) {
  $task = $asTaskGeneric.MakeGenericMethod($type).Invoke($null, @($operation))
  $task.Wait(-1) | Out-Null
  return $task.Result
}

function AwaitAction($action) {
  $task = $asTaskAction.Invoke($null, @($action))
  $task.Wait(-1) | Out-Null
}

$languages = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag })

if ($Check) {
  $hasChinese = @($languages | Where-Object { $_ -match '^zh-(Hans|Hant)' }).Count -gt 0
  @{ ok = $hasChinese; languages = $languages } | ConvertTo-Json -Compress
  exit 0
}

if (-not $Path) { throw 'usage: ocr-win.ps1 -Path <file> [-MaxPages 30]' }
if (-not @($languages | Where-Object { $_ -match '^zh-(Hans|Hant)' }).Count) {
  throw '未检测到中文 OCR 语言包'
}

$language = $null
foreach ($tag in @('zh-Hans-CN', 'zh-Hant-TW', 'zh-Hans', 'zh-Hant')) {
  if ($languages -contains $tag) {
    $language = [Windows.Globalization.Language]::new($tag)
    break
  }
}
$engine = if ($language) {
  [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
} else {
  [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
}
if (-not $engine) { throw '无法创建 Windows OCR 引擎' }
$maxDimension = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension

function Get-OcrText($decoder) {
  if ($decoder.PixelWidth -gt $maxDimension -or $decoder.PixelHeight -gt $maxDimension) {
    $scale = [Math]::Min($maxDimension / $decoder.PixelWidth, $maxDimension / $decoder.PixelHeight)
    $transform = New-Object Windows.Graphics.Imaging.BitmapTransform
    $transform.ScaledWidth = [uint32][Math]::Max(1, [Math]::Floor($decoder.PixelWidth * $scale))
    $transform.ScaledHeight = [uint32][Math]::Max(1, [Math]::Floor($decoder.PixelHeight * $scale))
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync(
      [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,
      [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied,
      $transform,
      [Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation,
      [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])
  } else {
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  }
  $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  if ($null -eq $result.Text) { return '' }
  return $result.Text
}

$extension = [System.IO.Path]::GetExtension($Path).ToLowerInvariant()
if ($extension -eq '.pdf') {
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Path)) ([Windows.Storage.StorageFile])
  $document = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
  $count = [Math]::Min($document.PageCount, $MaxPages)
  for ($i = 0; $i -lt $count; $i++) {
    $page = $document.GetPage($i)
    $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
    $options = New-Object Windows.Data.Pdf.PdfPageRenderOptions
    $options.DestinationWidth = [uint32][Math]::Max(1, [Math]::Floor($page.Size.Width * 2))
    $options.DestinationHeight = [uint32][Math]::Max(1, [Math]::Floor($page.Size.Height * 2))
    AwaitAction ($page.RenderToStreamAsync($stream, $options))
    $stream.Seek(0)
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $text = Get-OcrText $decoder
    @{ page = $i + 1; text = $text } | ConvertTo-Json -Compress
    $stream.Dispose()
    $page.Dispose()
  }
} else {
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Path)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $text = Get-OcrText $decoder
  @{ page = 1; text = $text } | ConvertTo-Json -Compress
  $stream.Dispose()
}
`;

interface CheckResult {
  ok?: boolean;
  languages?: string[];
}

function resolvePowershell(): string | undefined {
  const found = which('powershell');
  if (found) return found;
  const fallback = path.join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  return fs.existsSync(fallback) ? fallback : undefined;
}

/** Windows 本机 OCR：首次访问时探测可用性并缓存，识别时调用 PowerShell 辅助脚本 */
export function createWindowsEngine(dataDir: string): OcrEngine {
  const powershell = resolvePowershell();
  const dir = path.join(dataDir, 'ocr');
  const scriptPath = path.join(dir, 'ocr-win.ps1');
  let probed = false;
  let available = false;
  let reason: string | undefined;

  const ensureScript = (): void => {
    fs.mkdirSync(dir, { recursive: true });
    // Windows PowerShell 5.1 无 BOM 时按 ANSI 读取 .ps1，中文会乱码并导致解析失败
    const desired = `\uFEFF${WIN_OCR_SCRIPT}`;
    let current = '';
    try {
      current = fs.readFileSync(scriptPath, 'utf8');
    } catch {
      /* 首次写入 */
    }
    if (current !== desired) fs.writeFileSync(scriptPath, desired, 'utf8');
  };

  const probe = (): void => {
    if (probed) return;
    probed = true;
    if (!powershell) {
      reason = '未检测到 Windows PowerShell';
      return;
    }
    try {
      ensureScript();
      const result = spawnSync(
        powershell,
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Check'],
        { timeout: 15_000, windowsHide: true, encoding: 'utf8' },
      );
      if (result.error) {
        reason = `Windows OCR 能力探测失败：${result.error.message}`;
        return;
      }
      const stdout = (result.stdout ?? '').replace(/^\uFEFF/, '').trim();
      const lastLine = stdout.split(/\r?\n/).pop() ?? '';
      let parsed: CheckResult | undefined;
      try {
        parsed = lastLine ? (JSON.parse(lastLine) as CheckResult) : undefined;
      } catch {
        parsed = undefined;
      }
      if (result.status !== 0 || !parsed) {
        const detail = (result.stderr ?? '').trim().split(/\r?\n/)[0];
        reason = detail || 'Windows OCR 能力探测失败';
        return;
      }
      const languages = Array.isArray(parsed.languages) ? parsed.languages : [];
      const hasChinese = languages.some((tag) => /^zh-(Hans|Hant)/i.test(tag));
      available = parsed.ok === true && hasChinese;
      if (!available) {
        reason = languages.length
          ? `未检测到中文 OCR 语言包（已安装：${languages.join(', ')}）`
          : '未检测到中文 OCR 语言包';
      }
    } catch (err) {
      reason = `Windows OCR 能力探测失败：${(err as Error).message}`;
    }
  };

  return {
    name: 'windows',
    get available() {
      probe();
      return available;
    },
    get reason() {
      probe();
      return reason;
    },
    async recognize(file: string, options: OcrOptions): Promise<OcrPage[]> {
      probe();
      if (!available) throw new Error(reason ?? 'Windows OCR 不可用');
      ensureScript();
      const { stdout } = await execFileP(
        powershell as string,
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, file, String(options.maxPages)],
        {
          timeout: options.timeoutMs ?? 120_000,
          maxBuffer: 32 * 1024 * 1024,
          windowsHide: true,
          encoding: 'utf8',
        },
      );
      const pages: OcrPage[] = [];
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const row = JSON.parse(trimmed) as { page?: number; text?: string };
          if (typeof row.page === 'number') pages.push({ page: row.page, text: row.text ?? '' });
        } catch {
          /* 忽略非 JSON 输出 */
        }
      }
      return pages;
    },
  };
}
