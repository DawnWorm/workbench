import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { SearchCapabilityCheck, SearchCapabilities } from '@workbench/shared';
import { which } from '../services/runtime.detector.js';
import { findEverythingCli, type EverythingCli } from './everything.js';
import type { GuideNoteService } from './guide-notes.service.js';
import type { OcrEngine } from './ocr/types.js';

const execFileP = promisify(execFile);
const CACHE_TTL_MS = 30_000;

type PlatformName = 'mac' | 'win' | 'linux';

/**
 * 平台能力检测（§10.5）：PDF 抽取 / 原生文件名 / OCR 环境前提。
 * 结果缓存 30s；OCR 与原生文件名能力均按本机真实环境检测，并返回前提检查项与攻略 id。
 */
export class CapabilitiesService {
  private cached: { value: SearchCapabilities; at: number } | null = null;

  constructor(
    private readonly deps: {
      platform: PlatformName;
      guides: GuideNoteService;
      ocrEngine?: OcrEngine;
      /** 手动关联的 Everything 路径（Windows） */
      esPath?: () => string | undefined;
      /** 测试用：覆盖 es.exe 探测结果 */
      findCli?: () => EverythingCli | undefined;
    },
  ) {}

  async get(force = false): Promise<SearchCapabilities> {
    const now = Date.now();
    if (!force && this.cached && now - this.cached.at < CACHE_TTL_MS) return this.cached.value;
    const value = await this.detect();
    this.cached = { value, at: now };
    return value;
  }

  private async detect(): Promise<SearchCapabilities> {
    const platform = this.deps.platform;
    const guides = this.deps.guides.guideNoteIds();
    return {
      platform,
      pdf: await this.detectPdf(),
      nativeName: this.detectNativeName(platform, guides),
      ocr: {
        available: Boolean(this.deps.ocrEngine?.available),
        reason: this.deps.ocrEngine?.available
          ? undefined
          : this.deps.ocrEngine?.reason ?? 'OCR 引擎不可用',
        checks: await this.detectOcrChecks(platform, guides),
      },
    };
  }

  private async detectPdf(): Promise<{ available: boolean; reason?: string }> {
    const spec = ['pdfjs-dist', 'legacy', 'build', 'pdf.mjs'].join('/');
    try {
      await import(/* @vite-ignore */ spec);
      return { available: true };
    } catch {
      return { available: false, reason: '未安装 PDF 抽取依赖（pdfjs-dist），PDF 仅按文件名检索' };
    }
  }

  private detectNativeName(
    platform: PlatformName,
    guides: Record<string, string>,
  ): { available: boolean; backend?: string; reason?: string; guideNoteId?: string } {
    if (platform === 'mac') {
      return which('mdfind')
        ? { available: true, backend: 'mdfind' }
        : { available: false, reason: '未检测到 mdfind' };
    }
    if (platform === 'linux') {
      for (const backend of ['plocate', 'tracker3', 'recollq']) {
        if (which(backend)) return { available: true, backend };
      }
      return { available: false, reason: '未检测到 plocate / tracker3 / recollq' };
    }
    if (platform === 'win') {
      const cli = this.deps.findCli ? this.deps.findCli() : findEverythingCli(this.deps.esPath?.());
      if (cli) return { available: true, backend: cli.manual ? 'everything (manual)' : 'everything' };
      return {
        available: false,
        reason: '未检测到 Everything CLI（es.exe）',
        guideNoteId: guides['native.everything'],
      };
    }
    return { available: false };
  }

  private async detectOcrChecks(
    platform: PlatformName,
    guides: Record<string, string>,
  ): Promise<SearchCapabilityCheck[]> {
    if (platform === 'linux') {
      const checks: SearchCapabilityCheck[] = [];
      const tesseract = Boolean(which('tesseract'));
      checks.push({
        key: 'tesseract',
        ok: tesseract,
        detail: tesseract ? '已安装 tesseract' : '未安装 tesseract',
        guideNoteId: guides['ocr.linux-tesseract'],
      });
      let chiSim = false;
      if (tesseract) {
        try {
          const { stdout } = await execFileP('tesseract', ['--list-langs'], { timeout: 3000, windowsHide: true });
          chiSim = /(^|\n)chi_sim(\r?\n|$)/.test(stdout);
        } catch {
          chiSim = false;
        }
      }
      checks.push({
        key: 'chi_sim',
        ok: chiSim,
        detail: chiSim ? '已安装中文语言包 chi_sim' : '缺少中文语言包 chi_sim',
        guideNoteId: guides['ocr.linux-tesseract'],
      });
      const pdftoppm = Boolean(which('pdftoppm'));
      checks.push({
        key: 'pdftoppm',
        ok: pdftoppm,
        detail: pdftoppm ? '已安装 pdftoppm' : '缺少 pdftoppm（poppler-utils）',
        guideNoteId: guides['ocr.linux-pdftoppm'],
      });
      return checks;
    }

    if (platform === 'mac') {
      let version = os.release();
      try {
        const { stdout } = await execFileP('sw_vers', ['-productVersion'], { timeout: 3000, windowsHide: true });
        version = stdout.trim() || version;
      } catch {
        /* 用 Darwin 内核版本兜底 */
      }
      const major = Number(version.split('.')[0]);
      const ok = Number.isFinite(major) && major >= 11;
      return [
        {
          key: 'vision',
          ok,
          detail: ok ? `macOS ${version} 支持 Vision OCR` : `macOS ${version} 过低，建议升级到 11+`,
          guideNoteId: guides['ocr.mac-version'],
        },
      ];
    }

    const engine = this.deps.ocrEngine;
    const ok = Boolean(engine?.available);
    return [
      {
        key: 'win-ocr-lang',
        ok,
        detail: ok ? '已安装中文 OCR 语言包' : engine?.reason ?? '未检测到中文 OCR 语言包',
        guideNoteId: guides['ocr.win-zh'],
      },
    ];
  }
}
