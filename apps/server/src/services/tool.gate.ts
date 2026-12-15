/**
 * 工具执行全局闸门（FIFO 信号量）。
 *
 * 目的：把"同时启动多少工具"收敛到服务端单点控制，避免批量执行时瞬时
 * spawn 大量进程（如同时编译多个前端）造成资源紧张。单点点击与批量执行
 * 共用同一闸门，多页面同时操作也受同一上限约束。
 */
export class ToolExecutionGate {
  private activeCount = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  /** 当前正在执行的数量 */
  get active(): number {
    return this.activeCount;
  }

  /** 当前排队等待的数量 */
  get waiting(): number {
    return this.waiters.length;
  }

  /** 获取一个执行许可；无空位时按 FIFO 排队 */
  async acquire(): Promise<void> {
    if (this.activeCount < this.limit) {
      this.activeCount += 1;
      return;
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
    this.activeCount += 1;
  }

  /** 释放许可并唤醒下一个等待者 */
  release(): void {
    if (this.activeCount > 0) this.activeCount -= 1;
    const next = this.waiters.shift();
    if (next) next();
  }
}
