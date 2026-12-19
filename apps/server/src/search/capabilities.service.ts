import os from 'node:os';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { SearchCapabilityCheck, SearchCapabilities } from '@workbench/shared';
import { which } from '../services/runtime.detector.js';
import type { GuideNoteService } from './guide-notes.service.js';
import type { OcrEngine } from './ocr/types.js';

const execFileP = promisify(execFile);
const CACHE_TTL_MS = 30_000;

type PlatformName = 'mac' | 'win' | 'linux';

/**
 * 平台能力检测（§10.5）：PDF 抽取 / 原生文件名 / OCR 环境前提。
 * 结果缓存 30s；OCR 引擎本版本未接入，`ocr.available` 恒为 false，但会返回各前提检查项与攻略 id。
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
      nativeName: this.detectNativeName(platform),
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

  private detectNativeName(platform: PlatformName): { available: boolean; backend?: string } {
    if (platform === 'mac') {
      return which('mdfind') ? { available: true, backend: 'mdfind' } : { available: false };
    }
    if (platform === 'linux') {
      for (const backend of ['plocate', 'tracker3', 'recollq']) {
        if (which(backend)) return { available: true, backend };
      }
      return { available: false };
    }
    if (platform === 'win') {
      const manual = this.deps.esPath?.()?.trim();
      if (manual && fs.existsSync(manual)) return { available: true, backend: 'everything (manual)' };
      return which('es') ? { available: true, backend: 'everything' } : { available: false };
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

    return [
      {
        key: 'win-ocr-lang',
        ok: false,
        detail: '请在系统设置中确认已安装中文 OCR 语言包',
        guideNoteId: guides['ocr.win-zh'],
      },
    ];
  }
}
