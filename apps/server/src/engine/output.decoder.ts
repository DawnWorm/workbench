/**
 * 子进程输出流式解码。
 *
 * 中文 Windows 下 cmd / Java / Maven 等输出的是 GBK（代码页 936），
 * Node 默认按 UTF-8 解码会得到 U+FFFD 乱码。这里按流式分块判定编码：
 * - 纯 ASCII：两种编码等价，直接透传；
 * - 出现非 ASCII 字节：严格 UTF-8 试探成功则按 UTF-8，否则按 GB18030 解码；
 * - 判定前缓存少量字节，避免多字节字符被分块截断导致误判。
 */
export class OutputDecoder {
  private decided = false;
  private decoder: TextDecoder | undefined;
  private pending: Buffer = Buffer.alloc(0);

  /** 喂入一块原始字节，返回已解码文本（可能为空串） */
  push(chunk: Buffer): string {
    if (this.decided && this.decoder) return this.decoder.decode(chunk, { stream: true });
    this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    if (!this.pending.some((b) => b >= 0x80)) {
      const text = this.pending.toString('latin1');
      this.pending = Buffer.alloc(0);
      return text;
    }
    // 字节太少时等待后续分块，降低多字节字符被截断造成误判的概率
    if (this.pending.length < 16) return '';
    this.decide();
    const text = this.decoder!.decode(this.pending, { stream: true });
    this.pending = Buffer.alloc(0);
    return text;
  }

  /** 进程结束后冲掉残留字节（未判定编码的短输出按 UTF-8/GB18030 回退解码） */
  flush(): string {
    const rest = this.pending;
    this.pending = Buffer.alloc(0);
    if (this.decoder) {
      return (rest.length ? this.decoder.decode(rest, { stream: true }) : '') + this.decoder.decode();
    }
    if (!rest.length) return '';
    const utf8 = rest.toString('utf8');
    if (!utf8.includes('\uFFFD')) return utf8;
    try {
      return new TextDecoder('gb18030').decode(rest);
    } catch {
      return utf8;
    }
  }

  private decide(): void {
    const safe = utf8SafeLength(this.pending);
    if (safe > 0) {
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(this.pending.subarray(0, safe));
        this.decoder = new TextDecoder('utf-8');
        this.decided = true;
        return;
      } catch {
        /* 不是合法 UTF-8，按 GB18030 处理 */
      }
    }
    this.decoder = new TextDecoder('gb18030');
    this.decided = true;
  }
}

/** 找到末尾可能是被截断的多字节序列时的最长合法 UTF-8 前缀长度；非法返回 0 */
function utf8SafeLength(buf: Buffer): number {
  for (let cut = 0; cut <= Math.min(3, buf.length - 1); cut += 1) {
    const len = buf.length - cut;
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, len));
      return len;
    } catch {
      /* 继续回退尾部字节重试 */
    }
  }
  return 0;
}
