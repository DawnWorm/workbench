import { EventEmitter } from 'node:events';
import { v4 as uuid } from 'uuid';
import type { Tool, ToolBatchItem, ToolBatchProgress, ToolBatchStartResult } from '@workbench/shared';
import { AppError } from '../errors.js';
import type { ToolService } from './tool.service.js';
import type { ToolExecutor } from './tool.executor.js';

interface BatchState {
  id: string;
  /** 本批总项数（去重、跳过后的入队数） */
  total: number;
  /** 已完成项数（成功 + 失败 + 取消 + 超时） */
  done: number;
  /** 用户是否已请求取消 */
  cancelled: boolean;
  /** 批次截止时间戳 */
  deadline: number;
  /** 待执行队列 */
  queue: ToolBatchItem[];
}

/**
 * 批量执行服务：FIFO 队列 + 固定数量 worker。
 *
 * 并发控制说明：
 * - 本服务的 worker 数等于全局并发上限，真正执行仍经过 ToolExecutionGate，
 *   因此单点执行与批量执行共享同一上限（worker 等待闸门时不持有许可，无死锁）。
 * - 取消只作用于"尚未开始"的项；已启动进程不杀，避免误杀长驻服务。
 * - 批次完成/取消/超时后从 Map 移除，避免内存堆积。
 */
export class ToolBatchService extends EventEmitter {
  private readonly batches = new Map<string, BatchState>();

  constructor(
    private readonly tools: ToolService,
    private readonly executor: ToolExecutor,
    private readonly opts: { concurrency: number; queueMax: number; timeoutMs: number },
  ) {
    super();
  }

  /** 当前排队中的项数（跨批次） */
  get pending(): number {
    let n = 0;
    for (const batch of this.batches.values()) n += batch.queue.length;
    return n;
  }

  /** 提交一批执行：去重、过滤未知 id 与已运行的 app，然后启动 worker */
  async start(items: ToolBatchItem[]): Promise<ToolBatchStartResult> {
    const seen = new Set<string>();
    const queue: ToolBatchItem[] = [];
    let skipped = 0;

    for (const item of items) {
      if (!item?.id || seen.has(item.id)) {
        skipped += 1;
        continue;
      }
      seen.add(item.id);

      let tool: Tool;
      try {
        tool = this.tools.get(item.id);
      } catch {
        skipped += 1;
        continue;
      }
      // app 已在运行 → 跳过，避免重复打开
      if (tool.type === 'app' && tool.app) {
        const running = await this.executor.isAppRunning(tool.app.appId).catch(() => false);
        if (running) {
          skipped += 1;
          continue;
        }
      }
      queue.push(item);
    }

    if (queue.length === 0) {
      throw new AppError('EMPTY_BATCH', 'sys:emptyBatch', 400);
    }
    if (this.pending + queue.length > this.opts.queueMax) {
      throw new AppError('QUEUE_FULL', 'sys:toolQueueFull', 413);
    }

    const batch: BatchState = {
      id: uuid(),
      total: queue.length,
      done: 0,
      cancelled: false,
      deadline: Date.now() + this.opts.timeoutMs,
      queue,
    };
    this.batches.set(batch.id, batch);

    const workers = Math.min(this.opts.concurrency, queue.length);
    for (let i = 0; i < workers; i += 1) void this.runWorker(batch);

    // 注意：worker 会立即出队，queue.length 已变小，入队数用 total
    return { batchId: batch.id, queued: batch.total, skipped };
  }

  /** 取消批次中尚未开始的项，返回取消数量 */
  cancel(batchId: string): number {
    const batch = this.batches.get(batchId);
    if (!batch) {
      throw new AppError('BATCH_NOT_FOUND', 'sys:batchNotFound', 404);
    }
    batch.cancelled = true;
    const cancelled = batch.queue.length;
    this.drain(batch, 'sys:batchCancelled', true);
    return cancelled;
  }

  /** worker：持续取项执行，直到队列空 / 取消 / 超时 */
  private async runWorker(batch: BatchState): Promise<void> {
    for (;;) {
      if (batch.cancelled) {
        this.drain(batch, 'sys:batchCancelled', true);
        return;
      }
      if (Date.now() > batch.deadline) {
        this.drain(batch, 'sys:batchTimeout', false);
        return;
      }
      const item = batch.queue.shift();
      if (!item) break;

      let ok = false;
      let message: string | undefined;
      let runId: string | undefined;
      let script: string | undefined;
      try {
        const tool = this.tools.get(item.id);
        const res = await this.executor.execute(tool, item.args ? { args: item.args } : {});
        ok = res.ok !== false;
        message = ok ? undefined : res.message;
        runId = res.runId;
        script = ok ? undefined : res.script;
      } catch (err) {
        ok = false;
        message = (err as Error).message;
      }

      batch.done += 1;
      this.emit('progress', {
        batchId: batch.id,
        done: batch.done,
        total: batch.total,
        id: item.id,
        ok,
        message,
        runId,
        script,
      } satisfies ToolBatchProgress);
    }

    // 队列已空：所有项都完成后清理批次
    if (batch.queue.length === 0 && batch.done >= batch.total) {
      this.batches.delete(batch.id);
    }
  }

  /** 把队列中剩余项统一标记为取消/超时并清理批次 */
  private drain(batch: BatchState, message: string, cancelled: boolean): void {
    while (batch.queue.length > 0) {
      const item = batch.queue.shift()!;
      batch.done += 1;
      this.emit('progress', {
        batchId: batch.id,
        done: batch.done,
        total: batch.total,
        id: item.id,
        ok: false,
        message,
        cancelled,
      } satisfies ToolBatchProgress);
    }
    this.batches.delete(batch.id);
  }
}
