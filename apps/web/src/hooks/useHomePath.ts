import type { Settings } from '@workbench/shared';
import { api } from '../api/client';

let cached: string | undefined;
let inflight: Promise<string> | null = null;

/** 读取服务端配置里的本机 Home 路径（失败时返回空串，不阻塞路径选择） */
export function loadHomePath(): Promise<string> {
  if (cached !== undefined) return Promise.resolve(cached);
  if (!inflight) {
    inflight = api
      .get<Settings>('/api/settings')
      .then((s) => {
        cached = s.runtime?.home?.path?.trim() ?? '';
        return cached;
      })
      .catch(() => '')
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/** 用户在设置页修改 Home 后调用，避免后续路径选择仍使用旧值 */
export function clearHomePathCache(): void {
  cached = undefined;
}
