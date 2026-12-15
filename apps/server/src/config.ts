import 'dotenv/config';
import path from 'node:path';

/** 集中配置：全部来自环境变量，启动时校验，快速失败 */
export interface AppConfig {
  host: string;
  port: number;
  dataDir: string;
  corsOrigins: string[];
  logLevel: string;
  /** 工具执行全局并发上限（同时启动的工具数） */
  toolExecConcurrency: number;
  /** 批量执行队列总量上限 */
  toolExecQueueMax: number;
  /** 批量执行整体超时（毫秒） */
  toolExecBatchTimeoutMs: number;
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n > 65535) {
    throw new Error(`[config] 无效端口: ${raw}`);
  }
  return n;
}

/** 数值型配置：越界不阻断启动，回退默认值并告警 */
function parseIntInRange(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    console.warn(`[config] ${name} 无效（${raw}），回退默认值 ${fallback}`);
    return fallback;
  }
  return n;
}

export function loadConfig(): AppConfig {
  const host = process.env.HOST ?? '127.0.0.1';
  const port = parsePort(process.env.PORT, 8787);
  const dataDir = path.resolve(process.env.DATA_DIR ?? './data');
  const corsOrigins = (process.env.CORS_ORIGIN ?? 'http://127.0.0.1:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const logLevel = process.env.LOG_LEVEL ?? 'info';

  // 工具执行并发控制：默认 10 并发；越界回退默认并告警
  const toolExecConcurrency = parseIntInRange(
    process.env.TOOL_EXEC_CONCURRENCY,
    10,
    1,
    64,
    'TOOL_EXEC_CONCURRENCY',
  );
  const toolExecQueueMax = parseIntInRange(
    process.env.TOOL_EXEC_QUEUE_MAX,
    64,
    1,
    1024,
    'TOOL_EXEC_QUEUE_MAX',
  );
  const toolExecBatchTimeoutMs = parseIntInRange(
    process.env.TOOL_EXEC_BATCH_TIMEOUT_MS,
    30000,
    1000,
    600000,
    'TOOL_EXEC_BATCH_TIMEOUT_MS',
  );

  if (corsOrigins.length === 0) {
    throw new Error('[config] CORS_ORIGIN 不能为空');
  }

  return {
    host,
    port,
    dataDir,
    corsOrigins,
    logLevel,
    toolExecConcurrency,
    toolExecQueueMax,
    toolExecBatchTimeoutMs,
  };
}
