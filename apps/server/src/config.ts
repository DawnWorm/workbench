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
  /** 可执行笔记：内核 / 超时 / 输出上限 / 失败策略 / 日志保留期 */
  noteExec: {
    kernelIdleMs: number;
    kernelMax: number;
    codeTimeoutMs: number;
    shellTimeoutMs: number;
    /** 常驻工具启动观察窗（毫秒） */
    toolStartGraceMs: number;
    outputLimitBytes: number;
    defaultOnFail: 'abort' | 'continue';
    logRetentionDays: number;
  };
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

  // 可执行笔记：默认值集中在此，服务实现内不得再出现同名魔法数字
  const rawOnFail = process.env.NOTE_EXEC_DEFAULT_ON_FAIL;
  let defaultOnFail: 'abort' | 'continue' = 'abort';
  if (rawOnFail && rawOnFail !== 'abort' && rawOnFail !== 'continue') {
    console.warn(`[config] NOTE_EXEC_DEFAULT_ON_FAIL 无效（${rawOnFail}），回退默认值 abort`);
  } else if (rawOnFail === 'continue') {
    defaultOnFail = 'continue';
  }

  const noteExec = {
    kernelIdleMs: parseIntInRange(
      process.env.NOTE_EXEC_KERNEL_IDLE_MS,
      600000,
      60000,
      86400000,
      'NOTE_EXEC_KERNEL_IDLE_MS',
    ),
    kernelMax: parseIntInRange(process.env.NOTE_EXEC_KERNEL_MAX, 8, 1, 32, 'NOTE_EXEC_KERNEL_MAX'),
    codeTimeoutMs: parseIntInRange(
      process.env.NOTE_EXEC_CODE_TIMEOUT_MS,
      60000,
      1000,
      3600000,
      'NOTE_EXEC_CODE_TIMEOUT_MS',
    ),
    shellTimeoutMs: parseIntInRange(
      process.env.NOTE_EXEC_SHELL_TIMEOUT_MS,
      300000,
      1000,
      3600000,
      'NOTE_EXEC_SHELL_TIMEOUT_MS',
    ),
    // 常驻工具启动观察窗：窗口内持续存活才算启动成功，窗口内退出非零判失败
    toolStartGraceMs: parseIntInRange(
      process.env.NOTE_EXEC_TOOL_START_GRACE_MS,
      5000,
      500,
      60000,
      'NOTE_EXEC_TOOL_START_GRACE_MS',
    ),
    outputLimitBytes: parseIntInRange(
      process.env.NOTE_EXEC_OUTPUT_LIMIT_BYTES,
      1048576,
      65536,
      10485760,
      'NOTE_EXEC_OUTPUT_LIMIT_BYTES',
    ),
    defaultOnFail,
    logRetentionDays: parseIntInRange(
      process.env.NOTE_EXEC_LOG_RETENTION_DAYS,
      30,
      1,
      365,
      'NOTE_EXEC_LOG_RETENTION_DAYS',
    ),
  };

  return {
    host,
    port,
    dataDir,
    corsOrigins,
    logLevel,
    toolExecConcurrency,
    toolExecQueueMax,
    toolExecBatchTimeoutMs,
    noteExec,
  };
}
