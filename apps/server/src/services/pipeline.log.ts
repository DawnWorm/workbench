import fs from 'node:fs';
import path from 'node:path';

/**
 * 流水线执行日志落盘。
 *
 * 路径规则：`<logRoot>/<runId>/<stepIndex>-<scriptIndex>.log`
 * - 日志体量不可控，故落独立文件，DB 只存路径（对齐会话索引表先例）。
 * - 单脚本日志超过 2MB 后停止追加并标记 truncated，避免磁盘被写爆。
 */

/** 单脚本日志上限：2MB */
export const MAX_LOG_BYTES = 2 * 1024 * 1024;

/** 某次运行的日志目录 */
export function runLogDir(logRoot: string, runId: string): string {
  return path.join(logRoot, runId);
}

/** 单脚本日志文件绝对路径 */
export function scriptLogPath(
  logRoot: string,
  runId: string,
  stepIndex: number,
  scriptIndex: number,
): string {
  return path.join(runLogDir(logRoot, runId), `${stepIndex}-${scriptIndex}.log`);
}

/**
 * 带 2MB 上限的追加写入器。
 * 超过上限后停止写入并置 truncated=true，由读取侧展示「日志已截断」。
 */
export class PipelineLogWriter {
  private size = 0;
  private truncatedFlag = false;
  private stream: fs.WriteStream | undefined;

  constructor(readonly filePath: string) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this.stream = fs.createWriteStream(filePath, { flags: 'a' });
  }

  get truncated(): boolean {
    return this.truncatedFlag;
  }

  append(chunk: string): void {
    if (this.truncatedFlag || !this.stream) return;
    const bytes = Buffer.byteLength(chunk, 'utf8');
    if (this.size + bytes > MAX_LOG_BYTES) {
      this.truncatedFlag = true;
      this.stream.end();
      this.stream = undefined;
      return;
    }
    this.size += bytes;
    this.stream.write(chunk);
  }

  close(): void {
    this.stream?.end();
    this.stream = undefined;
  }
}

/**
 * 按路径读取日志。文件不存在或读取失败返回 `{ log: '', truncated: true }`，不抛异常。
 * 读取上限同样为 2MB，避免一次性把超大文件读进内存。
 */
export function readScriptLog(filePath: string): { log: string; truncated: boolean } {
  try {
    const stat = fs.statSync(filePath);
    const truncated = stat.size > MAX_LOG_BYTES;
    const len = Math.min(stat.size, MAX_LOG_BYTES);
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, 0);
      return { log: buf.toString('utf8'), truncated };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { log: '', truncated: true };
  }
}
