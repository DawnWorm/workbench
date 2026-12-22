import fs from 'node:fs';
import path from 'node:path';
import type { OpenTimingEvent } from './open.service.js';

/**
 * 打开链路耗时日志：按日 JSONL 落盘（`<root>/YYYY-MM-DD.log`）。
 * 写盘失败静默，与搜索日志一致，不影响主流程。
 */
export class OpenTimingLogger {
  constructor(private readonly root: string) {}

  log(event: OpenTimingEvent): void {
    try {
      fs.mkdirSync(this.root, { recursive: true });
      const day = new Date().toISOString().slice(0, 10);
      const line = `${JSON.stringify({ ts: new Date().toISOString(), ...event })}\n`;
      fs.appendFileSync(path.join(this.root, `${day}.log`), line, 'utf8');
    } catch {
      /* 忽略日志失败 */
    }
  }
}
