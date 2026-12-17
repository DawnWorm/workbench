import { v4 as uuid } from 'uuid';
import type { ToolRunRecord } from '@workbench/shared';

/**
 * 命令类工具运行记录（内存态）。
 *
 * 用途：execute 立即返回 runId，前端据此轮询真实执行结果，
 * 避免「进程刚拉起就提示执行完成」。仅保留最近 N 条，服务重启后清空。
 */
export class ToolRunRegistry {
  private readonly runs = new Map<string, ToolRunRecord>();
  private readonly order: string[] = [];

  constructor(private readonly max = 200) {}

  create(input: { toolId: string; toolName: string; script?: string }): ToolRunRecord {
    const record: ToolRunRecord = {
      id: uuid(),
      toolId: input.toolId,
      toolName: input.toolName,
      status: 'running',
      startedAt: Date.now(),
      script: input.script,
    };
    this.runs.set(record.id, record);
    this.order.push(record.id);
    this.trim();
    return record;
  }

  update(id: string, patch: Partial<ToolRunRecord>): ToolRunRecord | undefined {
    const record = this.runs.get(id);
    if (!record) return undefined;
    Object.assign(record, patch);
    return record;
  }

  get(id: string): ToolRunRecord | undefined {
    return this.runs.get(id);
  }

  private trim(): void {
    while (this.order.length > this.max) {
      const id = this.order.shift();
      if (id) this.runs.delete(id);
    }
  }
}
