import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuid } from 'uuid';
import type { ToolRunRecord } from '@workbench/shared';
import { MAX_LOG_BYTES, readScriptLog } from './pipeline.log.js';

/**
 * 命令类工具运行记录。
 *
 * 用途：execute 立即返回 runId，前端据此轮询真实执行结果，
 * 避免「进程刚拉起就提示执行完成」。
 *
 * 持久化（可选）：配置 logRoot 后，每条记录落盘为
 * `<logRoot>/<runId>/meta.json` + `output.log`，服务重启后仍可查看执行记录；
 * 每个工具只保留最近 keepPerTool 条。内存仍保留最近 max 条用于实时轮询。
 */
export class ToolRunRegistry {
  private readonly runs = new Map<string, ToolRunRecord>();
  private readonly order: string[] = [];
  /** 已写入日志字节数（按 runId） */
  private readonly logSizes = new Map<string, number>();

  constructor(
    private readonly max = 200,
    /** 运行记录落盘根目录；缺省仅内存（测试 / 精简场景） */
    private readonly logRoot?: string,
    /** 单个工具保留的磁盘记录数 */
    private readonly keepPerTool = 50,
  ) {}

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
    this.persist(record);
    this.pruneTool(input.toolId);
    return record;
  }

  update(id: string, patch: Partial<ToolRunRecord>): ToolRunRecord | undefined {
    const record = this.runs.get(id);
    if (!record) return undefined;
    Object.assign(record, patch);
    this.persist(record);
    return record;
  }

  /** 追加运行输出（步骤退出时写入完整输出；超过上限后停止并标记 truncated） */
  appendOutput(id: string, chunk: string): void {
    if (!this.logRoot || !chunk) return;
    const size = this.logSizes.get(id) ?? 0;
    const bytes = Buffer.byteLength(chunk, 'utf8');
    if (size + bytes > MAX_LOG_BYTES) {
      if (!this.runs.get(id)?.logTruncated) this.update(id, { logTruncated: true });
      return;
    }
    try {
      fs.appendFileSync(path.join(this.logRoot, id, 'output.log'), chunk);
      this.logSizes.set(id, size + bytes);
    } catch {
      /* 落盘失败不影响执行 */
    }
  }

  /** 结束运行：落终态并持久化 */
  finish(id: string, patch: Partial<ToolRunRecord>): ToolRunRecord | undefined {
    return this.update(id, patch);
  }

  get(id: string): ToolRunRecord | undefined {
    return this.runs.get(id);
  }

  /** 某工具的执行记录（内存 + 磁盘合并，按开始时间倒序） */
  listByTool(toolId: string, limit = 20): ToolRunRecord[] {
    const out = new Map<string, ToolRunRecord>();
    for (const record of this.runs.values()) {
      if (record.toolId === toolId) out.set(record.id, record);
    }
    if (this.logRoot) {
      try {
        for (const entry of fs.readdirSync(this.logRoot, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          try {
            const meta = JSON.parse(
              fs.readFileSync(path.join(this.logRoot, entry.name, 'meta.json'), 'utf8'),
            ) as ToolRunRecord;
            if (meta.toolId === toolId && !out.has(meta.id)) out.set(meta.id, meta);
          } catch {
            /* 跳过损坏 / 未写完的记录 */
          }
        }
      } catch {
        /* 目录不存在：无历史记录 */
      }
    }
    return [...out.values()]
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, limit);
  }

  /** 读取某次运行的完整输出日志（上限 2MB；无输出时返回空串而非「已截断」） */
  readOutput(runId: string): { log: string; truncated: boolean } {
    if (!this.logRoot || !/^[\w-]+$/.test(runId)) return { log: '', truncated: false };
    const file = path.join(this.logRoot, runId, 'output.log');
    if (!fs.existsSync(file)) return { log: '', truncated: false };
    return readScriptLog(file);
  }

  private persist(record: ToolRunRecord): void {
    if (!this.logRoot) return;
    try {
      const dir = path.join(this.logRoot, record.id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(record));
    } catch {
      /* 落盘失败不影响执行 */
    }
  }

  /** 单工具磁盘记录保留上限：清理最旧的已结束记录 */
  private pruneTool(toolId: string): void {
    if (!this.logRoot) return;
    try {
      const records = this.listByTool(toolId, Number.MAX_SAFE_INTEGER);
      for (const old of records.slice(this.keepPerTool)) {
        if (this.runs.has(old.id)) continue;
        fs.rmSync(path.join(this.logRoot, old.id), { recursive: true, force: true });
      }
    } catch {
      /* 清理失败不影响执行 */
    }
  }

  private trim(): void {
    while (this.order.length > this.max) {
      const id = this.order.shift();
      if (id) {
        this.runs.delete(id);
        this.logSizes.delete(id);
      }
    }
  }
}
