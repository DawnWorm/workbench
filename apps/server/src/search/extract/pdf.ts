import fs from 'node:fs/promises';
import type { ExtractResult } from './text.js';

/**
 * PDF 抽取（§10.1）：文字层用 pdfjs-dist 逐页 `getTextContent()`。
 * pdfjs-dist 为可选依赖：未安装时返回 failed + 明确原因（PDF 降级为仅文件名命中）。
 */

/** 动态加载可选依赖；用变量拼接避免打包器/TS 在未安装时静态解析失败 */
async function loadPdfJs(): Promise<{ getDocument: (opts: unknown) => PdfLoadingTask } | null> {
  const spec = ['pdfjs-dist', 'legacy', 'build', 'pdf.mjs'].join('/');
  try {
    return (await import(/* @vite-ignore */ spec)) as unknown as {
      getDocument: (opts: unknown) => PdfLoadingTask;
    };
  } catch {
    return null;
  }
}

interface PdfTextItem {
  str?: string;
}

interface PdfPage {
  getTextContent: () => Promise<{ items: PdfTextItem[] }>;
}

interface PdfDocument {
  numPages: number;
  getPage: (page: number) => Promise<PdfPage>;
}

interface PdfLoadingTask {
  promise: Promise<PdfDocument>;
  destroy: () => Promise<void>;
}

export async function extractPdfFile(file: string, maxBytes: number): Promise<ExtractResult> {
  let size: number;
  try {
    size = (await fs.stat(file)).size;
  } catch {
    return { text: '', state: 'failed', error: '无法读取文件' };
  }
  if (size > maxBytes) return { text: '', state: 'skipped', error: '超过单文件上限' };

  let buf: Buffer;
  try {
    buf = await fs.readFile(file);
  } catch {
    return { text: '', state: 'failed', error: '读取失败' };
  }

  const pdfjs = await loadPdfJs();
  if (!pdfjs) {
    return { text: '', state: 'failed', error: '未安装 PDF 抽取依赖（pdfjs-dist），PDF 仅按文件名检索' };
  }

  let doc: PdfDocument | null = null;
  let loadingTask: PdfLoadingTask | null = null;
  try {
    loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buf),
      useSystemFonts: false,
      isEvalSupported: false,
      disableFontFace: true,
    });
    doc = await loadingTask.promise;
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const line = content.items.map((item) => (typeof item.str === 'string' ? item.str : '')).join(' ');
      if (line.trim()) pages.push(line);
    }
    const text = pages.join('\n').replace(/[ \t]+/g, ' ').trim();
    if (!text) return { text: '', state: 'no_text', error: 'PDF 无文字层（可能为扫描件）' };
    return { text, state: 'indexed' };
  } catch (err) {
    return { text: '', state: 'failed', error: `PDF 解析失败：${(err as Error).message}` };
  } finally {
    // v6 起销毁句柄在 loadingTask 上（PDFDocumentProxy 无 destroy）
    await loadingTask?.destroy().catch(() => {});
  }
}
