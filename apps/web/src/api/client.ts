import type { ApiError } from '@workbench/shared';
import { gt, translateSys } from '../i18n';

// 非 Vite 环境（如 tsx 单测）下 import.meta.env 不存在，可选链保证可加载
const BASE = import.meta.env?.VITE_API_BASE ?? '';

interface RequestOptions extends RequestInit {
  /** 禁用 5xx 自动重试（用于交互型长请求，如系统文件选择器） */
  noRetry?: boolean;
}

/** 类型化 API 客户端：Base URL 走环境变量，统一错误映射 */
async function request<T>(path: string, options?: RequestOptions): Promise<T> {
  const { noRetry, ...fetchOptions } = options ?? {};
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...fetchOptions,
      headers: {
        // 关键：只有携带 body 时才设置 Content-Type，否则 Fastify 会因空 JSON body 报错
        ...(fetchOptions.body != null ? { 'Content-Type': 'application/json' } : {}),
        ...fetchOptions.headers,
      },
    });
  } catch {
    throw new Error(gt('sys.networkDown'));
  }

  if (res.status === 204) return undefined as T;

  const body = (await res.json().catch(() => null)) as T | ApiError | null;

  if (!res.ok) {
    const err = body as ApiError | null;
    // 4xx 不重试；5xx 才重试（最多 3 次）
    if (res.status >= 500 && !noRetry) {
      for (let i = 0; i < 3; i++) {
        try {
          return await request<T>(path, options);
        } catch {
          /* continue retry */
        }
      }
    }
    // 服务端 message 可能是 `sys:` 协议 key，统一在此翻译
    const error = new Error(translateSys(err?.message) || gt('sys.requestFailed', { p1: res.status })) as Error & {
      /** HTTP 状态码：调用方可据此区分 404（不存在）与其他失败 */
      status?: number;
    };
    error.status = res.status;
    throw error;
  }

  return body as T;
}

export const api = {
  get: <T>(path: string, opts?: RequestOptions) => request<T>(path, opts),
  post: <T>(path: string, body?: unknown, opts?: RequestOptions) =>
    request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), ...opts }),
  put: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PUT', body: body === undefined ? undefined : JSON.stringify(body) }),
  del: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
  /** 弹出系统文件选择器（长交互请求，不自动重试） */
  pickPath: <T>(kind: 'file' | 'folder') =>
    request<T>('/api/picker/pick', {
      method: 'POST',
      body: JSON.stringify({ kind }),
      noRetry: true,
    }),
  /** 探测 URL 是否已可访问（不重试，由调用方轮询） */
  probe: <T>(url: string) =>
    request<T>('/api/probe', {
      method: 'POST',
      body: JSON.stringify({ url }),
      noRetry: true,
    }),
  /** 列出系统已安装应用 */
  listApps: <T>(refresh = false) =>
    request<T>(`/api/apps${refresh ? '?refresh=1' : ''}`, { noRetry: true }),
  /** 批量查询 app 类型工具的运行状态 */
  toolsRunning: <T>() => request<T>('/api/tools-running', { noRetry: true }),
  /** 提交批量执行（服务端队列 + 全局并发上限） */
  batchExecute: <T>(items: { id: string; args?: Record<string, string> }[]) =>
    request<T>('/api/tools/batch-execute', {
      method: 'POST',
      body: JSON.stringify({ items }),
      noRetry: true,
    }),
  /** 取消批次中尚未开始的项（带空 body，避免 Fastify 对无 Content-Type 的 POST 报 415） */
  cancelBatch: <T>(batchId: string) =>
    request<T>(`/api/tools/batch-execute/${encodeURIComponent(batchId)}/cancel`, {
      method: 'POST',
      body: '{}',
      noRetry: true,
    }),
};
