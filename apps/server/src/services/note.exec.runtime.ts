import fs from 'node:fs';
import path from 'node:path';
import type {
  ExecLanguage,
  NoteExecConfig,
  ResolvedRuntime,
  Settings,
  Step,
  ToolRuntimeOverride,
} from '@workbench/shared';
import { RuntimeError, ValidationError } from '../errors.js';
import { createLockedOverride, resolveRuntime } from './runtime.resolver.js';

const KIND_BY_LANGUAGE: Record<ExecLanguage, 'python' | 'node' | 'java' | 'shell'> = {
  python: 'python',
  js: 'node',
  java: 'java',
  shell: 'shell',
};

/**
 * 解析笔记执行单元的运行环境（design §7.4 / K14）：
 * 1. Java 且配置了 `javaHome` → 用所选 JDK（优先于 `runtimeOverrides.java`）；
 * 2. 该语言存在 locked 快照 → 直接返回快照副本（完全不读系统默认）；
 * 3. 否则按语言走既有 `resolveRuntime`（系统默认）。
 */
export async function resolveNoteExecRuntime(
  language: ExecLanguage,
  config: NoteExecConfig | undefined,
  settings: Settings,
): Promise<ResolvedRuntime> {
  if (language === 'java' && config?.javaHome) {
    const exe = process.platform === 'win32' ? 'java.exe' : 'java';
    const interpreter = path.join(config.javaHome, 'bin', exe);
    if (!fs.existsSync(interpreter)) {
      throw new ValidationError(
        `sys:noteExecRuntimeMissing:${JSON.stringify({ p1: language })}`,
      );
    }
    return {
      kind: 'java',
      interpreter,
      vmArgs: [],
      classpath: [],
      modulePath: [],
      entry: '',
      env: {},
    };
  }

  const override = config?.runtimeOverrides?.[language];
  if (override?.locked && override.resolved) {
    return structuredClone(override.resolved);
  }

  const kind = KIND_BY_LANGUAGE[language];
  const selected = config?.interpreters?.[language];
  const step: Step = {
    name: 'note-exec',
    type: 'inline',
    command: '',
    shell: 'bash',
    runtime: selected ? { kind, interpreter: selected, entry: '' } : { kind, entry: '' },
    timeout: 0,
    display: 'background',
    onFail: 'abort',
  };
  try {
    return await resolveRuntime({ settings, step, config: { kind } });
  } catch (err) {
    // 解释器缺失统一转换为笔记执行错误码（附语言名），避免前端拿到工具域错误
    if (err instanceof RuntimeError) {
      throw new ValidationError(
        `sys:noteExecRuntimeMissing:${JSON.stringify({ p1: language })}`,
      );
    }
    throw err;
  }
}

/** 生成某语言的锁定快照（执行设置保存时写入 exec_config） */
export async function createNoteExecOverride(
  language: ExecLanguage,
  settings: Settings,
  interpreter?: string,
): Promise<ToolRuntimeOverride> {
  const kind = KIND_BY_LANGUAGE[language];
  const step: Step = {
    name: 'note-exec',
    type: 'inline',
    command: '',
    shell: 'bash',
    runtime: interpreter ? { kind, interpreter, entry: '' } : { kind, entry: '' },
    timeout: 0,
    display: 'background',
    onFail: 'abort',
  };
  try {
    return await createLockedOverride(step, settings);
  } catch (err) {
    if (err instanceof RuntimeError) {
      throw new ValidationError(
        `sys:noteExecRuntimeMissing:${JSON.stringify({ p1: language })}`,
      );
    }
    throw err;
  }
}
