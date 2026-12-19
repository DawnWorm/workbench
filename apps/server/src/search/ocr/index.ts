import type { OcrEngine } from './types.js';
import { createVisionEngine } from './vision.mac.js';
import { createTesseractEngine } from './tesseract.linux.js';

export type { OcrEngine, OcrOptions, OcrPage } from './types.js';

/** 按平台创建 OCR 引擎（§10.3）；Windows 本版本不可用 */
export function createOcrEngine(input: { platform: 'mac' | 'win' | 'linux'; dataDir: string }): OcrEngine {
  if (input.platform === 'mac') return createVisionEngine(input.dataDir);
  if (input.platform === 'linux') return createTesseractEngine();
  return {
    name: 'none',
    available: false,
    reason: 'Windows OCR 暂未启用，扫描件仅按文件名检索',
    recognize: async () => [],
  };
}
