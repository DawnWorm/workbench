import type { OcrEngine } from './types.js';
import { createVisionEngine } from './vision.mac.js';
import { createTesseractEngine } from './tesseract.linux.js';
import { createWindowsEngine } from './winrt.win.js';

export type { OcrEngine, OcrOptions, OcrPage } from './types.js';

/** 按平台创建 OCR 引擎（§10.3）；Windows 使用系统自带的 PDF 渲染与 OCR 能力 */
export function createOcrEngine(input: { platform: 'mac' | 'win' | 'linux'; dataDir: string }): OcrEngine {
  if (input.platform === 'mac') return createVisionEngine(input.dataDir);
  if (input.platform === 'linux') return createTesseractEngine();
  if (input.platform === 'win') return createWindowsEngine(input.dataDir);
  return {
    name: 'none',
    available: false,
    reason: '当前平台未接入 OCR 引擎，扫描件仅按文件名检索',
    recognize: async () => [],
  };
}
