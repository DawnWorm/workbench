import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { which } from '../../services/runtime.detector.js';
import type { OcrEngine, OcrOptions, OcrPage } from './types.js';

const execFileP = promisify(execFile);
const LANGS = 'chi_sim+eng';

/** Linux OCR：pdftoppm 渲染 PDF → tesseract 逐页识别；图片直接 tesseract */
export function createTesseractEngine(): OcrEngine {
  const tesseract = which('tesseract');
  const pdftoppm = which('pdftoppm');
  if (!tesseract) {
    return {
      name: 'tesseract',
      available: false,
      reason: '未安装 tesseract',
      recognize: async () => [],
    };
  }

  const runTesseract = async (file: string, timeoutMs: number): Promise<string> => {
    const { stdout } = await execFileP(tesseract, [file, 'stdout', '-l', LANGS], {
      timeout: timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout;
  };

  return {
    name: 'tesseract',
    available: true,
    async recognize(file: string, options: OcrOptions): Promise<OcrPage[]> {
      const timeoutMs = options.timeoutMs ?? 120_000;
      const ext = path.extname(file).toLowerCase();
      if (ext !== '.pdf') {
        const text = await runTesseract(file, timeoutMs);
        return [{ page: 1, text: text.trim() }];
      }

      if (!pdftoppm) throw new Error('缺少 pdftoppm（poppler-utils），无法渲染 PDF');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-ocr-'));
      try {
        const prefix = path.join(dir, 'page');
        await execFileP(
          pdftoppm,
          ['-png', '-r', '150', '-f', '1', '-l', String(options.maxPages), file, prefix],
          { timeout: timeoutMs, windowsHide: true },
        );
        const images = fs
          .readdirSync(dir)
          .filter((name) => name.endsWith('.png'))
          .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        const pages: OcrPage[] = [];
        for (let i = 0; i < images.length; i++) {
          const text = await runTesseract(path.join(dir, images[i]), timeoutMs);
          pages.push({ page: i + 1, text: text.trim() });
        }
        return pages;
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
