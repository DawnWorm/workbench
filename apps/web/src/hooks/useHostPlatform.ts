import { useEffect, useState } from 'react';
import { currentExecPlatform, type ExecPlatform } from '@workbench/shared';
import { api } from '../api/client';

let cached: ExecPlatform | null = null;
let inflight: Promise<ExecPlatform> | null = null;

/** 宿主平台以服务端为准（执行单元在服务端运行），浏览器侧只请求并缓存一次 */
function loadHostPlatform(): Promise<ExecPlatform> {
  if (cached) return Promise.resolve(cached);
  if (!inflight) {
    inflight = api
      .get<{ platform: ExecPlatform }>('/api/runtime/platform')
      .then((res) => {
        cached = res.platform;
        return res.platform;
      })
      .catch(() => currentExecPlatform())
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/** 应用启动时预热：避免首次打开可执行笔记预览时先闪一帧 Linux 变体 */
export function prefetchHostPlatform(): void {
  void loadHostPlatform();
}

/**
 * 当前宿主平台（win / mac / linux）。
 * 浏览器没有 `process.platform`，直接用 `currentExecPlatform()` 会永远落到 linux，
 * 导致可执行笔记预览选中 Linux 变体；这里改为读取服务端平台。
 */
export function useHostPlatform(): ExecPlatform {
  const [platform, setPlatform] = useState<ExecPlatform>(() => cached ?? currentExecPlatform());
  useEffect(() => {
    let alive = true;
    void loadHostPlatform().then((value) => {
      if (alive) setPlatform(value);
    });
    return () => {
      alive = false;
    };
  }, []);
  return platform;
}
