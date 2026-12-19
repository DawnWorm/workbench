import fs from 'node:fs';
import path from 'node:path';

export interface SearchLogEntry {
  q: string;
  quoted: boolean;
  advanced: boolean;
  hits: { workbench: number; apps: number; filesName: number; filesContent: number; ocr: number };
  flags: { degradedNameOnly: boolean; timedOut: boolean; indexError: boolean; truncated: boolean };
  total: number;
}

/**
 * 检索日志（§12.1）：`logs/search/YYYY-MM-DD.log`，JSONL，异步写、失败不影响检索。
 * 只记录查询词、命中数与降级状态，**不记录正文片段**。
 */
export class SearchLogger {
  constructor(private readonly root: string) {}

  log(entry: SearchLogEntry): void {
    const now = new Date();
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const line = `${JSON.stringify({ ts: now.toISOString(), ...entry })}\n`;
    try {
      fs.mkdirSync(this.root, { recursive: true });
      fs.appendFile(path.join(this.root, `${day}.log`), line, () => {
        /* 忽略写入失败 */
      });
    } catch {
      /* 日志失败不影响检索 */
    }
  }
}
