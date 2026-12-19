import type { SearchIndexConfig, SearchTypeGroup } from '@workbench/shared';
import { extractTextFile, type ExtractResult } from './text.js';
import { extractOfficeFile } from './office.js';
import { extractPdfFile } from './pdf.js';

export type { ExtractResult };

/** 当前已接入的抽取器类型（S11 扩展 image+OCR） */
const EXTRACTABLE: ReadonlySet<SearchTypeGroup> = new Set<SearchTypeGroup>(['text', 'code', 'pdf', 'office']);

export function isExtractable(kind: SearchTypeGroup): boolean {
  return EXTRACTABLE.has(kind);
}

/** 按类型分发抽取器；未接入的类型标记 skipped（不参与索引） */
export async function extractByKind(
  kind: SearchTypeGroup,
  file: string,
  limits: SearchIndexConfig,
): Promise<ExtractResult> {
  if (!isExtractable(kind)) {
    return { text: '', state: 'skipped', error: '该类型暂未启用内容抽取' };
  }
  if (kind === 'pdf') {
    const result = await extractPdfFile(file, limits.maxDocBytes);
    // 无文字层且开启 OCR：标记待识别，交由 OCR 队列（引擎不可用时保留，仅文件名检索）
    if (result.state === 'no_text' && limits.ocr) {
      return { text: '', state: 'ocr_pending', error: result.error };
    }
    return result;
  }
  if (kind === 'office') return extractOfficeFile(file, limits.maxDocBytes);
  return extractTextFile(file, limits.maxTextBytes);
}
