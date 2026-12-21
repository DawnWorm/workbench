/** OCR 引擎抽象（§10.3）：仅调用本机能力，不上传、不消耗 token。 */

export interface OcrPage {
  page: number;
  text: string;
  confidence?: number;
}

export interface OcrOptions {
  maxPages: number;
  /** 语言列表，默认中文简体 + 繁体 + 英文 */
  languages?: string[];
  timeoutMs?: number;
}

export interface OcrEngine {
  readonly name: 'vision' | 'tesseract' | 'windows' | 'none';
  readonly available: boolean;
  /** 不可用原因（available=false 时展示） */
  readonly reason?: string;
  recognize(file: string, options: OcrOptions): Promise<OcrPage[]>;
}
