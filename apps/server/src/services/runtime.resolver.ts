import type {
  JavaEntryKind,
  ResolvedRuntime,
  Runtime,
  RuntimeKind,
  Settings,
  Step,
  Tool,
  ToolRuntimeOverride,
} from '@workbench/shared';
import { isInlineCodeStep } from '@workbench/shared';
import { RuntimeError } from '../errors.js';
import { assertInterpreterExists, detectInterpreter } from './runtime.detector.js';

/** 内置默认：只做编码/PATH 兜底，不含任何用户偏好 */
function builtinEnv(kind: RuntimeKind): Record<string, string> {
  switch (kind) {
    case 'python':
      return { PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' };
    case 'node':
      return {};
    case 'java':
      return {};
    case 'shell':
      return {};
  }
}

function inferEntryKind(entry: string): JavaEntryKind {
  const lower = entry.toLowerCase();
  if (lower.endsWith('.jar')) return 'jar';
  if (lower.endsWith('.java')) return 'source';
  if (lower.endsWith('.class')) return 'class';
  if (lower.includes('/') && !lower.endsWith('.java')) return 'module';
  return 'class';
}

export interface ResolveInput {
  settings: Settings;
  step?: Step;
  /** 工具级自定义配置（未锁定状态下来自 step.runtime） */
  config?: Runtime;
  /** 插值上下文（工具名、工作目录等） */
  vars?: Record<string, string>;
}

/** ${NAME} 插值；支持三层嵌套，未知变量替换为空串 */
function interpolate(value: string, ctx: Record<string, string>): string {
  let out = value;
  for (let i = 0; i < 3; i++) {
    const next = out.replace(/\$\{([A-Za-z_][\w]*)\}/g, (_, name: string) => ctx[name] ?? '');
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * 解析运行时。
 * env / vmArgs / classpath 按「内置 → 系统默认 → 步骤/工具自定义」逐层合并。
 */
export async function resolveRuntime(input: ResolveInput): Promise<ResolvedRuntime> {
  const { settings, step, config, vars = {} } = input;
  const kind: RuntimeKind = config?.kind ?? step?.runtime?.kind ?? 'shell';
  const lang = settings.runtime;
  // Shell 步骤的解释器由平台适配器按 shell + 扩展名决定，这里的路径不生效，故不读取
  const preferred =
    kind === 'shell'
      ? undefined
      : (config?.interpreter ?? step?.runtime?.interpreter ?? lang?.interpreters?.[kind]);
  // 内联代码的 command 是源码，不能当作入口路径
  const inlineCode = step ? isInlineCodeStep(step) : false;
  const entry =
    config?.entry ?? step?.runtime?.entry ?? (inlineCode ? '' : step?.command ?? '');

  let interpreter: string;
  let version: string | undefined = config?.version ?? step?.runtime?.version;

  if (kind === 'shell') {
    interpreter = preferred ?? step?.shell ?? (process.platform === 'win32' ? 'cmd' : 'bash');
  } else {
    if (preferred) {
      interpreter = preferred;
    } else {
      const detected = await detectInterpreter(kind, {
        // 内联代码不拿整段源码当路径影响版本探测
        scriptPath: inlineCode ? undefined : entry || step?.command,
        desiredVersion: lang?.versions?.[kind as 'node' | 'python'],
      });
      if (!detected) {
        throw new RuntimeError(
          `sys:interpreterMissing:{"p1":${JSON.stringify(kind)},"p2":${JSON.stringify(entry || step?.command || '')}}`,
        );
      }
      interpreter = detected.path;
      version ??= detected.version;
    }
    assertInterpreterExists(interpreter);
  }
  version ??= lang?.detected?.[kind]?.version;

  // Shell 步骤不使用 VM 参数（由平台适配器决定 shell 调用），避免出现"配了不生效"
  const vmArgs =
    kind === 'shell'
      ? []
      : [...(lang?.vmArgs?.[kind] ?? []), ...(config?.vmArgs ?? step?.runtime?.vmArgs ?? [])];
  const classpath = [...(config?.classpath ?? step?.runtime?.classpath ?? [])];
  const modulePath = [...(config?.modulePath ?? step?.runtime?.modulePath ?? [])];

  const env: Record<string, string> = {
    ...builtinEnv(kind),
    ...(lang?.commonEnv ?? {}),
    ...(lang?.env?.[kind] ?? {}),
    ...(step?.runtime?.env ?? {}),
    ...(config?.env ?? {}),
  };

  const baseEnv: Record<string, string> = {};
  for (const k of Object.keys(process.env)) baseEnv[k] = process.env[k] ?? '';
  const ctx: Record<string, string> = { ...baseEnv, ...env, ...vars };
  const expandAll = (arr: string[]) => arr.map((v) => interpolate(v, ctx));
  const expandedEnv = Object.fromEntries(
    Object.entries(env).map(([k, v]) => [k, interpolate(v, ctx)]),
  );

  return {
    kind,
    interpreter,
    vmArgs: expandAll(vmArgs),
    classpath: expandAll(classpath),
    modulePath: expandAll(modulePath),
    entry: interpolate(entry, ctx),
    entryKind:
      config?.entryKind ??
      step?.runtime?.entryKind ??
      (!inlineCode && kind === 'java' ? inferEntryKind(entry) : undefined),
    env: expandedEnv,
    version,
  };
}

/**
 * 工具解析入口 —— 隔离硬约束：
 * locked 快照存在时**完全不读取** settings，直接返回快照副本。
 * 全局设置怎么改都碰不到它。
 */
export async function resolveForTool(
  tool: Tool,
  step: Step,
  settings: Settings,
  vars?: Record<string, string>,
): Promise<ResolvedRuntime> {
  const override: ToolRuntimeOverride | undefined = tool.runtimeOverride;
  if (override?.locked && override.resolved) {
    return structuredClone(override.resolved);
  }
  return resolveRuntime({ settings, step, vars });
}

export async function createLockedOverride(
  step: Step | undefined,
  settings: Settings,
  vars?: Record<string, string>,
): Promise<ToolRuntimeOverride> {
  const resolved = await resolveRuntime({ settings, step, vars });
  return {
    locked: true,
    lockedAt: Date.now(),
    resolved,
    basedOn: {
      settingsVersion: settings.settingsVersion ?? 0,
      detectedAt: settings.runtime?.detected?.[resolved.kind]?.checkedAt ?? 0,
    },
  };
}
