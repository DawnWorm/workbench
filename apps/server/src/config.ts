import 'dotenv/config';
import path from 'node:path';

/** 集中配置：全部来自环境变量，启动时校验，快速失败 */
export interface AppConfig {
  host: string;
  port: number;
  dataDir: string;
  corsOrigins: string[];
  logLevel: string;
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n > 65535) {
    throw new Error(`[config] 无效端口: ${raw}`);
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

  if (corsOrigins.length === 0) {
    throw new Error('[config] CORS_ORIGIN 不能为空');
  }

  return { host, port, dataDir, corsOrigins, logLevel };
}
